package io.legado.server

import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.time.Duration
import java.util.concurrent.Semaphore
import kotlin.math.max

/** 一次代理图片请求的结果。`fromCache = true` 表示本次没有访问上游。 */
data class ProxiedImage(val contentType: String, val bytes: ByteArray, val fromCache: Boolean)

/**
 * 把搜索封面、书源封面、RSS 图标等**来自任意第三方图床**的图片，转换成同源 HTTPS 地址。
 *
 * 为什么需要它：
 * - 页面本身是 HTTPS，`<img src="http://...">` 会被浏览器当作混合内容拦截；
 * - 图床可能做防盗链、证书有问题，或者用户所在的网络根本访问不到图床；
 * - 每次打开页面都直连上游，既慢也不稳定。
 *
 * 这个类负责抓取 + 落盘缓存；SSRF 防护、重定向、大小与类型校验都收口在这里。
 *
 * 缓存键是 URL 的 SHA-256，文件按前两位散列分目录；缓存默认 7 天有效，刷新失败时保留旧图。
 * 图片字节只接受**魔数可识别的位图**（JPG/PNG/GIF/WebP/BMP/ICO/AVIF），不接受 HTML/SVG。
 */
class ImageProxyCache(
    private val directory: Path,
    /** 缓存有效期；测试可设为 0 来模拟过期。 */
    private val ttlMs: Long = DEFAULT_TTL_MS,
    /** 测试注入接缝：返回「声明的 Content-Type + 原始字节」。真实网络路径不使用它。 */
    private val injectedFetcher: ((String) -> Pair<String, ByteArray>)? = null,
    maxConcurrentFetches: Int = DEFAULT_MAX_CONCURRENT_FETCHES,
    private val log: (String) -> Unit = {},
) {
    private val gate = Semaphore(max(1, maxConcurrentFetches), true)
    private val client = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(8))
        .followRedirects(HttpClient.Redirect.NEVER)
        .build()

    init {
        Files.createDirectories(directory)
    }

    /**
     * 取一张图片。永远返回**可交给浏览器显示的位图**；失败时抛异常，由路由决定状态码。
     *
     * @param rawUrl 路由参数；支持书源里偶尔出现的「多行 URL 拼接」，取第一行合法 HTTP(S) URL。
     */
    fun load(rawUrl: String): ProxiedImage {
        val url = normalizeProxyImageUrl(rawUrl) ?: throw IllegalArgumentException("图片地址无效")
        val key = ImageBytes.sha256(url)
        val file = cacheFile(key)
        readFresh(file)?.let { return it }

        gate.acquire()
        try {
            // 等锁期间别的请求可能已经把图抓回来了，再查一次避免重复回源。
            readFresh(file)?.let { return it }
            val stale = readCached(file)
            return try {
                val fetched = fetch(url)
                writeCache(file, fetched)
                fetched
            } catch (error: Exception) {
                if (stale != null) {
                    log("image proxy refresh failed, serving stale cache: ${safeHost(url)} (${error.message})")
                    stale
                } else {
                    throw error
                }
            }
        } finally {
            gate.release()
        }
    }

    private fun fetch(url: String): ProxiedImage {
        val injected = injectedFetcher
        if (injected != null) {
            val (contentType, bytes) = injected(url)
            return validate(bytes, contentType)
        }
        return download(url)
    }

    private fun download(url: String): ProxiedImage {
        var uri = safeUri(url)
        var redirects = 0
        while (true) {
            val response = sendWithRefererFallback(uri)
            val body = response.body()
            if (response.statusCode() in 300..399) {
                body.close()
                if (redirects >= MAX_REDIRECTS) throw IllegalStateException("图片重定向次数超过限制")
                val location = response.headers().firstValue("location")
                    .orElseThrow { IllegalStateException("图片重定向缺少地址") }
                uri = safeUri(uri.resolve(location).toString())
                redirects++
                continue
            }
            if (response.statusCode() !in 200..299) {
                body.close()
                throw IllegalStateException("图片上游返回 HTTP ${response.statusCode()}")
            }
            val declaredLength = response.headers().firstValueAsLong("content-length").orElse(-1L)
            if (declaredLength > ImageBytes.MAX_BYTES) {
                body.close()
                throw IllegalStateException("图片超过 ${ImageBytes.MAX_BYTES / 1024 / 1024} MiB 限制")
            }
            val bytes = body.use { it.readNBytes(ImageBytes.MAX_BYTES + 1) }
            if (bytes.size > ImageBytes.MAX_BYTES) {
                throw IllegalStateException("图片超过 ${ImageBytes.MAX_BYTES / 1024 / 1024} MiB 限制")
            }
            return validate(bytes, response.headers().firstValue("content-type").orElse(""))
        }
    }

    /**
     * 失败时尝试一次「以图片自身域名做 Referer」。
     *
     * 有些图床会拒绝没有 Referer 的请求，但又不会校验 Referer 必须来自某个白名单；
     * 用图片自己的 origin 重试是这类站点的通用兼容方案。只在 401/403 时重试，
     * 避免给每个死链都多打一次请求。
     */
    private fun sendWithRefererFallback(uri: URI): HttpResponse<InputStream> {
        val first = sendWithRetry(buildRequest(uri, null))
        if (first.statusCode() in 401..403) {
            first.body().close()
            val origin = "${uri.scheme}://${uri.rawAuthority}/"
            return sendWithRetry(buildRequest(uri, origin))
        }
        return first
    }

    private fun buildRequest(uri: URI, referer: String?): HttpRequest {
        val builder = HttpRequest.newBuilder(uri)
            .timeout(Duration.ofSeconds(15))
            .header("User-Agent", USER_AGENT)
            .header("Accept", "image/avif,image/webp,image/apng,image/x-icon,image/*,*/*;q=0.8")
            .GET()
        if (!referer.isNullOrBlank()) builder.header("Referer", referer)
        return builder.build()
    }

    private fun sendWithRetry(request: HttpRequest): HttpResponse<InputStream> = try {
        client.send(request, HttpResponse.BodyHandlers.ofInputStream())
    } catch (_: IOException) {
        // 连接偶发抖动重试一次（与 MangaImageFetcher 的既有约定一致）。
        client.send(request, HttpResponse.BodyHandlers.ofInputStream())
    }

    private fun safeUri(url: String): URI {
        require(url.length <= MAX_URL_LENGTH) { "图片地址过长" }
        val encoded = encodeIllegalUrlChars(url.trim())
        val uri = runCatching { URI(encoded) }
            .getOrElse { throw IllegalArgumentException("图片 URL 解析失败: ${it.message}") }
        require(uri.scheme.equals("http", true) || uri.scheme.equals("https", true)) { "仅允许 HTTP(S) 图片地址" }
        require(uri.userInfo == null) { "图片地址不能包含账号信息" }
        require(uri.port == -1 || uri.port == 80 || uri.port == 443) { "仅允许标准 HTTP(S) 端口" }
        NetworkSecurity.resolveAndValidateSafeHttpTarget(uri, "图片")
        return uri
    }

    /** 真实网络/注入路径共用同一套字节校验，防止 HTML 错误页或伪装图片被缓存。 */
    private fun validate(raw: ByteArray, declaredContentType: String): ProxiedImage {
        val body = ImageBytes.decompressIfNeeded(raw)
        require(body.size <= ImageBytes.MAX_BYTES) { "图片超过 ${ImageBytes.MAX_BYTES / 1024 / 1024} MiB 限制" }
        val type = detectImageContentType(body)
            ?: throw IllegalArgumentException("图片内容不是支持的图片格式（Content-Type=${declaredContentType.substringBefore(';')}）")
        return ProxiedImage(type, body, fromCache = false)
    }

    private fun readFresh(file: Path): ProxiedImage? {
        val cached = readCached(file) ?: return null
        return if (isFresh(file)) cached else null
    }

    private fun readCached(file: Path): ProxiedImage? {
        if (!Files.isRegularFile(file)) return null
        val bytes = runCatching { Files.readAllBytes(file) }.getOrNull() ?: return null
        if (bytes.isEmpty() || bytes.size > ImageBytes.MAX_BYTES) return null
        val type = detectImageContentType(bytes) ?: return null
        return ProxiedImage(type, bytes, fromCache = true)
    }

    private fun isFresh(file: Path): Boolean = runCatching {
        val modified = Files.getLastModifiedTime(file).toMillis()
        System.currentTimeMillis() - modified <= ttlMs
    }.getOrDefault(false)

    private fun cacheFile(key: String): Path = directory.resolve(key.substring(0, 2)).resolve(key.substring(2))

    private fun writeCache(file: Path, image: ProxiedImage) {
        runCatching {
            Files.createDirectories(file.parent)
            val temp = Files.createTempFile(file.parent, ".image-", ".part")
            try {
                Files.newOutputStream(temp, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE).use { output ->
                    output.write(image.bytes)
                }
                Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (error: Throwable) {
                Files.deleteIfExists(temp)
                throw error
            }
        }.onFailure { log("image proxy cache write failed: ${it.message}") }
    }

    private fun detectImageContentType(bytes: ByteArray): String? {
        if (bytes.size < 4) return null
        if (ImageBytes.looksLikeImage(bytes)) {
            return ImageBytes.detectImageContentType(bytes)
        }
        // ICO: 00 00 01 00
        if (bytes[0].toInt() == 0 && bytes[1].toInt() == 0 && bytes[2].toInt() == 1 && bytes[3].toInt() == 0) {
            return "image/x-icon"
        }
        // AVIF: 在 offset 4 是 "ftyp"，随后 brand 为 avif / avis
        if (bytes.size >= 12 && String(bytes, 4, 4, Charsets.US_ASCII) == "ftyp") {
            val brand = String(bytes, 8, 4, Charsets.US_ASCII)
            if (brand == "avif" || brand == "avis") return "image/avif"
        }
        return null
    }

    private fun safeHost(url: String): String = runCatching { URI(url).host }.getOrNull() ?: "unknown"

    companion object {
        /** 与缓存 TTL 对齐：浏览器侧最多可以缓存 7 天。 */
        const val CLIENT_CACHE_SECONDS = 7L * 24 * 60 * 60

        private const val DEFAULT_TTL_MS = CLIENT_CACHE_SECONDS * 1000
        private const val DEFAULT_MAX_CONCURRENT_FETCHES = 8
        private const val MAX_REDIRECTS = 4
        private const val MAX_URL_LENGTH = 8192
        private const val USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36"
    }
}

/**
 * 取第一条能作为 HTTP(S) 图片地址的 URL。
 *
 * Legado 书源的 coverUrl 规则偶尔会返回「多张图拼在一起」：
 * `https://a.jpg\nhttps://a.jpg`（换行）甚至 `...jpghttps://...`（无分隔符）。
 * 后者没有可靠办法自动修复；前者按行取第一条即可正常显示，避免整张封面空白。
 */
internal fun normalizeProxyImageUrl(raw: String): String? {
    if (raw.isBlank()) return null
    for (line in raw.lineSequence()) {
        val candidate = line.trim()
        if (candidate.isEmpty()) continue
        if (!candidate.startsWith("http://", ignoreCase = true) && !candidate.startsWith("https://", ignoreCase = true)) {
            continue
        }
        if (candidate.length > 8192) continue
        val parsed = runCatching { URI(encodeIllegalUrlChars(candidate)) }.getOrNull() ?: continue
        if (!parsed.scheme.equals("http", true) && !parsed.scheme.equals("https", true)) continue
        if (parsed.host.isNullOrBlank()) continue
        return candidate
    }
    return null
}

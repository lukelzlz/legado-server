package io.legado.server

import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.time.Duration
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max

/** 一次代理图片请求的结果。`fromCache = true` 表示本次没有访问上游。 */
data class ProxiedImage(val contentType: String, val bytes: ByteArray, val fromCache: Boolean)

/**
 * 并发闸门等不到许可（上游太慢 / 瞬时并发打满）。
 *
 * 单独一个类型，路由层就能把它映射成 503，而不是和「上游抓取失败」（502）混在一起。
 */
class ImageProxyBusyException(message: String) : RuntimeException(message)

/**
 * 单次 `load()` 的上游请求预算：每发一个请求扣一格，用完就抛错。
 *
 * 算一下最坏情况：重定向 4 次 × IO 重试 1 次 × Referer 重试 = 20 个上游请求，
 * 一个恶意 URL 就能把代理变成放大器。预算把「单次 load」的总发包数封顶。
 */
internal class UpstreamBudget(private var remaining: Int) {
    fun consume() {
        if (remaining <= 0) throw IllegalStateException("图片上游请求次数超过限制")
        remaining--
    }

    /**
     * 先扣格再执行 [check]（强制 DNS 复核）：预算已经用尽时直接抛错，
     * 不再为了「反正要拒绝」多打一次 DNS 查询。
     */
    fun consumeThen(check: () -> Unit) {
        consume()
        check()
    }
}

/**
 * 落盘移动：优先原子替换，文件系统不支持时退回普通移动。
 *
 * 某些挂载（旧版 NFS、FUSE、部分容器 overlay）上 `ATOMIC_MOVE` 直接抛
 * [AtomicMoveNotSupportedException]；不退回的话缓存永远写不进去，每张图都要重跑一次上游。
 */
internal fun <T> moveWithAtomicFallback(atomicMove: () -> T, plainMove: () -> T): T =
    try {
        atomicMove()
    } catch (_: AtomicMoveNotSupportedException) {
        plainMove()
    }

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
    /** 缓存目录磁盘配额：超过后按最旧开始删。 */
    private val maxCacheBytes: Long = DEFAULT_MAX_CACHE_BYTES,
    /** 缓存文件数上限：小图也可以靠数量把目录塞爆。 */
    private val maxCacheFiles: Int = DEFAULT_MAX_CACHE_FILES,
    /** 等并发许可的最长时间；超时抛 [ImageProxyBusyException]（路由映射 503）。 */
    private val gateTimeoutMs: Long = DEFAULT_GATE_TIMEOUT_MS,
    /** 单次 [load] 允许向上游发出的 HTTP 请求总数（含重定向 / 重试 / Referer 重试）。 */
    private val maxUpstreamRequests: Int = DEFAULT_MAX_UPSTREAM_REQUESTS,
    /** 两次 GC 的最小间隔（拍频，避免每个写入都扫一遍目录）。 */
    private val gcIntervalMs: Long = DEFAULT_GC_INTERVAL_MS,
    /** 测试接缝：时间源。 */
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val log: (String) -> Unit = {},
) {
    private val gate = Semaphore(max(1, maxConcurrentFetches), true)
    private val lastGcAt = AtomicLong(0)

    /** 清扫互斥（同一时刻只允许一个 GC 在跑）。 */
    private val gcRunning = AtomicBoolean(false)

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

        // 不能用无界 acquire()：并发打满时协程会无限期堆积在拿锁上（请求线程一直占着内存）。
        if (!gate.tryAcquire(gateTimeoutMs, TimeUnit.MILLISECONDS)) {
            throw ImageProxyBusyException("图片代理繁忙，请稍后重试")
        }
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
        // 单次 load 的请求预算：重定向 4 次 × 重试 1 次 × Referer 重试 2 次能放大到 20 个上游请求。
        val budget = UpstreamBudget(maxUpstreamRequests)
        while (true) {
            val response = sendWithRefererFallback(uri, budget)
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
    private fun sendWithRefererFallback(uri: URI, budget: UpstreamBudget): HttpResponse<InputStream> {
        val first = sendWithRetry(uri, buildRequest(uri, null), budget)
        if (first.statusCode() in 401..403) {
            first.body().close()
            val origin = "${uri.scheme}://${uri.rawAuthority}/"
            return sendWithRetry(uri, buildRequest(uri, origin), budget)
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

    private fun sendWithRetry(uri: URI, request: HttpRequest, budget: UpstreamBudget): HttpResponse<InputStream> = try {
        sendOnce(uri, request, budget)
    } catch (_: IOException) {
        // 连接偶发抖动重试一次（与 MangaImageFetcher 的既有约定一致）。
        sendOnce(uri, request, budget)
    }

    private fun sendOnce(uri: URI, request: HttpRequest, budget: UpstreamBudget): HttpResponse<InputStream> {
        // DNS rebinding TOCTOU：解析校验与真正建立连接之间隔着 DNS 缓存窗口（最长 5 分钟）。
        // 每次发包前强制重解一次并重新校验，把「校验的地址」和「要连的地址」尽量对齐。
        // 无法做到连接层 IP 固定（那样会破坏 TLS SNI 与证书校验），这里只能收紧窗口。
        // 顺序要紧：先扣预算再解析，超预算时不该再多做一次 DNS 查询。
        budget.consumeThen { NetworkSecurity.resolveAndValidateSafeHttpTarget(uri, "图片", forceRefresh = true) }
        return client.send(request, HttpResponse.BodyHandlers.ofInputStream())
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
        clock() - modified <= ttlMs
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
                moveWithAtomicFallback(
                    atomicMove = { Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE) },
                    plainMove = { Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING) },
                )
            } catch (error: Throwable) {
                Files.deleteIfExists(temp)
                throw error
            }
            maybeGc()
        }.onFailure { log("image proxy cache write failed: ${it.message}") }
    }

    /** 至少隔 [gcIntervalMs] 才跑一次清扫。 */
    private fun maybeGc() {
        val now = clock()
        runGcIfDue(now) { runGc(now) }
    }

    /**
     * 扫帚的调度闸门：过了拍频、且同一时刻只有一个清扫在跑时才执行 [gc]。
     *
     * [lastGcAt] 只在清扫**成功**后推进 —— 否则一次异常会让缓存整整 [gcIntervalMs] 不再回收
     * （默认 10 分钟），盘上垃圾在最需要清理的时候反而清不掉。
     */
    internal fun runGcIfDue(now: Long, gc: () -> Unit) {
        if (gcIntervalMs <= 0) return
        if (now - lastGcAt.get() < gcIntervalMs) return
        if (!gcRunning.compareAndSet(false, true)) return
        try {
            gc()
            lastGcAt.set(now)
        } catch (error: Throwable) {
            log("image proxy cache gc failed: ${error.message}")
        } finally {
            gcRunning.set(false)
        }
    }

    /**
     * 清扫缓存目录：过期文件（`ttlMs`，默认 7 天）、崩溃残留的孤儿 `.part`、
     * 以及超过配额（[maxCacheBytes] / [maxCacheFiles]）时从最旧的开始删。
     *
     * 之前没有任何回收：缓存目录只增不减，几百个书源的搜索封面就能把盘吃满。
     *
     * @return 本次删除的文件数
     */
    fun runGc(now: Long = clock()): Int {
        if (!Files.isDirectory(directory)) return 0
        var deleted = 0
        val survivors = ArrayList<Triple<Path, Long, Long>>() // (文件, mtime, 字节数)
        Files.walk(directory).use { stream ->
            stream.filter { Files.isRegularFile(it) }.forEach { file ->
                val modified = runCatching { Files.getLastModifiedTime(file).toMillis() }.getOrDefault(now)
                val size = runCatching { Files.size(file) }.getOrDefault(0L)
                val isPartial = file.fileName.toString().endsWith(".part")
                val expired = ttlMs >= 0 && now - modified > ttlMs
                // 孤儿 .part：写入中途进程被杀留下的临时文件。只清一小时以前的，避免删掉正在写的那份。
                val orphanPartial = isPartial && now - modified > ORPHAN_PART_AGE_MS
                if (expired || orphanPartial) {
                    if (runCatching { Files.deleteIfExists(file) }.getOrDefault(false)) deleted++
                } else if (!isPartial) {
                    survivors.add(Triple(file, modified, size))
                }
            }
        }
        // 超配额：按最旧优先删，直到总字节数与文件数都回到上限以内。
        var totalBytes = survivors.sumOf { it.third }
        var totalFiles = survivors.size
        if (totalBytes > maxCacheBytes || totalFiles > maxCacheFiles) {
            survivors.sortBy { it.second }
            for ((file, _, size) in survivors) {
                if (totalBytes <= maxCacheBytes && totalFiles <= maxCacheFiles) break
                if (runCatching { Files.deleteIfExists(file) }.getOrDefault(false)) {
                    deleted++
                    totalBytes -= size
                    totalFiles -= 1
                }
            }
        }
        return deleted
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

        /** 缓存目录配额：512 MiB（单图 ≤ 5 MiB，约能放 100 张上限内的小图）。 */
        private const val DEFAULT_MAX_CACHE_BYTES = 512L * 1024 * 1024
        private const val DEFAULT_MAX_CACHE_FILES = 5000
        private const val DEFAULT_GATE_TIMEOUT_MS = 10_000L
        private const val DEFAULT_MAX_UPSTREAM_REQUESTS = 10
        private const val DEFAULT_GC_INTERVAL_MS = 10 * 60 * 1000L
        private const val ORPHAN_PART_AGE_MS = 60 * 60 * 1000L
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

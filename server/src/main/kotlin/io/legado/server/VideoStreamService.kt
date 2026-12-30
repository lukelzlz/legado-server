package io.legado.server

import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.header
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytesWriter
import io.ktor.server.response.respondText
import io.ktor.utils.io.writeFully
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.time.Duration

/**
 * 视频类书源的**地址解析 + 流代理**。
 *
 * 与有声书（`AudioFetcher` + `AudioCache`）刻意不同：视频分片/整片动辄几十上百 MiB，
 * 不适合整段落盘，因此这里只做**鉴权后的流式透传**，复用同一套书源请求头
 * （[RuleRunner.mediaHeaders] + `url,{"headers":…}` 扩展头 + 防盗链 Referer + Cookie）；
 * 对 `.m3u8` 播放列表重写其中所有 URI，让主清单与分片都经本服务代理，
 * 从而绕开浏览器无法自定义 header、跨域与防盗链 403。
 */
class VideoStreamService(
    private val database: Database,
    private val runner: RuleRunner,
    private val log: (String) -> Unit = {},
    private val validateTarget: (URI, String) -> Unit = { uri, label ->
        NetworkSecurity.resolveAndValidateSafeHttpTarget(uri, label)
    },
) {
    @Serializable
    data class ResolveResponse(
        val url: String = "",
        val streamUrl: String = "",
        val type: String = "auto",
        val error: String? = null,
        /** 书源/章节配置了弹幕地址时提供，前端据此渲染弹幕层。 */
        val danmakuUrl: String? = null,
    )

    @Serializable
    data class ResolveRequest(
        val sourceId: String,
        val chapterUrl: String,
        val bookUrl: String? = null,
    )

    private val client = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(12))
        .followRedirects(HttpClient.Redirect.NEVER)
        .build()

    private val json = Json { ignoreUnknownKeys = true }

    /** 把章节规则解析出的地址转成前端可直接喂给 `<video>` / hls.js 的代理地址。 */
    fun resolve(request: ResolveRequest): ResolveResponse {
        if (request.sourceId.isBlank() || request.chapterUrl.isBlank()) {
            return ResolveResponse(error = "缺少书源或章节地址")
        }
        val source = database.getSource(request.sourceId)
            ?: return ResolveResponse(error = "书源不存在")

        val danmakuUrl = resolveDanmakuUrl(source.json, request.chapterUrl, request.sourceId)

        // 阅读 Sigma 做法：正文规则（ruleContent）直接输出播放地址，若以 '<' 开头则当作 DASH MPD 文本。
        val direct = directMediaUrl(request.chapterUrl)
        val book = request.bookUrl?.takeIf { it.isNotBlank() }?.let { database.bookContext(request.sourceId, it) }
        if (direct == null) {
            val (raw, tracks) = runCatching {
                runner.audioTracksWithRaw(source.json, request.chapterUrl, null, book)
            }.getOrElse { error ->
                return ResolveResponse(error = "视频地址解析失败：${error.message ?: error::class.simpleName}", danmakuUrl = danmakuUrl)
            }
            if (raw.startsWith("<") && raw.contains("<mpd", ignoreCase = true)) {
                val q = "sourceId=${enc(request.sourceId)}&chapterUrl=${enc(request.chapterUrl)}" +
                    (request.bookUrl?.takeIf { it.isNotBlank() }?.let { "&bookUrl=${enc(it)}" } ?: "")
                return ResolveResponse(url = "", streamUrl = "/api/video/manifest?$q", type = "mpd", danmakuUrl = danmakuUrl)
            }
            val track = tracks.firstOrNull { isMediaUrl(it.url) } ?: tracks.firstOrNull()
                ?: return ResolveResponse(error = "该书源的正文规则没有返回可用的视频地址", danmakuUrl = danmakuUrl)
            return ResolveResponse(
                url = track.url.trim(),
                streamUrl = proxyUrl(request.sourceId, track.url.trim(), null, track.headersJson),
                type = mediaType(track.url.trim()),
                danmakuUrl = danmakuUrl,
            )
        }

        // 章节地址本身就是媒体直链（常见于 bookSourceType=4 的资源站）：不再请求章节页
        return ResolveResponse(
            url = direct,
            streamUrl = proxyUrl(request.sourceId, direct, null, null),
            type = mediaType(direct),
            danmakuUrl = danmakuUrl,
        )
    }

    private fun mediaType(url: String): String = when {
        url.contains(".m3u8", ignoreCase = true) -> "m3u8"
        url.contains(".mpd", ignoreCase = true) -> "mpd"
        url.contains(".mp4", ignoreCase = true) -> "mp4"
        else -> "auto"
    }

    /** 把正文规则产出的 DASH MPD 文本里的 BaseURL / 外链 URI 全部改写成走本服务代理。 */
    suspend fun manifest(call: ApplicationCall, request: ResolveRequest) {
        val source = database.getSource(request.sourceId)
        if (source == null) {
            call.respond(HttpStatusCode.NotFound, ApiError("not_found", "书源不存在"))
            return
        }
        val book = request.bookUrl?.takeIf { it.isNotBlank() }?.let { database.bookContext(request.sourceId, it) }
        val raw = runCatching {
            runner.audioTracksWithRaw(source.json, request.chapterUrl, null, book).first
        }.getOrElse {
            call.respond(HttpStatusCode.BadGateway, ApiError("video_fetch_failed", "MPD 生成失败：${it.message ?: it::class.simpleName}"))
            return
        }
        if (!raw.startsWith("<") || !raw.contains("<mpd", ignoreCase = true)) {
            call.respond(HttpStatusCode.BadRequest, ApiError("invalid_video", "正文规则没有返回 MPD 文本"))
            return
        }
        val rewritten = rewriteMpd(raw, request.chapterUrl, request.sourceId)
        call.response.header(HttpHeaders.CacheControl, "no-cache")
        call.respondText(rewritten, ContentType.parse("application/dash+xml; charset=utf-8"))
    }

    /** 代理弹幕 XML/JSON 文本（带书源请求头与防盗链 Referer）。 */
    suspend fun danmaku(call: ApplicationCall, sourceId: String, upstreamUrl: String) {
        val source = database.getSource(sourceId)
        if (source == null) {
            call.respond(HttpStatusCode.NotFound, ApiError("not_found", "书源不存在"))
            return
        }
        if (!upstreamUrl.startsWith("http://", true) && !upstreamUrl.startsWith("https://", true)) {
            call.respond(HttpStatusCode.BadRequest, ApiError("invalid_danmaku", "弹幕地址无效"))
            return
        }
        val uri = lenientUri(upstreamUrl)
        runCatching { validateTarget(uri, "弹幕") }.onFailure { error ->
            call.respond(HttpStatusCode.BadRequest, ApiError("invalid_danmaku", error.message ?: "拒绝访问弹幕地址"))
            return
        }
        val headers = runner.mediaHeaders(source.json, sourceId)
        val request = buildRequest(uri, headers, headers.entries.firstOrNull { it.key.equals("Referer", true) }?.value, null)
        val resp = withContext(Dispatchers.IO) { client.send(request, HttpResponse.BodyHandlers.ofInputStream()) }
        resp.body().use { body ->
            if (resp.statusCode() !in 200..299) {
                call.respond(HttpStatusCode.BadGateway, ApiError("danmaku_failed", "弹幕源返回 HTTP ${resp.statusCode()}"))
                return@use
            }
            val bytes = withContext(Dispatchers.IO) { readLimitedBytes(body, MAX_DANMAKU_BYTES) }
            if (bytes == null) {
                call.respond(HttpStatusCode.BadGateway, ApiError("danmaku_too_large", "弹幕文件过大"))
                return@use
            }
            val contentType = resp.headers().firstValue("content-type").orElse("application/xml")
            call.response.header(HttpHeaders.CacheControl, "no-cache")
            call.respondText(
                bytes.toString(StandardCharsets.UTF_8),
                runCatching { ContentType.parse(contentType) }.getOrDefault(ContentType.Text.Plain),
            )
        }
    }

    private fun rewriteMpd(text: String, baseUrl: String, sourceId: String): String =
        BASE_URL_REGEX.replace(text) { match ->
            val inner = match.groupValues[1].trim()
            val resolved = resolveMaybe(inner, baseUrl)
            "<BaseURL>${proxyUrl(sourceId, resolved, baseUrl, null)}</BaseURL>"
        }.let { out ->
            MPD_URI_REGEX.replace(out) { match ->
                val resolved = resolveMaybe(match.groupValues[1], baseUrl)
                "${match.groupValues[0].substringBefore(match.groupValues[1])}${proxyUrl(sourceId, resolved, baseUrl, null)}\""
            }
        }

    private fun resolveDanmakuUrl(sourceJson: String, chapterUrl: String, sourceId: String): String? {
        val optionDanmaku = runCatching {
            val idx = chapterUrl.indexOf(",{")
            if (idx < 0) return@runCatching null
            val obj = json.parseToJsonElement(chapterUrl.substring(idx + 1)) as? JsonObject
            (obj?.get("danmaku") as? JsonPrimitive)?.content
        }.getOrNull()
        val sourceObj = runCatching { json.parseToJsonElement(sourceJson) as? JsonObject }.getOrNull()
        val ruleUrl = (sourceObj?.get("danmakuUrl") ?: sourceObj?.get("danmakuRule")) as? JsonPrimitive
        val candidate = listOfNotNull(optionDanmaku, ruleUrl?.content)
            .firstOrNull { it.isNotBlank() && (it.startsWith("http://", true) || it.startsWith("https://", true)) }
            ?: return null
        return "/api/video/danmaku?sourceId=${enc(sourceId)}&url=${enc(candidate)}"
    }

    /** 代理一条视频请求：支持 Range、跟随重定向、m3u8 播放列表 URI 重写。 */
    suspend fun proxy(
        call: ApplicationCall,
        sourceId: String,
        upstreamUrl: String,
        headersJson: String?,
        refererHint: String?,
    ) {
        val source = database.getSource(sourceId)
        if (source == null) {
            call.respond(HttpStatusCode.NotFound, ApiError("not_found", "书源不存在"))
            return
        }
        if (!upstreamUrl.startsWith("http://", true) && !upstreamUrl.startsWith("https://", true)) {
            call.respond(HttpStatusCode.BadRequest, ApiError("invalid_video", "视频地址无效"))
            return
        }

        val mediaHeaders = runner.mediaHeaders(source.json, sourceId)
        val extraHeaders = parseHeaders(headersJson)
        val headers = mediaHeaders + extraHeaders
        val range = call.request.header(HttpHeaders.Range)
        var uri = lenientUri(upstreamUrl)
        runCatching { validateTarget(uri, "视频") }.onFailure { error ->
            call.respond(HttpStatusCode.BadRequest, ApiError("invalid_video", error.message ?: "拒绝访问视频地址"))
            return
        }
        var referer = refererHint?.takeIf { it.startsWith("http://", true) || it.startsWith("https://", true) }
            ?: headers.entries.firstOrNull { it.key.equals("Referer", true) }?.value
        var lastStatus = 0
        var streamResponse: HttpResponse<java.io.InputStream>? = null

        for (attempt in 0 until MAX_REDIRECTS) {
            val request = buildRequest(uri, headers, referer, range)
            val resp = withContext(Dispatchers.IO) { client.send(request, HttpResponse.BodyHandlers.ofInputStream()) }
            lastStatus = resp.statusCode()
            if (lastStatus in 300..399) {
                val location = resp.headers().firstValue("location").orElse(null)
                resp.body().close()
                if (location.isNullOrBlank()) {
                    call.respond(HttpStatusCode.BadGateway, ApiError("video_fetch_failed", "上游重定向缺少地址"))
                    return
                }
                // 分片/密钥的 Referer 通常要求指向其所在 m3u8 地址；重定向跨站时改用新地址
                val resolved = lenientUri(uri.resolve(location).toString())
                runCatching { validateTarget(resolved, "视频") }.onFailure { error ->
                    call.respond(HttpStatusCode.BadRequest, ApiError("invalid_video", error.message ?: "拒绝访问重定向目标"))
                    return
                }
                if (resolved.host != uri.host) referer = resolved.toString()
                uri = resolved
                continue
            }
            streamResponse = resp
            break
        }

        val resp = streamResponse
        if (resp == null) {
            call.respond(HttpStatusCode.BadGateway, ApiError("video_fetch_failed", "视频重定向次数过多（HTTP $lastStatus）"))
            return
        }
        val body = resp.body()
        if (resp.statusCode() !in 200..299) {
            body.close()
            call.respond(HttpStatusCode.BadGateway, ApiError("video_fetch_failed", "上游返回 HTTP ${resp.statusCode()}"))
            return
        }
        val contentType = resp.headers().firstValue("content-type").orElse("").substringBefore(';').trim()
        val isPlaylist = contentType.contains("mpegurl", true) ||
            uri.toString().substringBefore('?').endsWith(".m3u8", ignoreCase = true)

        // 透传 Range/长度相关的响应头（播放器 seek 依赖 Content-Range / Accept-Ranges）
        resp.headers().firstValue("content-range").orElse(null)?.let { call.response.header(HttpHeaders.ContentRange, it) }
        resp.headers().firstValue("accept-ranges").orElse(null)?.let { call.response.header(HttpHeaders.AcceptRanges, it) }
        resp.headers().firstValue("etag").orElse(null)?.let { call.response.header(HttpHeaders.ETag, it) }

        if (isPlaylist) {
            val rawBytes = body.use { stream ->
                withContext(Dispatchers.IO) { readLimitedBytes(stream, MAX_PLAYLIST_BYTES) }
            }
            if (rawBytes == null) {
                call.respond(HttpStatusCode.BadGateway, ApiError("video_playlist_too_large", "播放列表文件过大"))
                return
            }
            val text = rawBytes.toString(StandardCharsets.UTF_8)
            val rewritten = rewritePlaylist(text, uri.toString(), sourceId, headersJson)
            val bytes = rewritten.toByteArray(StandardCharsets.UTF_8)
            call.response.header(HttpHeaders.CacheControl, "no-cache")
            call.respondBytesWriter(
                ContentType.parse("application/vnd.apple.mpegurl; charset=utf-8"),
                HttpStatusCode.OK,
                bytes.size.toLong(),
            ) { writeFully(ByteBuffer.wrap(bytes)) }
        } else {
            val resolvedType = runCatching { ContentType.parse(contentType.ifBlank { "application/octet-stream" }) }
                .getOrDefault(ContentType.Application.OctetStream)
            val length = resp.headers().firstValueAsLong("content-length").orElse(-1L).takeIf { it >= 0 }
            val status = HttpStatusCode.fromValue(resp.statusCode())
            resp.headers().firstValue("cache-control").orElse(null)?.let { call.response.header(HttpHeaders.CacheControl, it) }
            call.response.header("X-Accel-Buffering", "no")
            try {
                call.respondBytesWriter(resolvedType, status, length) {
                    val channel = this
                    body.use { stream ->
                        withContext(Dispatchers.IO) {
                            val buffer = ByteArray(COPY_BUFFER_BYTES)
                            while (true) {
                                val read = stream.read(buffer)
                                if (read <= 0) break
                                channel.writeFully(ByteBuffer.wrap(buffer, 0, read))
                            }
                        }
                    }
                }
            } catch (error: Throwable) {
                runCatching { body.close() }
                throw error
            }
        }
    }

    private fun buildRequest(
        uri: URI,
        headers: Map<String, String>,
        referer: String?,
        range: String?,
    ): HttpRequest {
        val builder = HttpRequest.newBuilder(uri).timeout(Duration.ofMinutes(5)).GET()
        headers.forEach { (name, value) ->
            if (name.isBlank() || value.isBlank() || name.lowercase() in RESTRICTED_HEADERS) return@forEach
            runCatching { builder.header(name, value) }
        }
        if (!referer.isNullOrBlank() && headers.keys.none { it.equals("Referer", true) }) {
            builder.header("Referer", referer)
        }
        if (headers.keys.none { it.equals("User-Agent", true) }) {
            builder.header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36")
        }
        if (!range.isNullOrBlank()) builder.header("Range", range)
        return builder.build()
    }

    /** 把 m3u8 中的媒体 URI 与 KEY/MAP 等属性 URI 全部改写成经本服务代理的地址。 */
    internal fun rewritePlaylist(text: String, baseUrl: String, sourceId: String, headersJson: String? = null): String =
        text.lines().joinToString("\n") { line ->
            val trimmed = line.trim()
            when {
                trimmed.isEmpty() -> line
                trimmed.startsWith("#") && URI_ATTR_REGEX.containsMatchIn(trimmed) ->
                    URI_ATTR_REGEX.replace(trimmed) { match ->
                        val resolved = resolveMaybe(match.groupValues[1], baseUrl)
                        "URI=\"${proxyUrl(sourceId, resolved, baseUrl, headersJson)}\""
                    }
                trimmed.startsWith("#") -> line
                else -> {
                    val resolved = resolveMaybe(trimmed, baseUrl)
                    if (resolved.startsWith("http://", true) || resolved.startsWith("https://", true)) {
                        proxyUrl(sourceId, resolved, baseUrl, headersJson)
                    } else line
                }
            }
        }

    private fun readLimitedBytes(input: java.io.InputStream, maxBytes: Int): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val read = input.read(buf)
            if (read <= 0) break
            total += read
            if (total > maxBytes) return null
            out.write(buf, 0, read)
        }
        return out.toByteArray()
    }

    private fun proxyUrl(sourceId: String, url: String, ref: String?, headersJson: String?): String =
        buildString {
            append("/api/video/stream?sourceId=").append(enc(sourceId))
            append("&url=").append(enc(url))
            if (!ref.isNullOrBlank()) append("&ref=").append(enc(ref))
            if (!headersJson.isNullOrBlank()) append("&hdr=").append(enc(headersJson))
        }

    private fun resolveMaybe(raw: String, baseUrl: String): String = when {
        raw.startsWith("data:") -> raw
        raw.startsWith("http://", true) || raw.startsWith("https://", true) -> raw
        else -> runCatching { URI(baseUrl).resolve(raw).toString() }.getOrDefault(raw)
    }

    private fun parseHeaders(headersJson: String?): Map<String, String> {
        if (headersJson.isNullOrBlank()) return emptyMap()
        return runCatching<Map<String, String>> {
            val obj = json.parseToJsonElement(headersJson) as? JsonObject ?: return@runCatching emptyMap()
            obj.entries
                .filter { (k, _) -> k.isNotBlank() && k.lowercase() !in RESTRICTED_HEADERS }
                .take(MAX_EXTRA_HEADERS)
                .mapNotNull { (k, v) -> (v as? JsonPrimitive)?.content?.let { k to it } }
                .toMap()
        }.getOrDefault(emptyMap())
    }

    private fun directMediaUrl(chapterUrl: String): String? {
        val clean = chapterUrl.substringBefore(",{")
        val url = clean.substringBefore('?')
        return if (MEDIA_EXT_REGEX.containsMatchIn(url)) clean.trim() else null
    }

    private fun isMediaUrl(url: String): Boolean =
        MEDIA_EXT_REGEX.containsMatchIn(url.substringBefore('?')) ||
            url.contains("m3u8", ignoreCase = true) ||
            url.contains("/video", ignoreCase = true)

    private fun lenientUri(value: String): URI = runCatching { URI(value) }
        .getOrElse { URI(URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20")) }

    private fun enc(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8)

    companion object {
        private const val MAX_REDIRECTS = 5
        private const val MAX_PLAYLIST_BYTES = 2 * 1024 * 1024
        private const val MAX_DANMAKU_BYTES = 5 * 1024 * 1024
        private const val MAX_EXTRA_HEADERS = 16
        private val RESTRICTED_HEADERS = setOf(
            "host", "connection", "content-length", "transfer-encoding", "upgrade",
            "x-forwarded-for", "x-real-ip", "forwarded",
        )
        private val URI_ATTR_REGEX = Regex("URI=\"([^\"]+)\"")
        private val BASE_URL_REGEX = Regex("(?i)<BaseURL[^>]*>([^<]*)</BaseURL>")
        private val MPD_URI_REGEX = Regex("(?i)(?:xlink:href|sourceURL)=\"([^\"]+)\"")
        private val MEDIA_EXT_REGEX = Regex("(?i)\\.(m3u8|mp4|m4v|webm|mkv|flv|ts|mov)(\$|/)")
    }
}

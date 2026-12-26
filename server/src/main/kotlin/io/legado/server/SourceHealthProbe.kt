package io.legado.server

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import org.jsoup.Jsoup
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.ConnectException
import java.net.URI
import java.net.UnknownHostException
import java.net.http.HttpClient
import java.net.http.HttpHeaders
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.HttpTimeoutException
import java.nio.ByteBuffer
import java.nio.charset.Charset
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.Flow
import javax.net.ssl.SSLException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

private val redirects = setOf(301, 302, 303, 307, 308)
private val urlOptions = Regex(",\\s*\\{")
private val dynamicRule = Regex("\\{\\{|@js:|<js>", RegexOption.IGNORE_CASE)
private val staticSearchPlaceholder = Regex("""\{\{\s*(key|page)\s*}}""")
private val authorityPrefix = Regex("^(?:https?:)?//")

internal class SourceHealthProbe(
    private val validateTarget: (URI) -> Unit = { NetworkSecurity.resolveAndValidateSafeHttpTarget(it, "书源") },
) {
    private val client = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(10))
        .followRedirects(HttpClient.Redirect.NEVER)
        .build()

    suspend fun check(sourceId: String, rawJson: String, timeoutMs: Long): SourceHealthCheckItem {
        val startNs = System.nanoTime()
        var name = sourceId
        fun item(category: String, code: Int = 0, error: String? = null) = SourceHealthCheckItem(
            id = sourceId,
            name = name,
            ok = category == "valid" || category == "slow",
            latencyMs = elapsedMs(startNs),
            statusCode = code,
            statusCategory = category,
            error = error,
        )
        fun timeout() = item("failed", error = "连接超时 (${timeoutMs}ms)")
        val source = try {
            SourceCodec.parse(rawJson)
        } catch (ex: IllegalArgumentException) {
            return item("failed", error = ex.message ?: "书源 JSON 无效")
        }
        name = source.name
        val rules = Json.parseToJsonElement(source.json).jsonObject
        val search = (rules["searchUrl"] as? JsonPrimitive)?.contentOrNull
        val target = probeTarget(source.url, search)
            ?: return item("unverified", error = "没有可静态检测的 HTTP(S) 地址；体检不会执行书源脚本")

        return try {
            withTimeoutOrNull(timeoutMs) {
                val response = fetch(target.uri, timeoutMs)
                val code = response.statusCode()
                when (code) {
                    in 200..299 -> when (val gate = inspectGate(response)) {
                        Gate.AMBIGUOUS -> item("unverified", code, "响应可能要求登录或验证，但证据不足")
                        Gate.UNEXPECTED_BODY -> item("unverified", code, "搜索入口未返回可检测的文本响应")
                        null -> if (target.originOnly) {
                            item("unverified", code, "站点已响应 (HTTP $code)，但无法验证搜索入口")
                        } else item(if (elapsedMs(startNs) > 2500) "slow" else "valid", code)
                        else -> item("blocked", code, "${gate.reason} (HTTP $code)")
                    }
                    401, 403, 407, 429, 451 -> item("blocked", code, "访问受限 (HTTP $code)")
                    404, 405 -> if (target.originOnly) {
                        item("unverified", code, "站点已响应 (HTTP $code)，但无法验证搜索入口")
                    } else item("failed", code, "响应异常 (HTTP $code)")
                    else -> item("failed", code, "响应异常 (HTTP $code)")
                }
            } ?: timeout()
        } catch (_: HttpTimeoutException) {
            timeout()
        } catch (_: UnknownHostException) {
            item("failed", error = "域名解析失败")
        } catch (_: SSLException) {
            item("failed", error = "SSL 证书或握手失败")
        } catch (_: ConnectException) {
            item("failed", error = "连接失败")
        } catch (ex: IllegalArgumentException) {
            item("failed", error = ex.message ?: "地址校验未通过")
        } catch (_: IOException) {
            item("failed", error = "HTTP 连接异常")
        }
    }

    private suspend fun fetch(initial: URI, timeoutMs: Long): HttpResponse<ByteArray> {
        var target = initial
        repeat(6) { hop ->
            // Always validate before sending, including absolute and relative redirects.
            runInterruptible(Dispatchers.IO) { validateTarget(target) }
            val request = HttpRequest.newBuilder(target)
                .timeout(Duration.ofMillis(timeoutMs))
                .header("User-Agent", "Legado-SourceHealthProbe")
                .header("Accept", "text/html,application/xhtml+xml,application/json,application/xml;q=0.9,*/*;q=0.8")
                .header("Accept-Encoding", "identity")
                .GET()
                .build()
            val response = readSample(request)
            val location = response.headers().firstValue("Location").orElse(null)
            if (response.statusCode() !in redirects || location.isNullOrBlank()) return response
            require(hop < 5) { "HTTP 重定向次数过多" }
            val next = httpUri(target.resolve(location).toString())
                ?: throw IllegalArgumentException("无效的 HTTP 重定向地址")
            require(target.scheme != "https" || next.scheme == "https") { "不允许 HTTPS 重定向到 HTTP" }
            target = next
        }
        error("Unreachable")
    }

    private suspend fun readSample(request: HttpRequest): HttpResponse<ByteArray> = suspendCancellableCoroutine { continuation ->
        val future = client.sendAsync(request) { info ->
            val limit = if (info.statusCode() in 200..299 && headerGate(info.headers()) == null && isTextResponse(info.headers())) {
                SAMPLE_BYTES
            } else 0
            SampleSubscriber(limit)
        }
        continuation.invokeOnCancellation { future.cancel(true) }
        future.whenComplete { response, error ->
            if (error != null) continuation.resumeWithException((error as? CompletionException)?.cause ?: error)
            else continuation.resume(response)
        }
    }

    companion object {
        val shared = SourceHealthProbe()
        val permits = Semaphore(8)
    }
}

private const val SAMPLE_BYTES = 16 * 1024

/** Keep only a prefix and cancel the remaining download. The request future stays cancellable during sampling. */
private class SampleSubscriber(private val limit: Int) : HttpResponse.BodySubscriber<ByteArray> {
    private val result = CompletableFuture<ByteArray>()
    private val sample = ByteArrayOutputStream(limit)
    private lateinit var subscription: Flow.Subscription

    override fun getBody() = result

    override fun onSubscribe(subscription: Flow.Subscription) {
        this.subscription = subscription
        if (limit == 0) finishSample() else subscription.request(1)
    }

    override fun onNext(buffers: List<ByteBuffer>) {
        for (buffer in buffers) {
            val bytes = ByteArray(minOf(buffer.remaining(), limit - sample.size()))
            buffer.get(bytes)
            sample.writeBytes(bytes)
            if (sample.size() == limit) {
                finishSample()
                return
            }
        }
        subscription.request(1)
    }

    private fun finishSample() {
        result.complete(sample.toByteArray())
        subscription.cancel()
    }

    override fun onError(error: Throwable) {
        result.completeExceptionally(error)
    }

    override fun onComplete() {
        result.complete(sample.toByteArray())
    }
}

private enum class Gate(val reason: String) {
    CHALLENGE("需要验证码或浏览器验证"), AUTH("需要身份验证"), DENIED("访问受限"), AMBIGUOUS(""), UNEXPECTED_BODY("");
}

private fun headerGate(headers: HttpHeaders): Gate? = when {
    headers.firstValue("cf-mitigated").orElse("").equals("challenge", ignoreCase = true) -> Gate.CHALLENGE
    headers.allValues("WWW-Authenticate").any { it.isNotBlank() } -> Gate.AUTH
    else -> null
}

private val charsetParameter = Regex("""(?:^|;)\s*charset\s*=\s*"?([\w.:-]+)""", RegexOption.IGNORE_CASE)
private val challengeHeadings = setOf(
    "just a moment", "checking your browser", "verify you are human", "verify that you are human",
    "human verification", "captcha verification", "security verification", "人机验证", "安全验证", "验证码验证",
)
private val authHeadings = setOf(
    "login", "log in", "sign in", "login required", "authentication required", "please sign in to continue",
    "please log in to continue", "登录", "用户登录", "请先登录", "请登录后继续", "需要登录",
)
private val deniedHeadings = setOf("access denied", "request blocked", "访问被拒绝", "访问受限")

private fun gateHeading(text: String) = text.trim().trimEnd('.', '!', '…', '。', '！').lowercase()

private fun HttpHeaders.contentType() = firstValue("Content-Type").orElse("")
private fun String.mimeType() = substringBefore(';').trim().lowercase()

private fun isTextResponse(headers: HttpHeaders): Boolean {
    val mime = headers.contentType().mimeType()
    val encoding = headers.firstValue("Content-Encoding").orElse("identity")
    return encoding.equals("identity", ignoreCase = true) && (
        mime.isEmpty() || mime.startsWith("text/") || mime == "application/javascript" ||
            (mime.startsWith("application/") && (mime.endsWith("/json") || mime.endsWith("/xml") ||
                mime.endsWith("+json") || mime.endsWith("+xml")))
    )
}

private fun inspectGate(response: HttpResponse<ByteArray>): Gate? {
    headerGate(response.headers())?.let { return it }
    val bytes = response.body()
    if (bytes.isEmpty()) return Gate.UNEXPECTED_BODY
    val contentType = response.headers().contentType()
    val mime = contentType.mimeType()
    val charset = charsetParameter.find(contentType)?.groupValues?.get(1)?.let {
        runCatching { Charset.forName(it) }.getOrNull()
    } ?: Charsets.UTF_8
    val text = String(bytes, charset).trim().trimStart('\uFEFF').trimStart()
    if (text.isBlank() || (mime.isEmpty() && '\u0000' in text)) return Gate.UNEXPECTED_BODY
    if (mime.endsWith("/json") || mime.endsWith("+json") || text.startsWith('{')) {
        val obj = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        for (field in listOf("code", "error", "status")) {
            val token = (obj[field] as? JsonPrimitive)?.contentOrNull?.lowercase()?.replace('-', '_')
            when (token) {
                "captcha_required", "challenge_required", "verification_required" -> return Gate.CHALLENGE
                "auth_required", "authentication_required", "login_required", "unauthenticated", "unauthorized" -> return Gate.AUTH
                "access_denied", "forbidden", "rate_limit_exceeded", "too_many_requests" -> return Gate.DENIED
                "401", "403", "407", "429" -> if ((obj["success"] as? JsonPrimitive)?.contentOrNull == "false") {
                    return if (token == "401" || token == "407") Gate.AUTH else Gate.DENIED
                }
            }
        }
        return null
    }
    if (mime != "text/html" && mime != "application/xhtml+xml" && !text.startsWith('<')) return null
    val document = Jsoup.parse(text)
    val title = gateHeading(document.title())
    val heading = gateHeading(document.selectFirst("h1")?.text().orEmpty())
    val challengeHeading = title in challengeHeadings || heading in challengeHeadings
    val providerChallenge = document.selectFirst(
        "script[src*=/cdn-cgi/challenge-platform/], form[action*=/cdn-cgi/challenge-platform/]",
    ) != null
    val challengeControl = document.selectFirst(
        "#challenge-form, [data-sitekey].g-recaptcha, [data-sitekey].h-captcha, [data-sitekey].cf-turnstile, input[name=captcha]",
    ) != null
    if ((challengeHeading && (challengeControl || providerChallenge)) || (challengeControl && providerChallenge)) {
        return Gate.CHALLENGE
    }
    val authHeading = title in authHeadings || heading in authHeadings
    val passwordForm = document.selectFirst("form input[type=password]") != null
    if (authHeading && passwordForm) return Gate.AUTH
    if (title in deniedHeadings && heading in deniedHeadings) return Gate.DENIED
    return if (challengeHeading || providerChallenge || title in deniedHeadings || heading in deniedHeadings || authHeading) {
        Gate.AMBIGUOUS
    } else null
}

private fun elapsedMs(startNs: Long) = (System.nanoTime() - startNs) / 1_000_000

private fun httpUri(value: String): URI? {
    val input = value.substringBefore('#').trim().let { if (it.startsWith("//")) "https:$it" else it }
    return runCatching { URI.create(input) }.getOrNull()?.takeIf {
        it.scheme in setOf("http", "https") && !it.host.isNullOrBlank() && it.rawUserInfo == null
    }
}

private data class HealthTarget(val uri: URI, val originOnly: Boolean)

private fun URI.originTarget() = HealthTarget(URI.create("$scheme://$rawAuthority/"), originOnly = true)

private fun literalSearchUri(url: String, origin: URI?): URI? {
    val input = url.substringBefore('#')
    if (input.isBlank()) return null
    val afterSlashes = authorityPrefix.find(input)?.range?.last?.plus(1) ?: 0
    val pathStart = if (afterSlashes == 0) 0 else {
        input.indexOfAny(charArrayOf('/', '?'), startIndex = afterSlashes).takeIf { it >= 0 } ?: input.length
    }
    val authority = input.substring(0, pathStart)
    val pathAndQuery = staticSearchPlaceholder.replace(input.substring(pathStart)) {
        if (it.groupValues[1] == "key") "Legado" else "1"
    }
    val literal = authority + pathAndQuery
    if (dynamicRule.containsMatchIn(literal)) return null
    httpUri(literal)?.let { return it }
    if (origin == null || afterSlashes > 0) return null
    val relative = runCatching { URI.create(literal) }.getOrNull() ?: return null
    if (relative.isAbsolute || relative.rawAuthority != null) return null
    return httpUri(origin.resolve(relative).toString())
}

private fun probeTarget(sourceUrl: String, searchUrl: String?): HealthTarget? {
    val fallback = httpUri(sourceUrl)?.originTarget()
    val rule = searchUrl?.trim() ?: return fallback
    val options = urlOptions.find(rule)
    val url = options?.let { rule.substring(0, it.range.first).trimEnd() } ?: rule
    if (options == null) {
        literalSearchUri(url, fallback?.uri)?.let { return HealthTarget(it, originOnly = false) }
    }
    // URL options may change method, authentication or body. Do not emulate them.
    val marker = dynamicRule.find(url) ?: return httpUri(url)?.originTarget() ?: fallback
    val prefix = httpUri(url.substring(0, marker.range.first)) ?: return fallback
    // A partly interpolated host is not a literal target. Only use a fixed origin.
    if (prefix.rawPath.isNullOrEmpty() && prefix.rawQuery == null) return fallback
    return prefix.originTarget()
}

package io.legado.server

import io.ktor.client.call.body
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.options
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLEncoder
import java.nio.file.Files

/**
 * 内置浏览器代理路由的 review 回归：
 * 1. POST /res、/submit 必须先校验票据，再读请求体；即使票据有效也要限制 body 大小；
 * 2. CORS 只允许 sandbox iframe 的 `Origin: null` 或同源，不能原样回显任意站点并带 credentials。
 *
 * 全测试不触网：非法票据在发请求前就被拒绝；有效票据 + 超大 body 在读取上限处就 413。
 */
class WebViewProxyRouteTest {

    private val sourceId = "https://webview.example.com"
    private val target = "https://webview.example.com/login"

    @Test
    fun `proxy form posts validate ticket before reading body and enforce body limit`() = testApplication {
        val dataDir = Files.createTempDirectory("legado-webview-route")
        val dbPath = dataDir.resolve("legado.sqlite").toString()
        val seed = Database(dbPath)
        try {
            seed.initialize("test-password-1234")
            seed.importSources(
                listOf(
                    """{"bookSourceUrl":"$sourceId","bookSourceName":"WebView Test","enabled":true,"loginUrl":"$target"}""",
                ),
            )
        } finally {
            seed.close()
        }

        try {
            val config = ServerConfig(
                host = "0.0.0.0", port = 8080, databasePath = dbPath,
                coverCacheDirectory = dataDir.resolve("covers"), webDavDirectory = dataDir.resolve("webdav"),
                initialAdminPassword = "test-password-1234", secureCookies = false,
            )
            application { legadoApplication(config) }
            val client = createClient {
                install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true; explicitNulls = false }) }
                install(HttpCookies)
            }
            val csrf = login(client, "test-password-1234")
            val session = client.post("/api/sources/${enc(sourceId)}/browser/session") {
                contentType(ContentType.Application.Json)
                header("X-CSRF-Token", csrf)
                setBody(SourceBrowserSessionRequest(url = target))
            }
            assertEquals(HttpStatusCode.OK, session.status)
            val token = session.body<SourceBrowserSessionResponse>().token
            val oversized = ByteArray(WebViewProxy.MAX_FORM_BODY_BYTES + 1)

            // 非法票据：先鉴权，绝不先读 1MB body；走代理错误页而不是 413。
            for (path in listOf("/res", "/submit")) {
                val invalid = client.post("${proxyBase(sourceId)}/$path") {
                    parameter("t", "deadbeef")
                    parameter("u", target)
                    contentType(ContentType.Application.Json)
                    setBody(oversized)
                }
                assertEquals("$path 非法票据不得先读 body", HttpStatusCode.BadGateway, invalid.status)
            }

            // 有效票据：body 超过上限时必须在转上游之前 413。
            for (path in listOf("/res", "/submit")) {
                val tooLarge = client.post("${proxyBase(sourceId)}/$path") {
                    parameter("t", token)
                    parameter("u", target)
                    contentType(ContentType.Application.Json)
                    setBody(oversized)
                }
                assertEquals("$path 必须限制请求体大小", HttpStatusCode.PayloadTooLarge, tooLarge.status)
            }
        } finally {
            runCatching { dataDir.toFile().deleteRecursively() }
        }
    }

    @Test
    fun `proxy cors only allows null or same origin`() = testApplication {
        val dataDir = Files.createTempDirectory("legado-webview-cors")
        val dbPath = dataDir.resolve("legado.sqlite").toString()
        val seed = Database(dbPath)
        try {
            seed.initialize("test-password-1234")
            seed.importSources(
                listOf(
                    """{"bookSourceUrl":"$sourceId","bookSourceName":"WebView Test","enabled":true,"loginUrl":"$target"}""",
                ),
            )
        } finally {
            seed.close()
        }

        try {
            val config = ServerConfig(
                host = "0.0.0.0", port = 8080, databasePath = dbPath,
                coverCacheDirectory = dataDir.resolve("covers"), webDavDirectory = dataDir.resolve("webdav"),
                initialAdminPassword = "test-password-1234", secureCookies = false,
            )
            application { legadoApplication(config) }
            val client = createClient { }

            // sandbox iframe 的 opaque origin：允许，并允许 credentials。
            val nullOrigin = client.options(proxyBase(sourceId) + "/res") {
                header(HttpHeaders.Origin, "null")
            }
            assertEquals(HttpStatusCode.OK, nullOrigin.status)
            assertEquals("null", nullOrigin.headers[HttpHeaders.AccessControlAllowOrigin])
            assertEquals("true", nullOrigin.headers["Access-Control-Allow-Credentials"])

            // 同源：允许回显（测试引擎的宿主是 http://localhost）。
            val sameOrigin = client.options(proxyBase(sourceId) + "/res") {
                header(HttpHeaders.Origin, "http://localhost")
            }
            assertEquals(HttpStatusCode.OK, sameOrigin.status)
            assertEquals("http://localhost", sameOrigin.headers[HttpHeaders.AccessControlAllowOrigin])

            // 任意外部站点：预检 403，且不回显 ACAO。
            val evilOrigin = client.options(proxyBase(sourceId) + "/submit") {
                header(HttpHeaders.Origin, "https://evil.example")
            }
            assertEquals(HttpStatusCode.Forbidden, evilOrigin.status)
            assertNull(evilOrigin.headers[HttpHeaders.AccessControlAllowOrigin])

            // 正常代理响应同样不能给外部 Origin 回显 credentials 许可。
            val proxyInvalid = client.get(proxyBase(sourceId) + "/res") {
                parameter("t", "deadbeef")
                parameter("u", target)
                header(HttpHeaders.Origin, "https://evil.example")
            }
            assertEquals(HttpStatusCode.BadGateway, proxyInvalid.status)
            assertNull(proxyInvalid.headers[HttpHeaders.AccessControlAllowOrigin])
            assertNull(proxyInvalid.headers["Access-Control-Allow-Credentials"])

            val proxyNull = client.get(proxyBase(sourceId) + "/res") {
                parameter("t", "deadbeef")
                parameter("u", target)
                header(HttpHeaders.Origin, "null")
            }
            assertEquals(HttpStatusCode.BadGateway, proxyNull.status)
            assertEquals("null", proxyNull.headers[HttpHeaders.AccessControlAllowOrigin])
            assertTrue(proxyNull.headers["Access-Control-Allow-Credentials"] == "true")
            assertFalse(proxyNull.headers[HttpHeaders.AccessControlAllowOrigin].orEmpty().contains("evil"))
        } finally {
            runCatching { dataDir.toFile().deleteRecursively() }
        }
    }

    private fun proxyBase(sourceId: String): String = "/api/sources/${enc(sourceId)}/browser"

    private fun enc(value: String): String = URLEncoder.encode(value, Charsets.UTF_8)

    private suspend fun login(client: io.ktor.client.HttpClient, pass: String): String {
        val res = client.post("/api/auth/login") {
            contentType(ContentType.Application.Json)
            setBody(LoginRequest(password = pass))
        }
        assertEquals(HttpStatusCode.OK, res.status)
        return res.body<LoginResponse>().csrfToken
    }
}

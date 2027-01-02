package io.legado.server

import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class DebugLogBufferTest {

    @Test
    fun `ring buffer enforces capacity, filters by sinceId level query, and redacts secrets`() {
        val buffer = DebugLogBuffer("backend", capacity = 3)
        val e1 = buffer.append("info", "Authorization: Bearer super-secret-token")
        buffer.append("warn", """{"password":"my-password","ok":true}""")
        buffer.append("error", "request failed cookie: sid=abc123")
        val e4 = buffer.append("info", "after eviction token=xyz789")

        val all = buffer.query(limit = 10)
        assertEquals(3, all.count)
        assertTrue("最老的条目应被环形淘汰", all.entries.none { it.id == e1.id })
        assertTrue(all.entries.any { it.message.contains("[REDACTED]") })
        assertFalse(all.entries.joinToString("\n") { it.message }.contains("my-password"))
        assertFalse(all.entries.joinToString("\n") { it.message }.contains("abc123"))
        assertFalse(all.entries.joinToString("\n") { it.message }.contains("xyz789"))

        val errorsOnly = buffer.query(level = "error")
        assertEquals(1, errorsOnly.count)
        assertEquals("error", errorsOnly.entries.single().level)

        val since = buffer.query(sinceId = e4.id - 1)
        assertEquals(listOf(e4.id), since.entries.map { it.id })

        val searched = buffer.query(queryText = "eviction")
        assertEquals(1, searched.count)
        assertEquals(e4.id, searched.entries.single().id)

        val text = DebugLogBuffer.formatText(searched)
        assertTrue(text.contains("[INFO]"))
        assertTrue(text.contains("eviction"))
    }

    @Test
    fun `debug log routes require auth and csrf and keep backend and frontend separated`() = testApplication {
        val dbPath = Files.createTempFile("legado-debug-logs-", ".sqlite").toString()
        val tempDir = Files.createTempDirectory("legado-debug-logs-dir")
        try {
            val config = ServerConfig(
                host = "0.0.0.0",
                port = 8080,
                databasePath = dbPath,
                coverCacheDirectory = tempDir,
                webDavDirectory = tempDir.resolve("webdav"),
                initialAdminPassword = "admin-debug-pass",
                secureCookies = false,
            )
            application { legadoApplication(config) }
            val json = Json { ignoreUnknownKeys = true }
            val client = createClient {
                install(HttpCookies)
                install(ContentNegotiation) { json(json) }
            }

            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/debug/logs/backend").status)
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/debug/logs/frontend").status)

            val login = client.post("/api/auth/login") {
                contentType(ContentType.Application.Json)
                setBody("""{"password":"admin-debug-pass"}""")
            }
            assertEquals(HttpStatusCode.OK, login.status)
            val csrf = json.parseToJsonElement(login.bodyAsText()).jsonObject["csrfToken"]!!.jsonPrimitive.content

            // 默认关闭：必须返回 403 debug_logs_disabled
            assertEquals("""{"enabled":false}""", client.get("/api/debug/logs/config").bodyAsText())
            assertEquals(HttpStatusCode.Forbidden, client.get("/api/debug/logs/backend").status)
            assertEquals(HttpStatusCode.Forbidden, client.get("/api/debug/logs/frontend").status)
            assertEquals(
                HttpStatusCode.Forbidden,
                client.post("/api/debug/logs/frontend") {
                    header("X-CSRF-Token", csrf)
                    contentType(ContentType.Application.Json)
                    setBody("""{"entries":[{"level":"error","message":"blocked-when-off"}]}""")
                }.status,
            )

            // 开启开关（需要 CSRF）
            val enableResp = client.post("/api/debug/logs/config") {
                header("X-CSRF-Token", csrf)
                contentType(ContentType.Application.Json)
                setBody("""{"enabled":true}""")
            }
            assertEquals(HttpStatusCode.OK, enableResp.status)
            assertEquals("""{"enabled":true}""", client.get("/api/debug/logs/config").bodyAsText())

            DebugLogs.backend.clear()
            DebugLogs.frontend.clear()
            DebugLogs.backend.append("info", "backend-only-marker")

            // Missing CSRF on POST must be rejected
            val noCsrf = client.post("/api/debug/logs/frontend") {
                contentType(ContentType.Application.Json)
                setBody("""{"entries":[{"level":"error","message":"frontend-only-marker"}]}""")
            }
            assertEquals(HttpStatusCode.Forbidden, noCsrf.status)

            // Valid CSRF POST writes only to frontend channel
            val postResp = client.post("/api/debug/logs/frontend") {
                header("X-CSRF-Token", csrf)
                contentType(ContentType.Application.Json)
                setBody("""{"entries":[{"level":"error","message":"frontend-only-marker"}]}""")
            }
            assertEquals(HttpStatusCode.Accepted, postResp.status)

            val backendText = client.get("/api/debug/logs/backend?format=text").bodyAsText()
            val frontendText = client.get("/api/debug/logs/frontend?format=text").bodyAsText()
            assertTrue(backendText.contains("backend-only-marker"))
            assertFalse(backendText.contains("frontend-only-marker"))
            assertTrue(frontendText.contains("frontend-only-marker"))
            assertFalse(frontendText.contains("backend-only-marker"))

            assertEquals(HttpStatusCode.NoContent, client.delete("/api/debug/logs/frontend") {
                header("X-CSRF-Token", csrf)
            }.status)
            assertTrue(client.get("/api/debug/logs/frontend?format=text").bodyAsText().isEmpty())
            assertTrue(client.get("/api/debug/logs/backend?format=text").bodyAsText().contains("backend-only-marker"))

            // 再次关闭开关
            assertEquals(
                HttpStatusCode.OK,
                client.post("/api/debug/logs/config") {
                    header("X-CSRF-Token", csrf)
                    contentType(ContentType.Application.Json)
                    setBody("""{"enabled":false}""")
                }.status,
            )
            assertEquals(HttpStatusCode.Forbidden, client.get("/api/debug/logs/backend").status)
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(dbPath))
            tempDir.toFile().deleteRecursively()
        }
    }
}

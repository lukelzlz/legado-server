package io.legado.server

import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path

class I18nLocaleAndErrorTest {

    @Test
    fun `test locale matching and message resolution logic`() {
        assertEquals("zh-CN", ServerMessages.matchLocale(null))
        assertEquals("zh-CN", ServerMessages.matchLocale(""))
        assertEquals("zh-CN", ServerMessages.matchLocale("zh-CN,zh;q=0.9"))
        assertEquals("zh-CN", ServerMessages.matchLocale("zh-TW,zh;q=0.9"))
        assertEquals("zh-CN", ServerMessages.matchLocale("zh-HK"))
        assertEquals("zh-CN", ServerMessages.matchLocale("zh-Hant-TW"))
        assertEquals("en-US", ServerMessages.matchLocale("en-US,en;q=0.9"))
        assertEquals("en-US", ServerMessages.matchLocale("en"))
        assertEquals("zh-CN", ServerMessages.matchLocale("ja-JP,ja;q=0.9"))
        assertEquals("zh-CN", ServerMessages.matchLocale("ja"))
        assertEquals("en-US", ServerMessages.matchLocale("ja-JP,en-US;q=0.8"))
        assertEquals("zh-CN", ServerMessages.matchLocale("fr-FR,fr;q=0.8"))

        assertEquals("zh-CN", ServerMessages.normalizeLocale("zh-CN"))
        assertEquals("zh-CN", ServerMessages.normalizeLocale("zh"))
        assertEquals("en-US", ServerMessages.normalizeLocale("en-US"))
        assertEquals("en-US", ServerMessages.normalizeLocale("en"))
        assertNull(ServerMessages.normalizeLocale("zh-TW"))
        assertNull(ServerMessages.normalizeLocale("ja-JP"))
        assertNull(ServerMessages.normalizeLocale("ja"))

        assertEquals("Authentication required", ServerMessages.resolve("unauthenticated", "请先登录", "en-US"))
        assertEquals("请先登录", ServerMessages.resolve("unauthenticated", "请先登录", "ja-JP"))
        assertEquals("请先登录", ServerMessages.resolve("unauthenticated", "请先登录", "zh-TW"))
        assertEquals("请先登录", ServerMessages.resolve("unauthenticated", "请先登录", "zh-CN"))

        // Fallback for unknown code
        assertEquals("自定义回退", ServerMessages.resolve("custom_unknown_code", "自定义回退", "en-US"))
    }

    @Test
    fun `test locale setting routes and accept-language error localization`() = testApplication {
        val dbPath = Files.createTempFile("legado-i18n-routes", ".sqlite").toString()
        val tempDir = Files.createTempDirectory("legado-i18n-routes")
        val password = "admin-secret-password-123"

        try {
            val config = ServerConfig(
                host = "0.0.0.0",
                port = 8080,
                databasePath = dbPath,
                coverCacheDirectory = tempDir,
                webDavDirectory = tempDir.resolve("webdav"),
                initialAdminPassword = password,
                secureCookies = false,
            )
            application { legadoApplication(config) }
            val client = createClient {
                install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true; explicitNulls = false }) }
                install(HttpCookies)
            }

            // 1. Unauthenticated Accept-Language error translation
            val respEn = client.get("/api/sources") {
                header(HttpHeaders.AcceptLanguage, "en-US,en;q=0.9")
            }
            assertEquals(HttpStatusCode.Unauthorized, respEn.status)
            val errEn = respEn.body<ApiError>()
            assertEquals("unauthenticated", errEn.code)
            assertEquals("Authentication required", errEn.message)

            val respJa = client.get("/api/sources") {
                header(HttpHeaders.AcceptLanguage, "ja-JP,ja;q=0.9")
            }
            assertEquals(HttpStatusCode.Unauthorized, respJa.status)
            val errJa = respJa.body<ApiError>()
            assertEquals("unauthenticated", errJa.code)
            assertEquals("请先登录", errJa.message)

            val respTw = client.get("/api/sources") {
                header(HttpHeaders.AcceptLanguage, "zh-TW")
            }
            assertEquals(HttpStatusCode.Unauthorized, respTw.status)
            val errTw = respTw.body<ApiError>()
            assertEquals("unauthenticated", errTw.code)
            assertEquals("请先登录", errTw.message)

            // 2. Initial locale query without session
            val initLocaleResp = client.get("/api/settings/locale")
            assertEquals(HttpStatusCode.OK, initLocaleResp.status)
            val initLocaleBody = initLocaleResp.body<LocaleSettingResponse>()
            assertNull(initLocaleBody.locale)

            // 3. PUT without auth should fail
            val unauthPut = client.put("/api/settings/locale") {
                contentType(ContentType.Application.Json)
                setBody(LocaleSettingRequest("en-US"))
            }
            assertEquals(HttpStatusCode.Unauthorized, unauthPut.status)

            // 4. Login
            val loginResp = client.post("/api/auth/login") {
                contentType(ContentType.Application.Json)
                setBody(LoginRequest(password))
            }
            assertEquals(HttpStatusCode.OK, loginResp.status)
            val csrf = loginResp.body<LoginResponse>().csrfToken

            // 5. Invalid locale PUT
            val invalidPut = client.put("/api/settings/locale") {
                header(AuthService.CSRF_HEADER, csrf)
                header(HttpHeaders.AcceptLanguage, "en-US")
                contentType(ContentType.Application.Json)
                setBody(LocaleSettingRequest("xyz-invalid"))
            }
            assertEquals(HttpStatusCode.BadRequest, invalidPut.status)
            val invalidErr = invalidPut.body<ApiError>()
            assertEquals("invalid_locale", invalidErr.code)
            assertEquals("Unsupported language code", invalidErr.message)

            // 6. Valid locale PUT -> en-US
            val validPut = client.put("/api/settings/locale") {
                header(AuthService.CSRF_HEADER, csrf)
                contentType(ContentType.Application.Json)
                setBody(LocaleSettingRequest("en-US"))
            }
            assertEquals(HttpStatusCode.OK, validPut.status)
            assertEquals("en-US", validPut.body<LocaleSettingResponse>().locale)

            // 7. GET should now return "en-US"
            val updatedGet = client.get("/api/settings/locale")
            assertEquals(HttpStatusCode.OK, updatedGet.status)
            assertEquals("en-US", updatedGet.body<LocaleSettingResponse>().locale)

            // 8. Unsupported locales (ja-JP / zh-TW) should be rejected
            for (unsupported in listOf("ja", "ja-JP", "zh-TW")) {
                val rejectedPut = client.put("/api/settings/locale") {
                    header(AuthService.CSRF_HEADER, csrf)
                    contentType(ContentType.Application.Json)
                    setBody(LocaleSettingRequest(unsupported))
                }
                assertEquals(HttpStatusCode.BadRequest, rejectedPut.status)
                assertEquals("invalid_locale", rejectedPut.body<ApiError>().code)
            }

            // 9. Update back to zh-CN via alias
            val zhPut = client.put("/api/settings/locale") {
                header(AuthService.CSRF_HEADER, csrf)
                contentType(ContentType.Application.Json)
                setBody(LocaleSettingRequest("zh"))
            }
            assertEquals(HttpStatusCode.OK, zhPut.status)
            assertEquals("zh-CN", zhPut.body<LocaleSettingResponse>().locale)

            val zhGet = client.get("/api/settings/locale")
            assertEquals("zh-CN", zhGet.body<LocaleSettingResponse>().locale)

            // 10. Legacy DB values (ja-JP / zh-TW) are normalized to zh-CN and written back on GET
            Database(dbPath).use { dbHandle ->
                for (legacy in listOf("ja-JP", "zh-TW")) {
                    dbHandle.setSetting("locale", legacy)
                    val healedResp = client.get("/api/settings/locale")
                    assertEquals(HttpStatusCode.OK, healedResp.status)
                    assertEquals("zh-CN", healedResp.body<LocaleSettingResponse>().locale)
                    assertEquals("zh-CN", dbHandle.getSetting("locale"))
                }
            }

        } finally {
            runCatching { Files.deleteIfExists(Path.of(dbPath)) }
            runCatching { tempDir.toFile().deleteRecursively() }
        }
    }

    @Test
    fun `test database initialize heals legacy ja-JP and zh-TW locale settings to zh-CN`() {
        val dbPath = Files.createTempFile("legado-i18n-heal", ".sqlite").toString()
        try {
            Database(dbPath).use { db ->
                db.initialize("admin-secret-password-123")
                assertNull(db.getSetting("locale"))

                for (legacy in listOf("ja-JP", "zh-TW")) {
                    db.setSetting("locale", legacy)
                    db.initialize("admin-secret-password-123")
                    assertEquals("zh-CN", db.getSetting("locale"))
                }

                // Valid locale remains untouched across restarts
                db.setSetting("locale", "en-US")
                db.initialize("admin-secret-password-123")
                assertEquals("en-US", db.getSetting("locale"))
            }
        } finally {
            runCatching { Files.deleteIfExists(Path.of(dbPath)) }
        }
    }
}

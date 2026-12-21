package io.legado.server

import io.ktor.client.call.body
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path

/**
 * PROPOSAL-040 / ADR-039：双轨字符级阅读进度（`scrollPosition` + `chapterPos`）
 * 与离线重连 `clientUpdatedAt` 单调防回退守卫回归测试。
 */
class DualTrackProgressAndGuardTest {

    private val sourceId = "https://novel.example.com"
    private val bookUrl = "$sourceId/book/42"

    @Test
    fun `chapterPos round trips including zero and clears when chapter changes without chapterPos`() = testApplication {
        val dataDir = Files.createTempDirectory("legado-dual-progress")
        val dbPath = dataDir.resolve("legado.sqlite").toString()
        try {
            val config = ServerConfig(
                host = "0.0.0.0", port = 8080, databasePath = dbPath,
                coverCacheDirectory = dataDir.resolve("covers"),
                webDavDirectory = dataDir.resolve("webdav"),
                initialAdminPassword = "test-password-1234", secureCookies = false,
            )
            application { legadoApplication(config) }
            val client = createClient {
                install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true; explicitNulls = false }) }
                install(HttpCookies)
            }
            val csrf = login(client, "test-password-1234")

            // 1. 0 是合法章首字符偏移，绝不能被误判为 null
            val zeroRes = client.put("/api/reading-progress") {
                header("X-CSRF-Token", csrf)
                contentType(ContentType.Application.Json)
                setBody(ReadingProgress(sourceId, bookUrl, "$bookUrl/ch0", 0, 0.0, chapterPos = 0))
            }
            assertEquals(HttpStatusCode.OK, zeroRes.status)
            assertEquals(0, zeroRes.body<ReadingProgress>().chapterPos)
            assertEquals(
                0,
                client.get("/api/reading-progress?sourceId=${enc(sourceId)}&bookUrl=${enc(bookUrl)}").body<ReadingProgress>().chapterPos,
            )

            // 2. 写入非零字符偏移，并在书架查询中同样透出
            client.post("/api/bookshelf") {
                header("X-CSRF-Token", csrf)
                contentType(ContentType.Application.Json)
                setBody(BookshelfWriteRequest(sourceId, bookUrl, "诡秘之主", "爱潜水的乌贼", "$bookUrl/toc"))
            }
            val midRes = client.put("/api/reading-progress") {
                header("X-CSRF-Token", csrf)
                contentType(ContentType.Application.Json)
                setBody(ReadingProgress(sourceId, bookUrl, "$bookUrl/ch5", 5, 0.45, chapterTitle = "第六章 占卜家", chapterPos = 1860))
            }
            assertEquals(HttpStatusCode.OK, midRes.status)
            assertEquals(1860, midRes.body<ReadingProgress>().chapterPos)

            val shelf = client.get("/api/bookshelf").body<List<BookshelfItem>>()
            val shelfBook = shelf.first { it.bookUrl == bookUrl }
            assertEquals(5, shelfBook.chapterIndex)
            assertEquals(1860, shelfBook.chapterPos)

            // WebDAV bookProgress 文件同步写入小说 durChapterPos
            val progressFile = Files.walk(dataDir.resolve("webdav")).use { paths ->
                paths.filter { Files.isRegularFile(it) && it.fileName.toString().endsWith(".json") }.findFirst().orElse(null)
            }
            assertNotNull("小说保存应镜像生成 bookProgress 文件", progressFile)
            val fileObj = Json.parseToJsonElement(Files.readString(progressFile!!)) as JsonObject
            assertEquals(1860, fileObj["durChapterPos"]!!.jsonPrimitive.intOrNull)

            // 3. 切到新章节但未传 chapterPos（如旧客户端写入）⇒ 必须清空旧章的 1860，绝不跨章污染
            val legacyNext = client.put("/api/reading-progress") {
                header("X-CSRF-Token", csrf)
                contentType(ContentType.Application.Json)
                setBody(ReadingProgress(sourceId, bookUrl, "$bookUrl/ch6", 6, 0.2))
            }
            assertEquals(HttpStatusCode.OK, legacyNext.status)
            assertNull(legacyNext.body<ReadingProgress>().chapterPos)
            assertNull(
                client.get("/api/reading-progress?sourceId=${enc(sourceId)}&bookUrl=${enc(bookUrl)}").body<ReadingProgress>().chapterPos,
            )

            // 4. 负数 chapterPos 必须返回 400
            val negative = client.put("/api/reading-progress") {
                header("X-CSRF-Token", csrf)
                contentType(ContentType.Application.Json)
                setBody(ReadingProgress(sourceId, bookUrl, "$bookUrl/ch6", 6, 0.2, chapterPos = -5))
            }
            assertEquals(HttpStatusCode.BadRequest, negative.status)
        } finally {
            runCatching { dataDir.toFile().deleteRecursively() }
        }
    }

    @Test
    fun `stale offline progress with older clientUpdatedAt does not overwrite newer progress while live backward jump succeeds`() {
        val dbPath = Files.createTempFile("legado-progress-guard", ".sqlite").toString()
        val database = Database(dbPath)
        try {
            database.initialize("password-for-test")

            // 设备 B 在线读到了第 30 章
            val latest = database.saveProgress(
                ReadingProgress(sourceId, bookUrl, "$bookUrl/ch30", 30, 0.65, chapterPos = 2400)
            )
            assertTrue(latest.updatedAt > 0)

            // 设备 A 离线时（更早的时刻 latest.updatedAt - 60_000）停在第 8 章，重连后补交队列
            val staleAttempt = database.saveProgress(
                ReadingProgress(
                    sourceId = sourceId,
                    bookUrl = bookUrl,
                    chapterUrl = "$bookUrl/ch8",
                    chapterIndex = 8,
                    scrollPosition = 0.2,
                    chapterPos = 500,
                    clientUpdatedAt = latest.updatedAt - 60_000,
                )
            )
            assertEquals("过期离线回放不得倒退覆盖第 30 章", 30, staleAttempt.chapterIndex)
            assertEquals(2400, staleAttempt.chapterPos)
            assertEquals(30, database.getProgress(sourceId, bookUrl)?.chapterIndex)

            // 用户在线主动回翻跳到第 12 章（clientUpdatedAt 为 null）⇒ 必须立即生效
            val liveJumpBack = database.saveProgress(
                ReadingProgress(sourceId, bookUrl, "$bookUrl/ch12", 12, 0.0, chapterPos = 0)
            )
            assertEquals("在线主动回翻必须正常写入", 12, liveJumpBack.chapterIndex)
            assertEquals(0, database.getProgress(sourceId, bookUrl)?.chapterPos)
        } finally {
            database.close()
            runCatching { Files.deleteIfExists(Path.of(dbPath)) }
            runCatching { Files.deleteIfExists(Path.of("$dbPath-wal")) }
            runCatching { Files.deleteIfExists(Path.of("$dbPath-shm")) }
        }
    }

    @Test
    fun `chapter_pos migration is idempotent and translates cleanly to postgres`() {
        val alter = "alter table reading_progress add column chapter_pos integer"
        val pgSql = SqlTranslator.translate(DatabaseEngine.POSTGRES, alter)
        assertNotNull(pgSql)
        assertTrue(pgSql!!.contains("chapter_pos"))

        val dbPath = Files.createTempFile("legado-chapter-pos-migrate", ".sqlite").toString()
        val database = Database(dbPath)
        try {
            database.initialize("pw")
            database.initialize("pw")
            database.saveProgress(ReadingProgress(sourceId, bookUrl, "$bookUrl/ch1", 1, 0.5, chapterPos = 999))
            assertEquals(999, database.getProgress(sourceId, bookUrl)?.chapterPos)
        } finally {
            database.close()
            runCatching { Files.deleteIfExists(Path.of(dbPath)) }
            runCatching { Files.deleteIfExists(Path.of("$dbPath-wal")) }
            runCatching { Files.deleteIfExists(Path.of("$dbPath-shm")) }
        }
    }

    private fun enc(value: String) = java.net.URLEncoder.encode(value, Charsets.UTF_8)

    private suspend fun login(client: io.ktor.client.HttpClient, pass: String): String {
        val res = client.post("/api/auth/login") {
            contentType(ContentType.Application.Json)
            setBody(LoginRequest(password = pass))
        }
        assertEquals(HttpStatusCode.OK, res.status)
        return res.body<LoginResponse>().csrfToken
    }
}

package io.legado.server

import com.sun.net.httpserver.HttpServer
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.install
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.routing.get
import io.ktor.server.routing.routing
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

class VideoAndShelfUpdateTest {

    private fun bookUrlWithTab(tab: String): String {
        val payload = Base64.getEncoder().encodeToString("""{"book_id":"1","tab":"$tab"}""".toByteArray(Charsets.UTF_8))
        return "data:;base64,$payload"
    }

    @Test
    fun `BookKind recognizes video from source type, tab, and explicit value`() {
        val videoSource = """{"bookSourceUrl":"https://video.example.com","bookSourceType":4}"""
        assertEquals(BookKind.VIDEO, BookKind.fromSourcePayload(videoSource))
        assertEquals(BookKind.VIDEO, BookKind.fromTab("视频"))
        assertEquals(BookKind.VIDEO, BookKind.from("video"))
        assertEquals("video", BookKind.resolveOrNull(null, "https://video.example.com/v/1", videoSource))
        assertEquals("video", BookKind.resolveOrNull(null, bookUrlWithTab("视频"), null))
        assertEquals("video", BookKind.resolveOrNull("video", null, null))
    }

    @Test
    fun `VideoStreamService blocks SSRF targets on proxy and danmaku by default`() = testApplication {
        val dir = Files.createTempDirectory("legado-video-ssrf")
        val db = Database(dir.resolve("legado.sqlite").toString())
        db.initialize("test-password-1234")
        val sourceId = "https://video.example.com"
        db.importSources(listOf("""{"bookSourceUrl":"$sourceId","bookSourceName":"测试视频","bookSourceType":4,"enabled":true}"""))
        val runner = RuleRunner(db)
        val service = VideoStreamService(db, runner)

        try {
            application {
                install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true }) }
                routing {
                    get("/proxy") {
                        service.proxy(call, sourceId, call.request.queryParameters["url"].orEmpty(), null, null)
                    }
                    get("/danmaku") {
                        service.danmaku(call, sourceId, call.request.queryParameters["url"].orEmpty())
                    }
                }
            }

            val loopbackUrl = URLEncoder.encode("http://127.0.0.1:8080/secret", StandardCharsets.UTF_8)
            val metadataUrl = URLEncoder.encode("http://169.254.169.254/latest/meta-data/", StandardCharsets.UTF_8)

            assertEquals(HttpStatusCode.BadRequest, client.get("/proxy?url=$loopbackUrl").status)
            assertEquals(HttpStatusCode.BadRequest, client.get("/proxy?url=$metadataUrl").status)
            assertEquals(HttpStatusCode.BadRequest, client.get("/danmaku?url=$loopbackUrl").status)
            assertEquals(HttpStatusCode.BadRequest, client.get("/danmaku?url=file:///etc/passwd").status)
        } finally {
            db.close()
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `VideoStreamService fetches upstream exactly once on 200 and rewrites m3u8 with headers`() = testApplication {
        val dir = Files.createTempDirectory("legado-video-once")
        val db = Database(dir.resolve("legado.sqlite").toString())
        db.initialize("test-password-1234")
        val sourceId = "https://video.example.com"
        db.importSources(listOf("""{"bookSourceUrl":"$sourceId","bookSourceName":"测试视频","bookSourceType":4,"enabled":true}"""))
        val runner = RuleRunner(db)

        val segmentHits = AtomicInteger(0)
        val playlistHits = AtomicInteger(0)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val port = server.address.port
        server.createContext("/seg.ts") { exchange ->
            segmentHits.incrementAndGet()
            val payload = "TS-SEGMENT-PAYLOAD".toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "video/mp2t")
            exchange.sendResponseHeaders(200, payload.size.toLong())
            exchange.responseBody.use { it.write(payload) }
        }
        server.createContext("/index.m3u8") { exchange ->
            playlistHits.incrementAndGet()
            val m3u8 = """
                #EXTM3U
                #EXT-X-KEY:METHOD=AES-128,URI="enc.key"
                seg.ts
            """.trimIndent().toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/vnd.apple.mpegurl")
            exchange.sendResponseHeaders(200, m3u8.size.toLong())
            exchange.responseBody.use { it.write(m3u8) }
        }
        server.start()

        val service = VideoStreamService(db, runner, validateTarget = { _, _ -> })
        try {
            application {
                install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true }) }
                routing {
                    get("/proxy") {
                        service.proxy(
                            call,
                            sourceId,
                            call.request.queryParameters["url"].orEmpty(),
                            call.request.queryParameters["hdr"],
                            null,
                        )
                    }
                }
            }

            // 1. 正常 200 分片必须只请求上游 1 次（回归：旧 repeat + return@repeat 会发 5 次）
            val segUrl = URLEncoder.encode("http://127.0.0.1:$port/seg.ts", StandardCharsets.UTF_8)
            val segResp = client.get("/proxy?url=$segUrl")
            assertEquals(HttpStatusCode.OK, segResp.status)
            assertEquals("TS-SEGMENT-PAYLOAD", segResp.bodyAsText())
            assertEquals("no", segResp.headers["X-Accel-Buffering"])
            assertEquals(1, segmentHits.get())

            // 2. m3u8 重写必须保留 hdr 参数且只请求上游 1 次
            val m3u8Url = URLEncoder.encode("http://127.0.0.1:$port/index.m3u8", StandardCharsets.UTF_8)
            val hdr = URLEncoder.encode("""{"X-Token":"abc"}""", StandardCharsets.UTF_8)
            val playlistResp = client.get("/proxy?url=$m3u8Url&hdr=$hdr")
            assertEquals(HttpStatusCode.OK, playlistResp.status)
            assertEquals(1, playlistHits.get())
            val body = playlistResp.bodyAsText()
            assertTrue("应改写 EXT-X-KEY URI 并保留 hdr", body.contains("enc.key") && body.contains("&hdr="))
            assertTrue("应改写分片 URI 并保留 hdr", body.contains("seg.ts") && body.contains("/api/video/stream?"))
        } finally {
            server.stop(0)
            db.close()
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `Database recordChapterCheck establishes baseline, accumulates deltas, and preserves baseline on clear`() {
        val dir = Files.createTempDirectory("legado-shelf-check")
        val db = Database(dir.resolve("legado.sqlite").toString())
        try {
            db.initialize("test-password-1234")
            val sourceId = "https://novel.example.com"
            val bookUrl = "$sourceId/book/1"
            db.saveBookshelf(
                BookshelfWriteRequest(
                    sourceId = sourceId,
                    bookUrl = bookUrl,
                    name = "测试小说",
                    author = "作者甲",
                    tocUrl = "$bookUrl/toc",
                ),
                null,
            )

            // 首次检查（旧基线 0）只建立基线，不报更新
            assertEquals(0, db.recordChapterCheck(sourceId, bookUrl, 100))
            val afterFirst = db.getShelfBookByUrl(bookUrl)!!
            assertEquals(0, afterFirst.newChapters)
            assertEquals(100, afterFirst.lastChapterTotal)

            // 发现 3 章更新
            assertEquals(3, db.recordChapterCheck(sourceId, bookUrl, 103, "alt-src", "https://alt/book/1"))
            val afterUpdate = db.getShelfBookByUrl(bookUrl)!!
            assertEquals(3, afterUpdate.newChapters)
            assertEquals(103, afterUpdate.lastChapterTotal)
            assertEquals("alt-src", afterUpdate.updateSourceId)

            // 目录偶发变短不回退基线，恢复后不重复计章
            assertEquals(3, db.recordChapterCheck(sourceId, bookUrl, 98))
            assertEquals(103, db.getShelfBookByUrl(bookUrl)!!.lastChapterTotal)
            assertEquals(3, db.recordChapterCheck(sourceId, bookUrl, 103))

            // 打开阅读清除角标，但保留基线 103
            assertTrue(db.clearNewChapters(sourceId, bookUrl))
            val afterClear = db.getShelfBookByUrl(bookUrl)!!
            assertEquals(0, afterClear.newChapters)
            assertEquals(103, afterClear.lastChapterTotal)
            assertNull(afterClear.updateSourceId)
        } finally {
            db.close()
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `ShelfUpdateChecker exact book match prevents substring false positives`() {
        val dir = Files.createTempDirectory("legado-shelf-match")
        val db = Database(dir.resolve("legado.sqlite").toString())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            db.initialize("test-password-1234")
            val checker = ShelfUpdateChecker(db, RuleRunner(db), scope)
            assertTrue(checker.isExactBookMatch("凡人修仙传", "忘语", "《凡人修仙传》", "忘语"))
            assertFalse("不应把子串书名误判为同一本书", checker.isExactBookMatch("凡人", "忘语", "凡人修仙传", "忘语"))
            assertFalse("书架书有作者时，候选缺少作者不应命中", checker.isExactBookMatch("凡人修仙传", "忘语", "凡人修仙传", null))
            assertFalse("不同作者不应命中", checker.isExactBookMatch("凡人修仙传", "忘语", "凡人修仙传", "其他人"))
        } finally {
            scope.cancel()
            db.close()
            dir.toFile().deleteRecursively()
        }
    }
}

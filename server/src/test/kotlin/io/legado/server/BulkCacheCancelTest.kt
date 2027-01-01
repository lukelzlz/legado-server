package io.legado.server

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * 回归（2026-12-22 用户实测）：点「缓存所有小说」的取消后后台仍在缓存。
 *
 * 根因不是取消接口没到，而是取消只取消了批量任务当前那本书：服务启动时
 * `BookCacheService.start()` 的续做队列还在按批把后面的书一本本入队。
 */
class BulkCacheCancelTest {

    @Test
    fun `cancelling bulk novel cache also stops the startup resume queue`() = runBlocking {
        val path = Files.createTempFile("legado-bulk-cache-cancel", ".sqlite").toString()
        val database = Database(path)
        val latch = CountDownLatch(1)
        val tocRequests = AtomicInteger(0)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val bookCache = BookCacheService(database, RuleRunner { url ->
            when {
                url.endsWith("/toc") -> {
                    tocRequests.incrementAndGet()
                    """{"data":[{"title":"第1章","url":"${url.removeSuffix("/toc")}/c1"}]}"""
                }
                url.endsWith("/c1") -> {
                    // 正文抓取卡住，保证后续断言时这些任务还活着（也模拟真实的慢网络）。
                    latch.await(5, TimeUnit.SECONDS)
                    """{"content":"正文"}"""
                }
                else -> error("Unexpected URL: $url")
            }
        }) {}
        try {
            database.initialize("test-pass")
            val sourceJson = """{"bookSourceUrl":"https://s.test","ruleToc":{"chapterList":"$.data","chapterName":"$.title","chapterUrl":"$.url"},"ruleContent":{"content":"$.content"}}"""
            database.saveSource(SourceCodec.parse(sourceJson), null)
            repeat(BOOK_COUNT) { index ->
                val bookUrl = "https://book.test/$index"
                database.saveBookshelf(
                    BookshelfWriteRequest("https://s.test", bookUrl, "批量取消测试$index", tocUrl = "$bookUrl/toc"),
                    null,
                )
                database.beginBookCache("https://s.test", bookUrl, 1)
            }

            // 启动续做会按 3 本一批入队；随后用户点「缓存所有小说」并取消。
            bookCache.start()
            val bulk = BulkShelfCacheService(database, RuleRunner { error("不应触网") }, bookCache, null, null, scope) {}
            try {
                bulk.start("novel")
                assertEquals("cancelled", bulk.cancel("novel").status)

                // 取消后不只当前书要停，续做循环的后续批次也不能再把书捞起来。
                delay(1_500)
                assertTrue(
                    "取消后不应再按批入队远处的书（最多续做首批 3 本 + 批量任务当前 1 本），实际 TOC 请求=$tocRequests",
                    tocRequests.get() <= 4,
                )
                val shelf = database.listBookshelf().associateBy { it.bookUrl }
                assertTrue(shelf.size == BOOK_COUNT)
                shelf.forEach { (bookUrl, item) ->
                    assertEquals("$bookUrl 应为已取消状态", "failed", item.cacheState)
                    assertEquals("已取消缓存", item.cacheError)
                }
            } finally {
                bulk.stop()
            }
        } finally {
            latch.countDown()
            bookCache.stop()
            scope.cancel()
            database.close()
            Files.deleteIfExists(Path.of(path))
        }
    }

    @Test
    fun `cancelling blocked bulk toc cache hides it from status immediately and interrupts work`() = runBlocking {
        val path = Files.createTempFile("legado-bulk-toc-cancel", ".sqlite").toString()
        val database = Database(path)
        val entered = CountDownLatch(1)
        val interrupted = CountDownLatch(1)
        val release = CountDownLatch(1)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val bookCache = BookCacheService(database, RuleRunner { error("不应触发正文缓存") }) {}
        val blockingRunner = RuleRunner { url ->
            entered.countDown()
            try {
                release.await(15, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
                interrupted.countDown()
                throw InterruptedException("cancelled")
            }
            """{"data":[{"title":"第1章","url":"$url/c1"}]}"""
        }
        try {
            database.initialize("test-pass")
            val sourceJson = """{"bookSourceUrl":"https://s.test","ruleToc":{"chapterList":"$.data","chapterName":"$.title","chapterUrl":"$.url"}}"""
            database.saveSource(SourceCodec.parse(sourceJson), null)
            database.saveBookshelf(
                BookshelfWriteRequest("https://s.test", "https://book.test/0", "卡死取消测试", tocUrl = "https://book.test/0/toc"),
                null,
            )

            val bulk = BulkShelfCacheService(database, blockingRunner, bookCache, null, null, scope) {}
            try {
                assertEquals("started", bulk.start("tocs").status)
                assertTrue("应进入阻塞目录抓取", entered.await(5, TimeUnit.SECONDS))
                assertTrue("运行中状态应包含 tocs", bulk.status().running.any { it.action == "tocs" })

                assertEquals("cancelled", bulk.cancel("tocs").status)
                assertTrue("取消后状态列表必须立即剔除 tocs，避免前端轮询复活", bulk.status().running.none { it.action == "tocs" })
                assertEquals("idle", bulk.cancel("tocs").status)
                assertTrue("阻塞目录抓取应被 runInterruptible 中断", interrupted.await(5, TimeUnit.SECONDS))
            } finally {
                bulk.stop()
            }
        } finally {
            release.countDown()
            bookCache.stop()
            scope.cancel()
            database.close()
            Files.deleteIfExists(Path.of(path))
        }
    }

    private companion object {
        const val BOOK_COUNT = 10
    }
}

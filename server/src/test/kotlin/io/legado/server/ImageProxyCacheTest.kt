package io.legado.server

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.FileTime
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream

class ImageProxyCacheTest {
    private fun pngBytes(): ByteArray = byteArrayOf(
        0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    )

    @Test
    fun `fetches once and serves the cached bytes afterwards`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            var calls = 0
            val cache = ImageProxyCache(directory, injectedFetcher = {
                calls++
                "image/png" to pngBytes()
            })
            val first = cache.load("https://img.example.com/cover.png")
            val second = cache.load("https://img.example.com/cover.png")

            assertEquals(1, calls)
            assertEquals("image/png", first.contentType)
            assertEquals(false, first.fromCache)
            assertTrue(second.fromCache)
            assertArrayEquals(first.bytes, second.bytes)
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `takes the first valid line from a newline concatenated cover url`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            var requested = ""
            val cache = ImageProxyCache(directory, injectedFetcher = { url ->
                requested = url
                "image/png" to pngBytes()
            })
            cache.load("  https://img.example.com/one.png  \nhttps://img.example.com/two.png")

            assertEquals("https://img.example.com/one.png", requested)
            assertNull(normalizeProxyImageUrl("javascript:alert(1)"))
            assertNull(normalizeProxyImageUrl(""))
            assertEquals(
                "http://img.example.com/one.png",
                normalizeProxyImageUrl("http://img.example.com/one.png\r\nhttp://img.example.com/one.png"),
            )
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `serves stale cache when the upstream refresh fails`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            var calls = 0
            val cache = ImageProxyCache(directory, ttlMs = -1, injectedFetcher = {
                calls++
                if (calls == 1) "image/png" to pngBytes() else error("upstream offline")
            })
            val first = cache.load("https://img.example.com/cover.png")
            val second = cache.load("https://img.example.com/cover.png")

            assertEquals(2, calls)
            assertTrue(second.fromCache)
            assertArrayEquals(first.bytes, second.bytes)
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `rejects html error pages instead of caching them`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            val cache = ImageProxyCache(directory, injectedFetcher = {
                "text/html" to "<html>404</html>".toByteArray()
            })
            assertThrows(IllegalArgumentException::class.java) {
                cache.load("https://img.example.com/missing.jpg")
            }
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `accepts ico favicons (RSS source icons)`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            val ico = byteArrayOf(0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10, 0x00, 0x00, 0x01, 0x00, 0x20, 0x00)
            val cache = ImageProxyCache(directory, injectedFetcher = { "image/x-icon" to ico })
            val image = cache.load("https://img.example.com/favicon.ico")
            assertEquals("image/x-icon", image.contentType)
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `gc evicts the oldest entries when the file count quota is exceeded`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            val cache = ImageProxyCache(
                directory,
                injectedFetcher = { "image/png" to pngBytes() },
                maxCacheFiles = 2,
                gcIntervalMs = 0,
            )
            for (index in 1..3) cache.load("https://img.example.com/$index.png")
            val now = System.currentTimeMillis()
            val files = listFiles(directory)
            assertEquals(3, files.size)
            // 明确指定 mtime，避免文件系统时间戳精度影响「最旧优先」的顺序。
            val oldest = directory.resolve(cachePathFor("https://img.example.com/1.png"))
            val middle = directory.resolve(cachePathFor("https://img.example.com/2.png"))
            val newest = directory.resolve(cachePathFor("https://img.example.com/3.png"))
            Files.setLastModifiedTime(oldest, FileTime.fromMillis(now - 3_000))
            Files.setLastModifiedTime(middle, FileTime.fromMillis(now - 2_000))
            Files.setLastModifiedTime(newest, FileTime.fromMillis(now - 1_000))

            assertEquals(1, cache.runGc(now))
            assertFalse(Files.exists(oldest))
            assertTrue(Files.exists(middle))
            assertTrue(Files.exists(newest))
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `gc evicts entries when the byte quota is exceeded`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            val imageSize = pngBytes().size.toLong()
            val cache = ImageProxyCache(
                directory,
                injectedFetcher = { "image/png" to pngBytes() },
                maxCacheBytes = imageSize + 1,
                gcIntervalMs = 0,
            )
            val now = System.currentTimeMillis()
            for (index in 1..3) {
                cache.load("https://img.example.com/$index.png")
                val target = directory.resolve(cachePathFor("https://img.example.com/$index.png"))
                Files.setLastModifiedTime(target, FileTime.fromMillis(now - (4L - index) * 1_000))
            }

            cache.runGc(now)
            val remaining = listFiles(directory)
            assertEquals(1, remaining.size)
            assertTrue(Files.exists(directory.resolve(cachePathFor("https://img.example.com/3.png"))))
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `gc drops expired entries and orphaned part files but keeps live partials`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            val cache = ImageProxyCache(directory, injectedFetcher = { "image/png" to pngBytes() }, gcIntervalMs = 0)
            cache.load("https://img.example.com/old.png")
            val now = System.currentTimeMillis()
            val expired = directory.resolve(cachePathFor("https://img.example.com/old.png"))
            Files.setLastModifiedTime(expired, FileTime.fromMillis(now - 8L * 24 * 3600 * 1000))

            val shard = directory.resolve("ab")
            Files.createDirectories(shard)
            val orphan = shard.resolve(".image-dead.part")
            Files.write(orphan, byteArrayOf(1, 2, 3))
            Files.setLastModifiedTime(orphan, FileTime.fromMillis(now - 2L * 3600 * 1000))
            val live = shard.resolve(".image-live.part")
            Files.write(live, byteArrayOf(1))

            assertEquals(2, cache.runGc(now))
            assertFalse(Files.exists(expired))
            assertFalse(Files.exists(orphan))
            assertTrue(Files.exists(live))
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `fails fast with a busy exception when the concurrency gate times out`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        try {
            val cache = ImageProxyCache(
                directory,
                injectedFetcher = {
                    entered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                    "image/png" to pngBytes()
                },
                maxConcurrentFetches = 1,
                gateTimeoutMs = 100,
            )
            val worker = Thread { cache.load("https://img.example.com/slow.png") }
            worker.start()
            assertTrue(entered.await(5, TimeUnit.SECONDS))

            assertThrows(ImageProxyBusyException::class.java) {
                cache.load("https://img.example.com/second.png")
            }
            release.countDown()
            worker.join(5_000)
        } finally {
            release.countDown()
            deleteRecursively(directory)
        }
    }

    @Test
    fun `caps upstream requests per load`() {
        val budget = UpstreamBudget(2)
        budget.consume()
        budget.consume()
        assertThrows(IllegalStateException::class.java) { budget.consume() }
    }

    @Test
    fun `refuses over budget upstream requests before doing another dns check`() {
        val budget = UpstreamBudget(1)
        var dnsChecks = 0
        budget.consumeThen { dnsChecks++ }
        assertEquals(1, dnsChecks)

        // 修复前先解析再扣格：预算已经用尽时还会多打一次 forceRefresh 的 DNS 查询。
        assertThrows(IllegalStateException::class.java) {
            budget.consumeThen { dnsChecks++ }
        }
        assertEquals("预算耗尽后不得再做 DNS 复核", 1, dnsChecks)
    }

    @Test
    fun `keeps gc due after a failed run and only cools down after success`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            val interval = 10 * 60 * 1000L
            val cache = ImageProxyCache(
                directory,
                injectedFetcher = { "image/png" to pngBytes() },
                gcIntervalMs = interval,
            )
            var runs = 0
            val now = 1_000_000L

            // 第一次清扫失败：时间戳不得推进，否则缓存要再等 10 分钟才重试。
            cache.runGcIfDue(now) {
                runs++
                error("cache directory unavailable")
            }
            assertEquals(1, runs)
            cache.runGcIfDue(now + 1) { runs++ }
            assertEquals(2, runs)

            // 成功之后才进入拍频：紧接着的调用必须被拦下。
            cache.runGcIfDue(now + 2) { runs++ }
            assertEquals(2, runs)
            cache.runGcIfDue(now + 1 + interval) { runs++ }
            assertEquals(3, runs)
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `does not start a second gc while one is already running`() {
        val directory = Files.createTempDirectory("legado-image-proxy")
        try {
            val cache = ImageProxyCache(
                directory,
                injectedFetcher = { "image/png" to pngBytes() },
                gcIntervalMs = 10 * 60 * 1000L,
            )
            var runs = 0
            val now = 1_000_000L
            cache.runGcIfDue(now) {
                runs++
                // 重入：上一次清扫还在跑（时间戳也没推进），必须直接返回。
                cache.runGcIfDue(now + 60 * 60 * 1000L) { runs++ }
            }
            assertEquals(1, runs)
        } finally {
            deleteRecursively(directory)
        }
    }

    @Test
    fun `falls back to a plain move when the filesystem rejects ATOMIC_MOVE`() {
        var plainUsed = false
        val moved = moveWithAtomicFallback(
            atomicMove = { throw AtomicMoveNotSupportedException("tmp", "target", "atomic move unsupported") },
            plainMove = { plainUsed = true; "plain" },
        )
        assertEquals("plain", moved)
        assertTrue(plainUsed)

        var fallbackUsed = false
        assertEquals("atomic", moveWithAtomicFallback({ "atomic" }, { fallbackUsed = true; "plain" }))
        assertFalse(fallbackUsed)
    }

    @Test
    fun `decompression stops at the byte limit instead of expanding a gzip bomb`() {
        val payload = ByteArray(200_000) { 0x41 }
        val compressed = ByteArrayOutputStream().also { out ->
            GZIPOutputStream(out).use { it.write(payload) }
        }.toByteArray()

        assertEquals(payload.size, ImageBytes.decompressIfNeeded(compressed, 1_000_000).size)
        // 上限小于解压结果时放弃解压，原样返回 gzip 字节（后续魔数校验会拒掉）。
        assertArrayEquals(compressed, ImageBytes.decompressIfNeeded(compressed, 1024))
    }

    /** 与 [ImageProxyCache] 的缓存路径规则一致：`<目录>/<sha256 前两位>/<剩余>`。 */
    private fun cachePathFor(url: String): String {
        val key = ImageBytes.sha256(url)
        return key.substring(0, 2) + "/" + key.substring(2)
    }

    private fun listFiles(directory: Path): List<Path> = Files.walk(directory).use { stream ->
        stream.filter { Files.isRegularFile(it) }.toList()
    }

    private fun deleteRecursively(directory: java.nio.file.Path) {
        runCatching {
            Files.walk(directory).use { stream ->
                stream.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
            }
        }
    }
}

package io.legado.server

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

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

    private fun deleteRecursively(directory: java.nio.file.Path) {
        runCatching {
            Files.walk(directory).use { stream ->
                stream.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
            }
        }
    }
}

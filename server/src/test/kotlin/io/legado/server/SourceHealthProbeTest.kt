package io.legado.server

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue

class SourceHealthProbeTest {
    @Test
    fun `classifies actual status and validates each redirect hop`() = runBlocking {
        withFixture { server, origin ->
            server.createContext("/start") { exchange ->
                exchange.responseHeaders.add("Location", "/ok")
                exchange.sendResponseHeaders(302, -1)
                exchange.close()
            }
            server.createContext("/ok") { exchange ->
                if (exchange.requestMethod == "GET") {
                    val bytes = "<h1>Search results</h1>".toByteArray()
                    exchange.sendResponseHeaders(200, bytes.size.toLong())
                    exchange.responseBody.use { it.write(bytes) }
                } else {
                    exchange.sendResponseHeaders(405, -1)
                    exchange.close()
                }
            }
            server.createContext("/blocked") { exchange -> exchange.sendResponseHeaders(429, -1); exchange.close() }
            server.createContext("/missing") { exchange -> exchange.sendResponseHeaders(404, -1); exchange.close() }
            val paths = mutableListOf<String>()
            val probe = SourceHealthProbe { paths += it.path }

            val ok = probe.check("fixture", source("fixture", "$origin/start"), 3000)
            assertEquals("valid", ok.statusCategory)
            assertEquals(200, ok.statusCode)
            assertEquals(listOf("/start", "/ok"), paths)
            assertEquals("blocked", probe.check("fixture", source("fixture", "$origin/blocked"), 3000).statusCategory)
            assertEquals("failed", probe.check("fixture", source("fixture", "$origin/missing"), 3000).statusCategory)
        }
    }

    @Test
    fun `times out both stalled body samples and missing headers`() = runBlocking {
        val release = CountDownLatch(1)
        try {
            withFixture { server, origin ->
                server.createContext("/body") { exchange ->
                    exchange.sendResponseHeaders(200, 0)
                    exchange.responseBody.write(65)
                    exchange.responseBody.flush()
                    release.await(5, TimeUnit.SECONDS)
                    exchange.close()
                }
                server.createContext("/headers") { exchange ->
                    release.await(5, TimeUnit.SECONDS)
                    exchange.close()
                }
                val probe = SourceHealthProbe {}
                for (path in listOf("body", "headers")) {
                    val result = probe.check("fixture", source("fixture", "$origin/$path"), 400)
                    assertEquals(path, "failed", result.statusCategory)
                    assertFalse(result.ok)
                    assertTrue(result.error.orEmpty().contains("400ms"))
                }
            }
        } finally {
            release.countDown()
        }
    }

    @Test
    fun `blocks HTTP 200 only when response has strong access gate evidence`() = runBlocking {
        withFixture { server, origin ->
            server.page("/challenge", """<title>Just a moment...</title><form id="challenge-form"></form>""")
            server.page("/captcha", """<h1>Verify you are human</h1><div class="h-captcha" data-sitekey="fixture"></div>""")
            server.page("/auth", """<title>用户登录</title><form><input type="password"></form>""")
            server.page("/api", """{"code":"captcha_required","message":"Please verify"}""", "application/json")
            server.page("/denied", "<title>Access Denied</title><h1>Access Denied</h1>")
            server.page("/book", """<title>Books</title><h1>Captcha and Login: A Novel</h1><div class="g-recaptcha" data-sitekey="fixture"></div>""")
            server.page("/ambiguous", "<title>Just a moment...</title><p>Loading</p>")
            server.page("/json-book", """{"title":"Login required","description":"captcha_required"}""", "application/json")
            val probe = SourceHealthProbe {}

            for (path in listOf("challenge", "captcha", "auth", "api", "denied")) {
                val result = probe.check("fixture", source("fixture", "$origin/$path"), 3000)
                assertEquals(path, 200, result.statusCode)
                assertEquals(path, "blocked", result.statusCategory)
                assertFalse(result.ok)
            }
            for (path in listOf("book", "json-book")) {
                val result = probe.check("fixture", source("fixture", "$origin/$path"), 3000)
                assertEquals(path, "valid", result.statusCategory)
                assertTrue(result.ok)
            }
            val ambiguous = probe.check("fixture", source("fixture", "$origin/ambiguous"), 3000)
            assertEquals("unverified", ambiguous.statusCategory)
            assertFalse(ambiguous.ok)
        }
    }

    @Test
    fun `limits the body prefix and does not follow page instructions or send cookies`() = runBlocking {
        val release = CountDownLatch(1)
        try {
            withFixture { server, origin ->
                val secondaryRequests = AtomicInteger()
                server.createContext("/start") { exchange ->
                    exchange.responseHeaders.add("Location", "/body")
                    exchange.responseHeaders.add("Set-Cookie", "fixture=secret; Path=/")
                    exchange.sendResponseHeaders(302, -1)
                    exchange.close()
                }
                server.createContext("/body") { exchange ->
                    val credential = exchange.requestHeaders.getFirst("Cookie") ?: exchange.requestHeaders.getFirst("Authorization")
                    exchange.responseHeaders.add("Content-Type", "text/html")
                    exchange.sendResponseHeaders(if (credential == null) 200 else 400, 0)
                    val prefix = "<title>Search results</title><script src='/secondary'></script>" + " ".repeat(32 * 1024)
                    val beyondLimit = "<h1>Verify you are human</h1><form id='challenge-form' action='/secondary'></form>"
                    exchange.responseBody.write((prefix + beyondLimit).toByteArray())
                    exchange.responseBody.flush()
                    release.await(5, TimeUnit.SECONDS)
                    exchange.close()
                }
                server.createContext("/secondary") { exchange ->
                    secondaryRequests.incrementAndGet()
                    exchange.sendResponseHeaders(204, -1)
                    exchange.close()
                }
                val result = SourceHealthProbe {}.check("fixture", source("fixture", "$origin/start"), 2000)
                assertEquals(200, result.statusCode)
                assertEquals("valid", result.statusCategory)
                assertEquals(0, secondaryRequests.get())
            }
        } finally {
            release.countDown()
        }
    }

    @Test
    fun `recognizes a challenge header without waiting for its body`() = runBlocking {
        val release = CountDownLatch(1)
        try {
            withFixture { server, origin ->
                server.createContext("/headers") { exchange ->
                    exchange.responseHeaders.add("cf-mitigated", "challenge")
                    exchange.sendResponseHeaders(200, 0)
                    release.await(5, TimeUnit.SECONDS)
                    exchange.close()
                }
                val result = SourceHealthProbe {}.check("fixture", source("fixture", "$origin/headers"), 2000)
                assertEquals(200, result.statusCode)
                assertEquals("blocked", result.statusCategory)
            }
        } finally {
            release.countDown()
        }
    }

    @Test
    fun `dynamic sources do not fabricate HTTP success and static search entry is preserved`() = runBlocking {
        withFixture { server, origin ->
            server.createContext("/search") { exchange ->
                val raw = exchange.requestURI.rawQuery
                if (raw in setOf("q=foo@bar,a", "q=Legado", "q=Legado&page=1")) {
                    val bytes = "<h1>Search results</h1>".toByteArray()
                    exchange.sendResponseHeaders(200, bytes.size.toLong())
                    exchange.responseBody.use { it.write(bytes) }
                } else {
                    exchange.sendResponseHeaders(400, -1)
                    exchange.close()
                }
            }
            server.createContext("/") { exchange -> exchange.sendResponseHeaders(200, -1); exchange.close() }
            server.page("/book/Legado", "<h1>Search results</h1>")
            val targets = mutableListOf<String>()
            val probe = SourceHealthProbe { targets += it.toString() }
            val dynamic = probe.check("fixture", source("aggregation", "@js:return 'dynamic'"), 1000)
            assertEquals("unverified", dynamic.statusCategory)
            assertEquals(0, dynamic.statusCode)
            assertFalse(dynamic.ok)
            val literal = probe.check("fixture", source("https://example.invalid/not-an-endpoint", "$origin/search?q=foo@bar,a"), 3000)
            assertEquals(200, literal.statusCode)
            for (rule in listOf("$origin/search?q={{key}}", "/search?q={{ key }}&page={{page}}", "book/{{key}}")) {
                val template = probe.check("fixture", source(origin, rule), 3000)
                assertEquals(rule, 200, template.statusCode)
                assertEquals(rule, "valid", template.statusCategory)
            }
            assertEquals(listOf("$origin/search?q=foo@bar,a", "$origin/search?q=Legado", "$origin/search?q=Legado&page=1", "$origin/book/Legado"), targets)
            for (rule in listOf("http://{{key}}.invalid/search", "//{{ key }}.invalid/search", "/search?q={{key.toUpperCase()}}")) {
                val unsafeTemplate = probe.check("fixture", source("aggregation", rule), 3000)
                assertEquals(rule, 0, unsafeTemplate.statusCode)
                assertEquals(rule, "unverified", unsafeTemplate.statusCategory)
            }
            assertEquals(4, targets.size)
            val withOptions = probe.check("fixture", source("aggregation", "$origin/search, {\"method\":\"POST\"}"), 3000)
            assertEquals(200, withOptions.statusCode)
            assertEquals("unverified", withOptions.statusCategory)
            val sourceOrigin = probe.check("fixture", source("$origin/identifier-is-not-an-endpoint"), 3000)
            assertEquals(200, sourceOrigin.statusCode)
            assertEquals("unverified", sourceOrigin.statusCategory)
        }
    }

    @Test
    fun `does not verify empty or non-text search responses`() = runBlocking {
        withFixture { server, origin ->
            server.createContext("/no-content") { exchange ->
                exchange.sendResponseHeaders(204, -1)
                exchange.close()
            }
            server.page("/blank", " \n\t")
            server.page("/image", "PNG fixture", "image/png")
            val probe = SourceHealthProbe {}
            for ((path, status) in listOf("no-content" to 204, "blank" to 200, "image" to 200)) {
                val result = probe.check("fixture", source("fixture", "$origin/$path"), 3000)
                assertEquals(path, status, result.statusCode)
                assertEquals(path, "unverified", result.statusCategory)
                assertFalse(result.ok)
            }
        }
    }

    private fun HttpServer.page(path: String, body: String, type: String = "text/html") {
        createContext(path) { exchange ->
            val bytes = body.toByteArray()
            exchange.responseHeaders.add("Content-Type", "$type; charset=utf-8")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
    }

    private fun source(url: String, searchUrl: String? = null): String = buildJsonObject {
        put("bookSourceUrl", url)
        put("bookSourceName", "fixture")
        if (searchUrl != null) put("searchUrl", searchUrl)
    }.toString()

    private suspend fun withFixture(block: suspend (HttpServer, String) -> Unit) {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val executor = Executors.newCachedThreadPool()
        server.executor = executor
        server.start()
        try {
            block(server, "http://127.0.0.1:${server.address.port}")
        } finally {
            server.stop(0)
            executor.shutdownNow()
        }
    }
}

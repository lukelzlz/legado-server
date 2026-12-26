package io.legado.server

import com.sun.net.httpserver.HttpServer
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.net.ProxySelector
import java.net.http.HttpClient
import java.nio.charset.Charset
import java.util.zip.GZIPOutputStream

class UpstreamTextDecodingTest {
    private val gbk = Charset.forName("GBK")
    private val gb18030 = Charset.forName("GB18030")
    private val baseUrl = "http://192.0.2.1" // RFC 5737 documentation address; the client only connects to our loopback proxy.
    private val source = """{
        "bookSourceUrl":"$baseUrl",
        "ruleExplore":{
            "bookList":".book", "name":"a@text", "author":".author@text",
            "bookUrl":"a@href", "intro":".intro@text"
        }
    }""".trimIndent()

    @Test
    fun `GBK fixture produces the reported mojibake when decoded as UTF-8`() {
        assertEquals("��¥����", "红楼旧事".toByteArray(gbk).toString(Charsets.UTF_8))
        assertEquals("��ѻ", "黑鸦".toByteArray(gbk).toString(Charsets.UTF_8))
    }

    @Test
    fun `gzipped GBK HTML uses the declared HTTP charset before HTML metadata`() {
        val html = html(meta = """<meta charset="iso-8859-1">""")
        val compressed = ByteArrayOutputStream().apply {
            GZIPOutputStream(this).use { it.write(html.toByteArray(gbk)) }
        }.toByteArray()

        assertBook(fetch(compressed, "text/html; Charset=\"GBK\"", "gzip"))
    }

    @Test
    fun `HTML charset is used with missing or unusable HTTP charset`() {
        val legacyMeta = """<meta content="text/html; charset=gb2312" http-equiv="Content-Type">"""
        val gbkTitle = "红楼旧事·喆"
        assertBook(fetch(html(title = gbkTitle, meta = legacyMeta).toByteArray(gbk), "text/html; charset=not-a-charset"), gbkTitle)

        val modernMeta = """<meta charset="GBK">"""
        val ambiguous = """<html><head>$modernMeta</head><body><div class="book"><a href="/book/101">拢</a></div></body></html>"""
            .toByteArray(gbk)
        // The GBK bytes for 拢 are also valid UTF-8 (the pound sign), so fallback alone would not pass.
        assertEquals("拢", fetch(ambiguous).name)
        assertBook(fetch(html(meta = modernMeta).toByteArray(gbk), "text/html; charset=UTF-8"))
    }

    @Test
    fun `UTF-8 and UTF-16 BOMs outrank conflicting HTTP declarations`() {
        assertBook(fetch(byteArrayOf(0xef.toByte(), 0xbb.toByte(), 0xbf.toByte()) + html().toByteArray(), "text/html; charset=GBK"))
        assertBook(fetch(byteArrayOf(0xff.toByte(), 0xfe.toByte()) + html().toByteArray(Charsets.UTF_16LE), "text/html; charset=GBK"))
    }

    @Test
    fun `undeclared legacy responses fall back to GB18030`() {
        assertBook(fetch(html().toByteArray(gbk), "text/html"))
        val supplementaryTitle = "旧事𠀀"
        assertBook(fetch(html(title = supplementaryTitle).toByteArray(gb18030)), supplementaryTitle)
    }

    @Test
    fun `valid UTF-8 is preserved when no charset is declared`() {
        val title = "新书😀与原有的�字符"
        assertBook(fetch(html(title = title).toByteArray(), "text/html"), title)
    }

    @Test
    fun `UTF-8 JSON does not sniff markup embedded inside strings`() {
        val title = "新书😀"
        val intro = "<meta charset='ISO-8859-1'>故事未完"
        val json = """{"books":[{"name":"$title","intro":"$intro","url":"/book/101"}]}"""
        val jsonSource = """{
            "bookSourceUrl":"$baseUrl",
            "ruleExplore":{"bookList":"$.books[*]","name":"$.name","intro":"$.intro","bookUrl":"$.url"}
        }"""
        val book = fetch(json.toByteArray(), "application/json", sourceJson = jsonSource)
        assertEquals(title, book.name)
        assertEquals(intro, book.intro)
    }

    @Test
    fun `explicit URL charset overrides conflicting response metadata`() {
        val html = html(meta = """<meta charset="iso-8859-1">""")
        assertBook(fetch(html.toByteArray(gbk), "text/html; charset=ISO-8859-1", urlOptions = """,{"charset":"GBK"}"""))
    }

    private fun html(title: String = "红楼旧事", meta: String = ""): String = """
        <!doctype html><html><head>$meta</head><body>
        <div class="book"><a href="/book/101">$title</a>
        <span class="author">黑鸦</span><p class="intro">大千世界，故事未完。</p></div>
        </body></html>
    """.trimIndent()

    private fun assertBook(book: SearchResult, title: String = "红楼旧事") {
        assertEquals(title, book.name)
        assertEquals("黑鸦", book.author)
        assertEquals("大千世界，故事未完。", book.intro)
        assertEquals("$baseUrl/book/101", book.bookUrl)
    }

    private fun fetch(
        bytes: ByteArray,
        contentType: String? = null,
        contentEncoding: String? = null,
        urlOptions: String = "",
        sourceJson: String = source,
    ): SearchResult {
        val proxy = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        proxy.createContext("/explore") { exchange ->
            contentType?.let { exchange.responseHeaders.set("Content-Type", it) }
            contentEncoding?.let { exchange.responseHeaders.set("Content-Encoding", it) }
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        proxy.start()
        try {
            val client = HttpClient.newBuilder()
                .proxy(ProxySelector.of(proxy.address))
                .build()
            return RuleRunner(client = client).exploreBooks(sourceJson, "$baseUrl/explore$urlOptions").single()
        } finally {
            proxy.stop(0)
        }
    }
}

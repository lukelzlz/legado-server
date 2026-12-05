package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URI
import java.nio.file.Files

/**
 * 默认请求头 + 书源 header 的合并规则。
 *
 * 用户要求：「已有的自动替换，没有的按照配置补全」——
 * 书源自己给的头（大小写不敏感）必须覆盖默认值，且最终每个头名只出现一次；
 * 默认头从 `config/config.yaml` 的 `headers:` 读，缺省沿用内置值。
 *
 * 这些用例直接断言 `HttpRequest.headers()`：`header()` 是追加、`setHeader()` 是替换，
 * 只有看到 lib 层真的只剩一行 User-Agent，才能证明 IIS/HTTP.sys 的 400 被修掉。
 */
class HeaderMergeTest {

    // ---- 纯函数：三层合并 ----

    @Test
    fun `书源 User-Agent 覆盖默认值，其余默认头保留`() {
        val merged = HeaderMerger.resolve(
            HeaderMerger.DEFAULT_HEADERS,
            mapOf("User-Agent" to "okhttp/4.9.2"),
            emptyMap(),
        )

        assertEquals("okhttp/4.9.2", merged["User-Agent"])
        assertEquals("gzip, deflate", merged["Accept-Encoding"])
        assertEquals(2, merged.size)
    }

    @Test
    fun `书源只用小写 user-agent 时同样覆盖，且不残留默认写法`() {
        val merged = HeaderMerger.resolve(
            HeaderMerger.DEFAULT_HEADERS,
            mapOf("user-agent" to "okhttp/4.9.2"),
            emptyMap(),
        )

        assertEquals("okhttp/4.9.2", merged["user-agent"])
        assertFalse("不能同时留下 User-Agent", merged.containsKey("User-Agent"))
        assertEquals(2, merged.size)
    }

    @Test
    fun `书源只给 Referer 时 User-Agent 仍是默认值`() {
        val merged = HeaderMerger.resolve(
            HeaderMerger.DEFAULT_HEADERS,
            mapOf("Referer" to "https://example.com/"),
            emptyMap(),
        )

        assertEquals("LegadoServer/0.1", merged["User-Agent"])
        assertEquals("https://example.com/", merged["Referer"])
    }

    @Test
    fun `URL 尾部 headers 优先于书源头，大小写变体只留一个`() {
        val merged = HeaderMerger.resolve(
            HeaderMerger.DEFAULT_HEADERS,
            mapOf("User-Agent" to "from-source", "REFERER" to "https://source.example/"),
            mapOf("user-agent" to "from-url"),
        )

        assertEquals("from-url", merged["user-agent"])
        assertEquals(1, merged.keys.count { it.equals("User-Agent", ignoreCase = true) })
        // 保留 URL 层（高优先级）的写法
        assertFalse(merged.containsKey("User-Agent"))
        assertEquals("https://source.example/", merged["REFERER"])
    }

    // ---- lib 层：最终请求里同名头只有一行 ----

    @Test
    fun `buildRequest 中书源小写 user-agent 覆盖默认值且只有一行`() {
        val request = RuleRunner().buildRequest(
            URI("https://example.com/api"),
            RuleRunner.UrlOptions(headers = mapOf("user-agent" to "okhttp/4.9.2")),
            null,
        )

        assertEquals(1, request.headers().allValues("User-Agent").size)
        assertEquals("okhttp/4.9.2", request.headers().firstValue("User-Agent").orElse(""))
        assertEquals("gzip, deflate", request.headers().firstValue("Accept-Encoding").orElse(""))
    }

    @Test
    fun `buildRequest 中标准写法 user-agent 也覆盖默认值且只有一行`() {
        val request = RuleRunner().buildRequest(
            URI("https://example.com/api"),
            RuleRunner.UrlOptions(headers = mapOf("User-Agent" to "Mozilla/5.0")),
            null,
        )

        assertEquals(1, request.headers().allValues("User-Agent").size)
        assertEquals("Mozilla/5.0", request.headers().firstValue("User-Agent").orElse(""))
    }

    @Test
    fun `书源显式 Accept-Encoding 覆盖默认值`() {
        val request = RuleRunner().buildRequest(
            URI("https://example.com/api"),
            RuleRunner.UrlOptions(headers = mapOf("accept-encoding" to "identity")),
            null,
        )

        assertEquals(1, request.headers().allValues("Accept-Encoding").size)
        assertEquals("identity", request.headers().firstValue("Accept-Encoding").orElse(""))
    }

    @Test
    fun `书源没给的头仍按配置补全`() {
        val runner = RuleRunner(defaultHeaders = HeaderMerger.merge(HeaderMerger.DEFAULT_HEADERS, mapOf("Accept-Language" to "zh-CN")))
        val request = runner.buildRequest(
            URI("https://example.com/api"),
            RuleRunner.UrlOptions(headers = mapOf("Referer" to "https://example.com/")),
            null,
        )

        assertEquals("LegadoServer/0.1", request.headers().firstValue("User-Agent").orElse(""))
        assertEquals("zh-CN", request.headers().firstValue("Accept-Language").orElse(""))
        assertEquals("https://example.com/", request.headers().firstValue("Referer").orElse(""))
    }

    // ---- 配置读取 ----

    @Test
    fun `config yaml 的 headers 段覆盖内置默认值，未配的头保留内置值`() {
        val dir = Files.createTempDirectory("legado-headers")
        try {
            val file = ConfigFile.fileOf(dir)
            Files.createDirectories(file.parent)
            Files.writeString(
                file,
                """
                headers:
                  User-Agent: "MyUA/1.0"
                """.trimIndent(),
            )
            val values = ConfigFile.readValues(file)!!
            val config = ServerConfig.fromSources(values, env = emptyMap())

            assertEquals("MyUA/1.0", config.defaultHeaders["User-Agent"])
            assertEquals("gzip, deflate", config.defaultHeaders["Accept-Encoding"])
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `旧配置没有 headers 段时沿用内置默认头`() {
        val config = ServerConfig.fromSources(
            mapOf("server.port" to "8080"),
            env = emptyMap(),
        )

        assertEquals("LegadoServer/0.1", config.defaultHeaders["User-Agent"])
        assertEquals("gzip, deflate", config.defaultHeaders["Accept-Encoding"])
    }

    @Test
    fun `默认配置模板包含可编辑的 headers 段`() {
        val content = ConfigFile.defaultContent()

        assertTrue(content.contains("headers:"))
        assertTrue(content.contains("User-Agent: \"LegadoServer/0.1\""))
        assertTrue(content.contains("Accept-Encoding: \"gzip, deflate\""))
    }
}

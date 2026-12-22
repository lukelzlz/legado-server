package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 内置浏览器代理的同源 CORS 判定：`X-Forwarded-Proto` 只能来自本机反代。
 *
 * 任意直连 HTTP 调用者都能自己写这个头，采信它等于让对方决定自己是不是同源。
 */
class ProxyOriginSchemeTest {

    @Test
    fun `ignores forwarded proto from direct remote callers`() {
        assertEquals("http", resolveProxyScheme("203.0.113.9", "https", "http"))
        assertEquals("http", resolveProxyScheme("198.51.100.7", "https, http", "http"))
        assertEquals("http", resolveProxyScheme(null, "https", "http"))
    }

    @Test
    fun `trusts forwarded proto from a loopback reverse proxy`() {
        assertEquals("https", resolveProxyScheme("127.0.0.1", "https", "http"))
        assertEquals("https", resolveProxyScheme("127.0.0.1", "https, http", "http"))
        assertEquals("https", resolveProxyScheme("::1", "https", "http"))
        assertEquals("https", resolveProxyScheme("0:0:0:0:0:0:0:1", "https", "http"))
        assertEquals("https", resolveProxyScheme("[::1]", "https", "http"))
    }

    @Test
    fun `falls back to the direct scheme when the header is missing or bogus`() {
        assertEquals("http", resolveProxyScheme("127.0.0.1", null, "http"))
        assertEquals("http", resolveProxyScheme("127.0.0.1", "ftp", "http"))
        assertEquals("http", resolveProxyScheme("127.0.0.1", "   ", "http"))
        assertEquals("https", resolveProxyScheme("127.0.0.1", "HTTPS", "https"))
    }

    @Test
    fun `does not treat hostnames as loopback without an address literal`() {
        // 主机名不送去 InetAddress 反解，避免 DNS 查询与「回环名称」伪造。
        assertEquals("http", resolveProxyScheme("example.com", "https", "http"))
    }
}

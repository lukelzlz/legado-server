package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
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
        // 含点的域名能骗过「只要带点就算字面量」的粗检查，必须同样挡掉。
        assertEquals("http", resolveProxyScheme("127.0.0.1.evil.example", "https", "http"))
        assertEquals("http", resolveProxyScheme("localhost", "https", "http"))
    }

    @Test
    fun `only strict numeric ip literals reach inet address`() {
        assertTrue(isStrictIpLiteral("127.0.0.1"))
        assertTrue(isStrictIpLiteral("10.0.0.1"))
        assertTrue(isStrictIpLiteral("::1"))
        assertTrue(isStrictIpLiteral("fe80::1"))
        assertTrue(isStrictIpLiteral("::ffff:127.0.0.1"))

        // 主机名 / 写法不严格的「像地址的字符串」一律不当作字面量，也就不会触发 DNS。
        assertFalse(isStrictIpLiteral(""))
        assertFalse(isStrictIpLiteral("example.com"))
        assertFalse(isStrictIpLiteral("127.0.0.1.evil.example"))
        assertFalse(isStrictIpLiteral("localhost"))
        assertFalse(isStrictIpLiteral("127.0.0.1."))
        assertFalse(isStrictIpLiteral("127.1"))
        assertFalse(isStrictIpLiteral("0127.0.0.1"))
        assertFalse(isStrictIpLiteral("256.0.0.1"))
        assertFalse(isStrictIpLiteral("1:2"))
        assertFalse(isStrictIpLiteral("::1%eth0"))
        assertFalse(isStrictIpLiteral("1:2:3:4:5:6:7:8:9"))
        assertFalse(isStrictIpLiteral("1::2::3"))
    }

    @Test
    fun `recognises bracketed and expanded loopback literals`() {
        assertTrue(isLoopbackPeer("127.0.0.1"))
        assertTrue(isLoopbackPeer(" 127.0.0.1 "))
        assertTrue(isLoopbackPeer("::1"))
        assertTrue(isLoopbackPeer("[::1]"))
        assertTrue(isLoopbackPeer("0:0:0:0:0:0:0:1"))
        assertTrue(isLoopbackPeer("::ffff:127.0.0.1"))

        assertFalse(isLoopbackPeer(null))
        assertFalse(isLoopbackPeer(""))
        assertFalse(isLoopbackPeer("203.0.113.9"))
        assertFalse(isLoopbackPeer("localhost"))
        assertFalse(isLoopbackPeer("127.0.0.1.nip.io"))
        assertFalse(isLoopbackPeer("::ffff:203.0.113.9"))
    }
}

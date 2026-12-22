package io.legado.server

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.InetAddress
import java.net.URI

class NetworkSecurityTest {

    @Before
    @After
    fun reset() {
        NetworkSecurity.clearCache()
    }

    @Test
    fun `rejects invalid schemes and blank hosts`() {
        assertThrows(IllegalArgumentException::class.java) {
            NetworkSecurity.resolveAndValidateSafeHttpTarget(URI("ftp://example.com/file"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            NetworkSecurity.resolveAndValidateSafeHttpTarget(URI("file:///etc/passwd"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            NetworkSecurity.resolveAndValidateSafeHttpTarget(URI("http:///path"))
        }
    }

    @Test
    fun `blocks SSRF targets including localhost, loopback and private networks`() {
        val blockedUris = listOf(
            "http://127.0.0.1/test",
            "http://localhost:8080/api",
            "http://10.0.0.1/admin",
            "http://192.168.1.1/secret",
            "http://172.16.0.1/status",
            "http://100.64.0.1/cgnat",
            "http://[fd00::1]/ipv6-ula",
            "http://169.254.169.254/latest/meta-data"
        )
        for (uriStr in blockedUris) {
            val ex = assertThrows(IllegalArgumentException::class.java) {
                NetworkSecurity.resolveAndValidateSafeHttpTarget(URI(uriStr))
            }
            assertTrue(ex.message?.contains("拒绝访问内网") == true || ex.message?.contains("无法解析") == true)
        }
    }

    @Test
    fun `blocks IPv6 transition prefixes that embed IPv4 addresses`() {
        // NAT64 / 6to4 / Teredo 都能把 127.0.0.1、10.0.0.1 这类内网地址价进看起来是公网的 IPv6。
        val blockedLiterals = listOf(
            "64:ff9b::7f00:1",
            "64:ff9b::a00:1",
            "64:ff9b:1::1",
            "2002:7f00:0001::1",
            "2002:0a00:0001::1",
            "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
        )
        for (literal in blockedLiterals) {
            assertTrue(
                "应拒绝过渡前缀地址 $literal",
                NetworkSecurity.isForbiddenAddress(InetAddress.getByName(literal)),
            )
        }
        // 正常公网地址不能误伤。
        assertFalse(NetworkSecurity.isForbiddenAddress(InetAddress.getByName("2606:2800:220:1:248:1893:25c8:1946")))
        assertFalse(NetworkSecurity.isForbiddenAddress(InetAddress.getByName("93.184.216.34")))

        assertThrows(IllegalArgumentException::class.java) {
            NetworkSecurity.resolveAndValidateSafeHttpTarget(URI("http://[64:ff9b::7f00:1]/nat64"))
        }
    }

    @Test
    fun `caches resolved DNS lookups for subsequent requests`() {
        assertEquals(0, NetworkSecurity.cacheSize())
        val uri = URI("https://example.com/books")
        NetworkSecurity.resolveAndValidateSafeHttpTarget(uri)
        assertEquals(1, NetworkSecurity.cacheSize())

        // Second call should hit in-memory cache without errors
        NetworkSecurity.resolveAndValidateSafeHttpTarget(uri)
        assertEquals(1, NetworkSecurity.cacheSize())
    }
}

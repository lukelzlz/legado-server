package io.legado.server

import java.net.InetAddress
import java.net.URI
import java.util.concurrent.ConcurrentHashMap

object NetworkSecurity {
    private const val DNS_CACHE_TTL_MS = 5 * 60 * 1000L // 5 minutes
    private const val MAX_DNS_CACHE_SIZE = 2000

    private data class CachedDns(val addresses: Array<InetAddress>, val expiresAt: Long)
    private val dnsCache = ConcurrentHashMap<String, CachedDns>()

    fun clearCache() {
        dnsCache.clear()
    }

    fun cacheSize(): Int = dnsCache.size

    /**
     * Resolves host IP addresses with in-memory caching and validates that the target
     * is not a local/private network address (preventing SSRF).
     */
    fun resolveAndValidateSafeHttpTarget(uri: URI, serviceName: String = "目标", forceRefresh: Boolean = false) {
        if (uri.scheme !in setOf("http", "https") || uri.host.isNullOrBlank()) {
            throw IllegalArgumentException("仅允许 HTTP(S) $serviceName 地址")
        }
        val host = uri.host.lowercase()
        val now = System.currentTimeMillis()
        val cached = dnsCache[host]
        val addresses = if (!forceRefresh && cached != null && cached.expiresAt > now) {
            cached.addresses
        } else {
            val resolved = runCatching { InetAddress.getAllByName(host) }.getOrElse {
                throw IllegalArgumentException("无法解析 $serviceName 域名: $host (${it.message ?: "DNS解析失败"})")
            }
            if (dnsCache.size > MAX_DNS_CACHE_SIZE) {
                dnsCache.clear()
            }
            dnsCache[host] = CachedDns(resolved, now + DNS_CACHE_TTL_MS)
            resolved
        }
        for (address in addresses) {
            if (isForbiddenAddress(address)) {
                throw IllegalArgumentException("拒绝访问内网或本机地址")
            }
        }
    }

    /**
     * 是否属于本机/内网/保留地址。
     *
     * 除了 `InetAddress` 自带的 loopback/link-local/site-local 判断，还显式覆盖：
     * - IPv4：CGNAT `100.64.0.0/10`、组播（224/4）、保留段（240/4）以及 metadata `169.254.169.254`；
     * - IPv6：唯一本地地址 `fc00::/7`（含云厂商 IPv6 metadata 常用的 `fd00::/8`）与组播，
     *   以及把 IPv4 内网地址嵌进去的三种过渡/隧道前缀（见 [isTunnelOrTranslationPrefix]）。
     * 新增加的通路（图片代理、音频/图片抓取）都会经过这里，不能只依赖 `InetAddress` 的默认判断。
     */
    internal fun isForbiddenAddress(address: InetAddress): Boolean {
        if (address.isAnyLocalAddress || address.isLoopbackAddress || address.isLinkLocalAddress ||
            address.isSiteLocalAddress || address.isMulticastAddress) return true
        val bytes = address.address
        if (bytes.size == 4) {
            val first = bytes[0].toInt() and 0xff
            val second = bytes[1].toInt() and 0xff
            return first == 0 || first == 10 || first == 127 ||
                (first == 100 && second in 64..127) ||
                (first == 169 && second == 254) ||
                (first == 172 && second in 16..31) ||
                (first == 192 && second == 168) ||
                first >= 224
        }
        if (bytes.size == 16) {
            val first = bytes[0].toInt() and 0xff
            val second = bytes[1].toInt() and 0xff
            // fc00::/7 唯一本地地址；fe80::/10 链路本地；ff00::/8 组播。
            if ((first and 0xfe) == 0xfc || (first == 0xfe && (second and 0xc0) == 0x80) || first == 0xff) return true
            // 隧道/转换前缀能把 IPv4 内网地址塞进「看起来是公网」的 IPv6 里，必须同样堵掉。
            return isTunnelOrTranslationPrefix(bytes)
        }
        return true
    }

    /**
     * 会内嵌 IPv4 的三种 IPv6 前缀：
     * - NAT64 `64:ff9b::/96`（按 RFC 6052，后 32 位就是 IPv4 地址；同时覆盖本地用途的 `64:ff9b:1::/48`）；
     * - 6to4 `2002::/16`（第 3、4 字节是 IPv4 地址）；
     * - Teredo `2001:0000::/32`（服务端地址与客户端地址都在里面，且客户端地址是 XOR 混淆的）。
     *
     * 这三种前缀都是过渡技术：本机既不需要访问它们，攻击者却可以用 `64:ff9b::7f00:1` 这类写法
     * 让「只检查 IPv6 字面量」的 SSRF 防护看漏 loopback/内网。整段前缀一律拒绝。
     */
    private fun isTunnelOrTranslationPrefix(bytes: ByteArray): Boolean {
        fun at(index: Int): Int = bytes[index].toInt() and 0xff
        // 64:ff9b::/32 覆盖 NAT64 的 well-known /96 与 local-use /48 两个前缀。
        if (at(0) == 0x00 && at(1) == 0x64 && at(2) == 0xff && at(3) == 0x9b) return true
        // 2002::/16 6to4
        if (at(0) == 0x20 && at(1) == 0x02) return true
        // 2001:0000::/32 Teredo
        if (at(0) == 0x20 && at(1) == 0x01 && at(2) == 0x00 && at(3) == 0x00) return true
        return false
    }
}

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
    fun resolveAndValidateSafeHttpTarget(uri: URI, serviceName: String = "目标") {
        if (uri.scheme !in setOf("http", "https") || uri.host.isNullOrBlank()) {
            throw IllegalArgumentException("仅允许 HTTP(S) $serviceName 地址")
        }
        val host = uri.host.lowercase()
        val now = System.currentTimeMillis()
        val cached = dnsCache[host]
        val addresses = if (cached != null && cached.expiresAt > now) {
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
     * - IPv6：唯一本地地址 `fc00::/7`（含云厂商 IPv6 metadata 常用的 `fd00::/8`）与组播。
     * 新增加的通路（图片代理、音频/图片抓取）都会经过这里，不能只依赖 `InetAddress` 的默认判断。
     */
    private fun isForbiddenAddress(address: InetAddress): Boolean {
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
            return (first and 0xfe) == 0xfc || (first == 0xfe && (second and 0xc0) == 0x80) || first == 0xff
        }
        return true
    }
}

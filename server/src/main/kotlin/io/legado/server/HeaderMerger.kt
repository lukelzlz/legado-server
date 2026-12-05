package io.legado.server

/**
 * 请求头的**统一合并规则**（纯函数，无 IO，便于单测）。
 *
 * 一个请求的头有三层来源，优先级从低到高：
 * 1. 默认头（[DEFAULT_HEADERS] ← `config/config.yaml` 的 `headers:` 覆盖）；
 * 2. 书源 `header` 字段（含登录头 / Cookie，见 `RuleRunner.parseSourceHeaders`）；
 * 3. 单条规则 URL 尾部 `,{"headers":{...}}`（`splitUrlOptions`）。
 *
 * 规则：
 * - **后者覆盖前者**，且头名**大小写不敏感**（`user-agent` 与 `User-Agent` 是同一个头）；
 * - 覆盖时**保留高优先级那一层的写法**（书源写 `user-agent` 就发 `user-agent`）；
 * - 结果里每个头名只出现一次 —— java.net.http 的 `header()` 是追加，同名头会变成两行，
 *   IIS/HTTP.sys 后端（`*.sfacg.com`）见到重复的 User-Agent 直接回 400。
 *
 * 未来要加 `Accept-Language` / `Referer` 之类的默认值，只改配置或 [DEFAULT_HEADERS]，
 * 不需要动 `buildRequest`。
 */
internal object HeaderMerger {

    /**
     * 内置默认头：配置文件没有 `headers:` 段时使用，保证老部署行为不变。
     *
     * 只放**所有书源都适用**的头；带站点语义的（Referer/Cookie）必须由书源提供。
     */
    val DEFAULT_HEADERS: Map<String, String> = linkedMapOf(
        "User-Agent" to "LegadoServer/0.1",
        "Accept-Encoding" to "gzip, deflate",
    )

    /**
     * 合并三层来源，返回**每个头名只出现一次**的不可变视图（保留插入顺序）。
     *
     * @param defaults 默认头（配置或 [DEFAULT_HEADERS]）
     * @param sourceHeaders 书源 header 解析结果
     * @param urlHeaders 单条规则 URL 尾部的 headers
     */
    fun resolve(
        defaults: Map<String, String>,
        sourceHeaders: Map<String, String>,
        urlHeaders: Map<String, String>,
    ): Map<String, String> = merge(defaults, sourceHeaders, urlHeaders)

    /**
     * 按参数顺序逐层覆盖：后面的层优先级更高，同名（忽略大小写）的旧键会被移除。
     *
     * 用 `LinkedHashMap` 保留原有顺序，`remove` 掉大小写不同的旧键后再 `put`，
     * 因此最终 key 的拼写来自**最后写入的那一层**。
     */
    fun merge(vararg layers: Map<String, String>): Map<String, String> {
        val merged = LinkedHashMap<String, String>()
        for (layer in layers) {
            for ((rawName, value) in layer) {
                val name = rawName.trim()
                if (name.isEmpty()) continue
                merged.keys.firstOrNull { it.equals(name, ignoreCase = true) }?.let(merged::remove)
                merged[name] = value
            }
        }
        return merged
    }
}

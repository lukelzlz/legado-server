package io.legado.server

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Duration
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.concurrent.atomic.AtomicInteger

/**
 * 每天本地时间 00:00 自动刷新书架书籍的**简介 + 目录**。
 *
 * - 只处理非本地书（本地书的正文/目录来自导入文件，没有在线简介/TOC 可刷新）；
 * - `allowUpdate == false` 的书（Legado 的 `canUpdate` 关闭）直接跳过，尊重用户手动锁定；
 * - 简介：取 `BookDetails.intro`，非空才写 `book_shelf.details`，不覆盖已有简介为空白；
 * - 目录：强制绕过 `book_toc_cache` 重新抓一次（[resolveBookChapters] 的 `ignoreCache=true`），
 *   成功后写回 `book_toc_cache` 与 `book_chapter_index`；失败保留旧缓存；
 * - 并发 2，单本超时 20s/30s，避免午夜同时打爆上游；
 * - **只更新简介和目录**，不改书名、作者、封面、阅读进度等字段。
 */
class ShelfRefreshScheduler(
    private val database: Database,
    private val runner: RuleRunner,
    private val scope: CoroutineScope,
    private val zone: ZoneId = ZoneId.systemDefault(),
    private val log: (String) -> Unit = {},
) {
    private var job: Job? = null

    fun start() {
        if (job?.isActive == true) return
        job = scope.launch(Dispatchers.Default) {
            while (isActive) {
                val now = ZonedDateTime.now(zone)
                val next = now.toLocalDate().plusDays(1).atStartOfDay(zone)
                val waitMs = Duration.between(now, next).toMillis().coerceAtLeast(1_000L)
                log("[shelf-refresh] 下次简介/目录自动更新时间：$next")
                delay(waitMs)
                try {
                    runOnce()
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Throwable) {
                    log("[shelf-refresh] 每日刷新异常：${error.message ?: error::class.simpleName}")
                }
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    data class RefreshSummary(
        val total: Int,
        val introUpdated: Int,
        val tocUpdated: Int,
        val failed: Int,
        val skippedLocal: Int,
    )

    /** 执行一轮刷新；可被启动循环调用，也便于将来做手动入口/测试。 */
    suspend fun runOnce(): RefreshSummary {
        val refreshIntro = database.isAutoRefreshIntroEnabled()
        val refreshToc = database.isAutoRefreshTocEnabled()
        if (!refreshIntro && !refreshToc) {
            log("[shelf-refresh] 简介与目录自动刷新均已关闭，跳过本轮")
            return RefreshSummary(0, 0, 0, 0, 0)
        }
        val shelf = database.listBookshelf()
        val localOnly = shelf.filter { item ->
            item.sourceId == LocalBookParser.LOC_BOOK_SOURCE_ID || item.bookUrl.startsWith("local://")
        }
        val targets = shelf.filterNot { item ->
            item.sourceId == LocalBookParser.LOC_BOOK_SOURCE_ID || item.bookUrl.startsWith("local://")
        }.filter { item ->
            // 关掉「允许自动更新」的书（Legado 的 canUpdate）不参与每日刷新。
            item.allowUpdate
        }
        val skippedLocal = localOnly.size
        if (targets.isEmpty()) {
            log("[shelf-refresh] 没有可刷新的在线书架书籍")
            return RefreshSummary(0, 0, 0, 0, skippedLocal)
        }
        log("[shelf-refresh] 开始每日刷新：目标 ${targets.size} 本（简介=${refreshIntro} / 目录=${refreshToc} / 跳过本地 $skippedLocal 本）")
        val total = targets.size
        val progress = AtomicInteger(0)
        val introUpdated = AtomicInteger(0)
        val tocUpdated = AtomicInteger(0)
        val failed = AtomicInteger(0)

        boundedConcurrentMap(targets, 2) { item ->
            val seq = progress.incrementAndGet()
            val source = database.getSource(item.sourceId)
            if (source == null) {
                failed.incrementAndGet()
                log("[shelf-refresh] [$seq/$total] 书源不存在：${item.name}（${item.sourceId}）")
                return@boundedConcurrentMap
            }

            var details: BookDetails? = null
            if (refreshIntro) {
                try {
                    details = withTimeoutOrNull(20_000) {
                        fetchBookDetails(database, runner, item.sourceId, item.bookUrl)
                    }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Throwable) {
                    log("[shelf-refresh] [$seq/$total] 取简介失败：${item.name}（${error.message ?: error::class.simpleName}）")
                }
                val intro = details?.intro?.trim()?.takeIf { it.isNotEmpty() }
                if (intro != null) {
                    val saved = runCatching { database.saveShelfDetails(item.sourceId, item.bookUrl, intro) }.getOrDefault(false)
                    if (saved) introUpdated.incrementAndGet()
                }
                // 标签与简介一起刷新（详情抓取失败时 details 为 null，保留旧标签）。
                details?.let { fetched ->
                    runCatching { database.saveShelfSourceTags(item.sourceId, item.bookUrl, fetched.tags) }
                }
            }

            if (refreshToc) {
                val tocUrlHint = details?.tocUrl?.takeIf { it.isNotBlank() } ?: item.tocUrl
                val chapters = try {
                    withTimeoutOrNull(30_000) {
                        resolveBookChapters(
                            database, runner, item.sourceId, item.bookUrl, source.json,
                            database.bookContext(item.sourceId, item.bookUrl),
                            tocUrlHint = tocUrlHint,
                            ignoreCache = true,
                        )
                    }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Throwable) {
                    log("[shelf-refresh] [$seq/$total] 刷新目录失败：${item.name}（${error.message ?: error::class.simpleName}）")
                    null
                }
                if (!chapters.isNullOrEmpty()) {
                    tocUpdated.incrementAndGet()
                    // 与「打开书架即时检查」共用同一章数基线，避免重复计章/漏报。
                    runCatching { database.recordChapterCheck(item.sourceId, item.bookUrl, chapters.size) }
                } else {
                    failed.incrementAndGet()
                    log("[shelf-refresh] [$seq/$total] 目录为空，保留旧缓存：${item.name}")
                }
            }

            if (seq % 25 == 0 || seq == total) {
                log("[shelf-refresh] 进度 $seq/$total（简介 ${introUpdated.get()} / 目录 ${tocUpdated.get()} / 失败 ${failed.get()}）")
            }
        }

        val summary = RefreshSummary(
            total = total,
            introUpdated = introUpdated.get(),
            tocUpdated = tocUpdated.get(),
            failed = failed.get(),
            skippedLocal = skippedLocal,
        )
        log("[shelf-refresh] 每日刷新完成：简介 ${summary.introUpdated} / 目录 ${summary.tocUpdated} / 失败 ${summary.failed} / 跳过本地 ${summary.skippedLocal}")
        return summary
    }
}

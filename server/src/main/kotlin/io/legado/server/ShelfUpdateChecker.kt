package io.legado.server

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max

/**
 * 书架「更新提醒」即时检查器。
 *
 * 与 [ShelfRefreshScheduler] 的每日 00:00 全量刷新并行存在，职责不同：
 * - 每日刷新：所有允许更新的在线书，刷新简介 + 目录；
 * - 即时检查：**打开书架时**只对「未完结 + 阅读进度已在最后一章」的书立即查新章，
 *   让读者读完最后一章后不用等到午夜就能看到最新章。
 *
 * 查新顺序（尽量命中且不打爆所有源）：
 * 1. 当前主源强制重抓目录（`ignoreCache = true`）；
 * 2. 该书的备用源（[BookshelfItem.alternateSources]）；
 * 3. 其余已启用书源按书名搜索并比对目录章数——按轮转分批覆盖「所有书源」，
 *    每轮只扫一批，连续打开书架即可逐步扫完全部源，不会一次把 100 个源全打一遍。
 *
 * 所有命中都通过 [Database.recordChapterCheck] 写回同一套基线，因此和每日刷新不会重复计章。
 */
class ShelfUpdateChecker(
    private val database: Database,
    private val runner: RuleRunner,
    private val scope: CoroutineScope,
    private val log: (String) -> Unit = {},
) {
    @Serializable
    data class UpdateHit(
        val sourceId: String,
        val bookUrl: String,
        val name: String,
        val newChapters: Int,
        val totalChapters: Int,
        val foundSourceId: String,
        val foundBookUrl: String,
    )

    @Serializable
    data class Status(
        val running: Boolean = false,
        val candidates: Int = 0,
        val checked: Int = 0,
        val updated: Int = 0,
        val lastRunAt: Long = 0L,
        val updates: List<UpdateHit> = emptyList(),
    )

    @Serializable
    data class Trigger(
        val started: Boolean,
        val candidates: Int = 0,
        val reason: String? = null,
    )

    private val running = AtomicBoolean(false)
    @Volatile private var lastRunAt = 0L
    @Volatile private var candidateCount = 0
    private val checked = AtomicInteger(0)
    private val updated = AtomicInteger(0)
    private val hits = ConcurrentLinkedQueue<UpdateHit>()
    /** 全源轮转偏移：每轮换一批源，逐步覆盖全部启用书源。 */
    private val rotation = AtomicInteger(0)

    fun status(): Status = Status(
        running = running.get(),
        candidates = candidateCount,
        checked = checked.get(),
        updated = updated.get(),
        lastRunAt = lastRunAt,
        updates = hits.toList().take(50),
    )

    /**
     * 打开书架时调用：立即返回，检查在后台协程执行。
     * 同一本书 60 秒内不重复查询（除非 [force] 为 true），避免频繁切换页面打爆书源。
     */
    fun trigger(force: Boolean = false): Trigger {
        if (!force && !database.isAutoCheckShelfUpdateEnabled()) {
            return Trigger(started = false, reason = "disabled")
        }
        if (!running.compareAndSet(false, true)) {
            return Trigger(started = false, reason = "already_running")
        }
        val now = System.currentTimeMillis()
        val candidates = try {
            val shelf = runCatching { database.listBookshelf() }.getOrDefault(emptyList())
            shelf.filter { item ->
                val isLocal = item.sourceId == LocalBookParser.LOC_BOOK_SOURCE_ID || item.bookUrl.startsWith("local://")
                !isLocal && item.allowUpdate && !item.completed && (force || now - item.lastUpdateCheckAt >= 60_000L) &&
                    atLastChapter(item)
            }.take(MAX_BOOKS_PER_RUN)
        } catch (error: Throwable) {
            running.set(false)
            throw error
        }
        if (candidates.isEmpty()) {
            running.set(false)
            return Trigger(started = false, reason = "no_candidates")
        }
        candidateCount = candidates.size
        checked.set(0)
        updated.set(0)
        hits.clear()
        lastRunAt = now
        try {
            scope.launch(Dispatchers.Default) {
                try {
                    runChecks(candidates, now)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Throwable) {
                    log("[shelf-update] 即时检查异常：${error.message ?: error::class.simpleName}")
                } finally {
                    running.set(false)
                    log("[shelf-update] 即时检查完成：候选 ${candidates.size} / 已查 ${checked.get()} / 发现更新 ${updated.get()}")
                }
            }
        } catch (error: Throwable) {
            running.set(false)
            throw error
        }
        return Trigger(started = true, candidates = candidates.size)
    }

    /** 阅读进度在最后一章（允许 1 章容差）；从未记录基线但已读到目录末章的书也纳入，用于建立基线。 */
    private fun atLastChapter(item: BookshelfItem): Boolean {
        val index = item.chapterIndex ?: return false
        if (index < 0) return false
        val known = max(item.lastChapterTotal, item.totalChapters)
        return known <= 0 || index >= known - 1
    }

    private suspend fun runChecks(candidates: List<BookshelfItem>, startedAt: Long) {
        boundedConcurrentMap(candidates, CONCURRENCY) { item ->
            if (!scope.isActive || System.currentTimeMillis() - startedAt > MAX_RUN_MS) return@boundedConcurrentMap
            checked.incrementAndGet()
            val hit = runCatching { checkOne(item) }.getOrNull()
            if (hit != null) {
                updated.incrementAndGet()
                hits.offer(hit)
                log("[shelf-update] 《${item.name}》发现 ${hit.newChapters} 章更新（来源 ${hit.foundSourceId}）")
            }
        }
    }

    /** 返回本次是否发现新章（首次建立基线不算发现）。 */
    private suspend fun checkOne(item: BookshelfItem): UpdateHit? {
        // 基线只认上次检查记录的目录总章数；`totalChapters` 是离线缓存章数，语义不同不可混用。
        // 基线为 0 ⇒ 首次检查，只建立基线不报更新。
        val baseline = item.lastChapterTotal
        val bookContext = database.bookContext(item.sourceId, item.bookUrl)
        val primary = database.getSource(item.sourceId)

        // 1) 当前主源：强制绕过目录缓存重抓
        var bestCount = 0
        var bestSourceId: String? = null
        var bestBookUrl: String? = null
        if (primary != null) {
            val tocHint = runCatching {
                withTimeoutOrNull(15_000) { fetchBookDetails(database, runner, item.sourceId, item.bookUrl) }
            }.getOrNull()?.tocUrl ?: item.tocUrl
            val chapters = withContext(Dispatchers.IO) {
                withTimeoutOrNull(20_000) {
                    resolveBookChapters(
                        database, runner, item.sourceId, item.bookUrl, primary.json,
                        bookContext, tocUrlHint = tocHint, ignoreCache = true,
                    )
                }
            }.orEmpty()
            if (chapters.isNotEmpty()) {
                bestCount = chapters.size
                bestSourceId = item.sourceId
                bestBookUrl = item.bookUrl
            }
            if (baseline <= 0) {
                // 首次检查只建基线，不把已有存量章节误报为「更新」
                database.recordChapterCheck(item.sourceId, item.bookUrl, bestCount)
                return null
            }
            if (bestCount > baseline) {
                database.recordChapterCheck(item.sourceId, item.bookUrl, bestCount, bestSourceId, bestBookUrl)
                return UpdateHit(item.sourceId, item.bookUrl, item.name, bestCount - baseline, bestCount, bestSourceId!!, bestBookUrl!!)
            }
        } else if (baseline <= 0) {
            database.recordChapterCheck(item.sourceId, item.bookUrl, 0)
            return null
        }

        // 2) 备用源：主源没新章时逐个尝试
        for (alt in item.alternateSources.take(MAX_ALT_SOURCES)) {
            if (!scope.isActive) return null
            val source = database.getSource(alt.sourceId) ?: continue
            val count = chaptersFromAlt(source, alt.bookUrl, item)
            if (count > maxOf(baseline, bestCount)) {
                bestCount = count
                bestSourceId = alt.sourceId
                bestBookUrl = alt.bookUrl
                database.recordChapterCheck(item.sourceId, item.bookUrl, count, alt.sourceId, alt.bookUrl)
                return UpdateHit(item.sourceId, item.bookUrl, item.name, count - baseline, count, alt.sourceId, alt.bookUrl)
            }
        }

        // 3) 其余启用书源：按书名搜索，轮转分批覆盖同类型书源（小说不搜漫画/视频源）
        val targetKind = BookKind.from(item.bookKind)
        val altIds = item.alternateSources.map { alt -> alt.sourceId }.toSet()
        val enabledIds = database.listSources(null)
            .asSequence()
            .filter { it.enabled && it.id != item.sourceId && it.id !in altIds }
            .map { it.id }
            .toList()
        if (enabledIds.isEmpty()) {
            database.recordChapterCheck(item.sourceId, item.bookUrl, bestCount.coerceAtMost(baseline))
            return null
        }
        val offset = (rotation.getAndIncrement() % enabledIds.size + enabledIds.size) % enabledIds.size
        val batch = (0 until minOf(ALL_SOURCES_BATCH, enabledIds.size)).map { enabledIds[(offset + it) % enabledIds.size] }
        for (sourceId in batch) {
            if (!scope.isActive) return null
            val source = database.getSource(sourceId) ?: continue
            if (BookKind.fromSourcePayload(source.json) != targetKind) continue
            val candidateUrl = findMatchingBookUrl(source, item) ?: continue
            val count = chaptersFromAlt(source, candidateUrl, item)
            if (count > maxOf(baseline, bestCount)) {
                bestCount = count
                bestSourceId = sourceId
                bestBookUrl = candidateUrl
                database.recordChapterCheck(item.sourceId, item.bookUrl, count, sourceId, candidateUrl)
                return UpdateHit(item.sourceId, item.bookUrl, item.name, count - baseline, count, sourceId, candidateUrl)
            }
        }
        // 本轮没发现新章也刷新检查时间，避免打开书架反复全源扫
        database.recordChapterCheck(item.sourceId, item.bookUrl, bestCount.coerceAtMost(baseline))
        return null
    }

    private suspend fun chaptersFromAlt(source: SourceRecord, bookUrl: String, item: BookshelfItem): Int =
        withContext(Dispatchers.IO) {
            withTimeoutOrNull(10_000) {
                val ctx = database.bookContext(item.sourceId, item.bookUrl)
                runCatching { resolveBookChapters(database, runner, source.id, bookUrl, source.json, ctx, ignoreCache = true) }
                    .getOrDefault(emptyList()).size
            } ?: 0
        }

    /** 在指定书源里按书名与作者精确匹配，避免模糊子串误匹配拉高基线导致后续更新漏报。 */
    private suspend fun findMatchingBookUrl(source: SourceRecord, item: BookshelfItem): String? =
        withContext(Dispatchers.IO) {
            withTimeoutOrNull(8_000) {
                val results = runCatching { runner.search(source.json, item.name) }.getOrDefault(emptyList())
                val normalizedName = normalize(item.name)
                if (normalizedName.isEmpty()) return@withTimeoutOrNull null
                val normalizedAuthor = item.author?.let(::normalize)?.takeIf { it.isNotEmpty() }
                results.firstOrNull { r ->
                    isExactBookMatch(normalizedName, normalizedAuthor, r.name, r.author)
                }?.bookUrl
            }
        }

    internal fun isExactBookMatch(
        expectedNormalizedName: String,
        expectedNormalizedAuthor: String?,
        candidateName: String,
        candidateAuthor: String?,
    ): Boolean {
        if (normalize(candidateName) != expectedNormalizedName) return false
        if (expectedNormalizedAuthor == null) return true
        val candAuthor = candidateAuthor?.let(::normalize)?.takeIf { it.isNotEmpty() } ?: return false
        return candAuthor == expectedNormalizedAuthor ||
            candAuthor.contains(expectedNormalizedAuthor) ||
            expectedNormalizedAuthor.contains(candAuthor)
    }

    private fun normalize(value: String): String = value.lowercase()
        .replace(Regex("[\\s\\p{Punct}《》\\[\\]（）()·・,，。.!！?？:：;；'\"~`_\\-]"), "")

    companion object {
        private const val MAX_BOOKS_PER_RUN = 12
        private const val CONCURRENCY = 3
        private const val MAX_ALT_SOURCES = 3
        /** 每轮每本书最多扫描其余多少个启用源；轮转分批，多轮覆盖全部。 */
        private const val ALL_SOURCES_BATCH = 10
        private const val MAX_RUN_MS = 90_000L
    }
}

package io.legado.server

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * 文件页「调试」区域的整架批量缓存（五个动作）。
 *
 * 关键约束（用户 2026-12-21）：
 * - **一本一本来**：所有动作都按书架顺序逐本执行，绝不同时把整架书丢进缓存队列；
 * - 简介 / 目录本身没有“章节并发”概念，逐本抓取即可；
 * - 小说 / 漫画 / 有声单本内部使用 [CHAPTER_CONCURRENCY] 个并行章节（各服务支持时透传）；
 * - 每个 action 一个独立任务，支持取消；取消时连同当前书的下层缓存任务一起取消。
 */
class BulkShelfCacheService(
    private val database: Database,
    private val runner: RuleRunner,
    private val bookCache: BookCacheService,
    private val mangaPrefetch: MangaPrefetchService?,
    private val audioPrefetch: AudioPrefetchService?,
    private val scope: CoroutineScope,
    private val log: (String) -> Unit = {},
) {
    private data class State(
        val action: String,
        val total: Int,
        val processed: AtomicInteger = AtomicInteger(0),
        @Volatile var current: String? = null,
    )

    private val jobs = ConcurrentHashMap<String, Job>()
    private val states = ConcurrentHashMap<String, State>()
    private val currentItems = ConcurrentHashMap<String, BookshelfItem>()

    fun status(): BulkShelfCacheStatusResponse = BulkShelfCacheStatusResponse(
        running = states.values
            .filter { jobs[it.action]?.isActive == true }
            .map {
                BulkShelfCacheRunning(it.action, it.total, it.processed.get(), it.current)
            },
    )

    fun start(rawAction: String): BulkShelfCacheResponse {
        val action = rawAction.trim().lowercase()
        val shelf = database.listBookshelf()
        val online = shelf.filterNot { BookKind.isLocalRef(it.sourceId, it.bookUrl) }
        val targets = when (action) {
            "intros", "tocs" -> online
            "novel" -> online.filter { BookKind.from(it.bookKind) == BookKind.NOVEL }
            "comic" -> online.filter { BookKind.from(it.bookKind) == BookKind.COMIC }
            "audio" -> online.filter { BookKind.from(it.bookKind) == BookKind.AUDIO }
            else -> return BulkShelfCacheResponse(action, 0, 0, "invalid_action")
        }
        if (targets.isEmpty()) return BulkShelfCacheResponse(action, 0, 0, "nothing_to_do")
        if (action == "comic" && (mangaPrefetch == null || !mangaPrefetch.enabled)) {
            return BulkShelfCacheResponse(action, targets.size, 0, "prefetch_disabled")
        }
        if (action == "audio" && (audioPrefetch == null || !audioPrefetch.enabled)) {
            return BulkShelfCacheResponse(action, targets.size, 0, "prefetch_disabled")
        }
        if (jobs[action]?.isActive == true) {
            return BulkShelfCacheResponse(action, targets.size, 0, "already_running")
        }
        val state = State(action, targets.size)
        states[action] = state
        val job = scope.launch(Dispatchers.IO) {
            try {
                log("[bulk-cache] 开始 $action：${targets.size} 本（逐本执行）")
                run(action, targets, state)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                log("[bulk-cache] $action 异常：${error.message ?: error::class.simpleName}")
            } finally {
                jobs.remove(action)
                states.remove(action)
                currentItems.remove(action)
            }
        }
        jobs[action] = job
        return BulkShelfCacheResponse(action, targets.size, targets.size, "started")
    }

    fun cancel(rawAction: String): BulkShelfCacheResponse {
        val action = rawAction.trim().lowercase()
        val job = jobs[action]
        if (job == null || !job.isActive) {
            return BulkShelfCacheResponse(action, states[action]?.total ?: 0, 0, "idle")
        }
        val current = currentItems[action]
        val total = states[action]?.total ?: 0
        job.cancel()
        if (current != null) {
            when (action) {
                "novel" -> bookCache.cancel(current.sourceId, current.bookUrl)
                "comic" -> mangaPrefetch?.cancel(current.sourceId, current.bookUrl)
                "audio" -> audioPrefetch?.cancel(current.sourceId, current.bookUrl)
            }
        }
        return BulkShelfCacheResponse(action, total, 0, "cancelled")
    }

    private suspend fun run(action: String, targets: List<BookshelfItem>, state: State) {
        var done = 0
        for (item in targets) {
            state.current = item.name
            currentItems[action] = item
            try {
                when (action) {
                    "intros" -> fetchIntro(item)
                    "tocs" -> fetchToc(item)
                    "novel" -> {
                        bookCache.enqueue(CachedBookRequest(
                            item.sourceId, item.bookUrl, item.tocUrl,
                            chapterConcurrency = CHAPTER_CONCURRENCY,
                        ))
                        bookCache.waitUntilIdle(item.sourceId, item.bookUrl)
                    }
                    "comic" -> {
                        val service = mangaPrefetch ?: return
                        service.enqueue(item.sourceId, item.bookUrl, 0, Int.MAX_VALUE, true, CHAPTER_CONCURRENCY)
                        service.waitUntilIdle(item.sourceId, item.bookUrl)
                    }
                    "audio" -> {
                        val service = audioPrefetch ?: return
                        service.enqueue(item.sourceId, item.bookUrl, 0, Int.MAX_VALUE, true, CHAPTER_CONCURRENCY)
                        service.waitUntilIdle(item.sourceId, item.bookUrl)
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                log("[bulk-cache] $action 单本失败：${item.name}（${error.message ?: error::class.simpleName}）")
            } finally {
                done++
                state.processed.set(done)
                currentItems.remove(action)
            }
        }
        log("[bulk-cache] 完成 $action：$done/${targets.size} 本")
    }

    private suspend fun fetchIntro(item: BookshelfItem) {
        val details = withTimeoutOrNull(20_000) {
            fetchBookDetails(database, runner, item.sourceId, item.bookUrl)
        }
        val intro = details?.intro?.trim()?.takeIf { it.isNotEmpty() } ?: return
        runCatching { database.saveShelfDetails(item.sourceId, item.bookUrl, intro) }
    }

    private suspend fun fetchToc(item: BookshelfItem) {
        val source = database.getSource(item.sourceId) ?: return
        val book = database.bookContext(item.sourceId, item.bookUrl)
        withTimeoutOrNull(30_000) {
            resolveBookChapters(
                database, runner, item.sourceId, item.bookUrl, source.json,
                book, tocUrlHint = item.tocUrl, ignoreCache = true,
            )
        }
        database.persistBookVariables(book)
    }

    private companion object {
        /** 小说 / 漫画 / 有声单本内部的并行章节数（用户要求 10）。 */
        const val CHAPTER_CONCURRENCY = 10
    }
}

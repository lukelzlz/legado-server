package io.legado.server

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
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
        /** 取消标记：配合取消后立刻清除下层队列，堵住「刚入队就被取消」的竞态。 */
        @Volatile var cancelled: Boolean = false,
    )

    private val jobs = ConcurrentHashMap<String, Job>()
    private val states = ConcurrentHashMap<String, State>()
    private val currentItems = ConcurrentHashMap<String, BookshelfItem>()

    fun status(): BulkShelfCacheStatusResponse = BulkShelfCacheStatusResponse(
        running = states.values
            .filter { !it.cancelled && jobs[it.action]?.isActive == true }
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
        // 登记 + 判重必须是一个原子操作：`jobs[action]?.isActive` 与 `jobs[action] = job`
        // 分开写时，两个并发请求会同时通过检查开两份任务；而且协程的 finally 可能
        // 先于赋值执行，把新登记的任务误删。用 LAZY 建任务 → compute 原子登记 → 再 start。
        val state = State(action, targets.size)
        var created: Job? = null
        jobs.compute(action) { _, existing ->
            val existingState = states[action]
            if (existing?.isActive == true && existingState?.cancelled != true) {
                existing
            } else {
                existing?.cancel()
                launchJob(action, targets, state).also { created = it }
            }
        }
        val job = created ?: return BulkShelfCacheResponse(action, targets.size, 0, "already_running")
        states[action] = state
        job.start()
        return BulkShelfCacheResponse(action, targets.size, targets.size, "started")
    }

    /**
     * 建一份待启动的批量任务（[CoroutineStart.LAZY]）。
     *
     * 清理写在 [Job.invokeOnCompletion] 里，而不是协程体的 finally：完成回调里能拿到任务本体，
     * 用 `remove(action, job)` 只删自己那一条，不会误删后来者。
     */
    private fun launchJob(action: String, targets: List<BookshelfItem>, state: State): Job =
        scope.launch(Dispatchers.IO, start = CoroutineStart.LAZY) {
            try {
                log("[bulk-cache] 开始 $action：${targets.size} 本（逐本执行）")
                run(action, targets, state)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                log("[bulk-cache] $action 异常：${error.message ?: error::class.simpleName}")
            }
        }.also { job ->
            job.invokeOnCompletion {
                jobs.remove(action, job)
                states.remove(action, state)
                currentItems.remove(action)
            }
        }

    /** 停机时取消所有在跑的批量缓存任务（应用 shutdown 钩子调用）。 */
    fun stop() {
        jobs.values.toList().forEach { it.cancel() }
        jobs.clear()
        states.clear()
        currentItems.clear()
        log("[bulk-cache] 已停止全部批量缓存任务")
    }

    fun cancel(rawAction: String): BulkShelfCacheResponse {
        val action = rawAction.trim().lowercase()
        val state = states[action]
        val job = jobs[action]
        val total = state?.total ?: 0
        // 先打标记再取消：status() 立即剔除，run() 在入队后也能立刻看到，避免取消后又被轮询复活成「处理中…」。
        val wasRunning = job != null && job.isActive && state?.cancelled != true
        state?.cancelled = true
        job?.cancel()
        // 只取消当前书不够：启动续做队列 / 同类型其他任务也要一起停，否则后台还会一本本继续缓。
        val downstream = when (action) {
            "novel" -> bookCache.cancelAll() > 0
            "comic" -> (mangaPrefetch?.cancelAll() ?: 0) > 0
            "audio" -> (audioPrefetch?.cancelAll() ?: 0) > 0
            else -> false
        }
        if (!wasRunning && !downstream) {
            return BulkShelfCacheResponse(action, total, 0, "idle")
        }
        return BulkShelfCacheResponse(action, total, 0, "cancelled")
    }

    private suspend fun run(action: String, targets: List<BookshelfItem>, state: State) {
        var done = 0
        for (item in targets) {
            if (state.cancelled) return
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
                        if (state.cancelled) {
                            bookCache.cancel(item.sourceId, item.bookUrl)
                            return
                        }
                        bookCache.waitUntilIdle(item.sourceId, item.bookUrl)
                    }
                    "comic" -> {
                        val service = mangaPrefetch ?: return
                        service.enqueue(item.sourceId, item.bookUrl, 0, Int.MAX_VALUE, true, CHAPTER_CONCURRENCY)
                        if (state.cancelled) {
                            service.cancel(item.sourceId, item.bookUrl)
                            return
                        }
                        service.waitUntilIdle(item.sourceId, item.bookUrl)
                    }
                    "audio" -> {
                        val service = audioPrefetch ?: return
                        service.enqueue(item.sourceId, item.bookUrl, 0, Int.MAX_VALUE, true, CHAPTER_CONCURRENCY)
                        if (state.cancelled) {
                            service.cancel(item.sourceId, item.bookUrl)
                            return
                        }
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
            runInterruptible(Dispatchers.IO) {
                fetchBookDetails(database, runner, item.sourceId, item.bookUrl)
            }
        } ?: return
        runCatching { database.saveShelfSourceTags(item.sourceId, item.bookUrl, details.tags) }
        val intro = details.intro?.trim()?.takeIf { it.isNotEmpty() } ?: return
        runCatching { database.saveShelfDetails(item.sourceId, item.bookUrl, intro) }
    }

    private suspend fun fetchToc(item: BookshelfItem) {
        val source = database.getSource(item.sourceId) ?: return
        val book = database.bookContext(item.sourceId, item.bookUrl)
        withTimeoutOrNull(30_000) {
            runInterruptible(Dispatchers.IO) {
                kotlinx.coroutines.runBlocking {
                    resolveBookChapters(
                        database, runner, item.sourceId, item.bookUrl, source.json,
                        book, tocUrlHint = item.tocUrl, ignoreCache = true,
                    )
                }
            }
        }
        database.persistBookVariables(book)
    }

    private companion object {
        /** 小说 / 漫画 / 有声单本内部的并行章节数（用户要求 10）。 */
        const val CHAPTER_CONCURRENCY = 10
    }
}

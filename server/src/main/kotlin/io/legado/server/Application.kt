package io.legado.server

import io.ktor.http.*
import io.ktor.serialization.kotlinx.json.*
import io.ktor.server.application.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import io.ktor.server.plugins.contentnegotiation.*
import io.ktor.server.plugins.statuspages.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import io.ktor.server.sessions.*
import io.ktor.server.websocket.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

fun main(args: Array<String>) {
    if (args.firstOrNull() == "reset-password") {
        resetPasswordMain(args.drop(1).toTypedArray())
        return
    }
    // 配置来源：<jar 目录>/config/config.yaml（首次启动自动生成带注释的默认文件），
    // 环境变量优先于文件（容器部署仍可只用 env）。
    val loadedConfig = try {
        ServerConfig.load()
    } catch (error: UnsupportedDatabaseTypeException) {
        // 用户拍板移除 MySQL：配置里还写 `database.type: mysql` 时**明确报错并非 0 退出**，
        // 绝不静默回落 sqlite（那会让用户以为在用远端 MySQL，实际写进了本地空库）。
        System.err.println("[config] ${error.message}")
        kotlin.system.exitProcess(2)
    }
    val config = when (val loaded = loadedConfig) {
        is ServerConfig.LoadResult.FirstRun -> {
            // 用户要求：**首次启动仅创建配置文件，第二次启动再正式启动**。
            // 这样可以先改好数据库/端口/密码，避免用默认值把库跑起来之后再返工。
            println("[config] 首次启动：已生成配置文件 ${loaded.file}")
            println("[config] 请按注释修改后**再次启动**；本次不启动服务。")
            return
        }
        is ServerConfig.LoadResult.Ready -> loaded.config
    }
    if (config.isExternalDatabase) {
        // 外部库（postgres）是**真实支持**的：连接、自动建库、自动建表、方言翻译都在数据层里。
        // 这里只把「连哪个库、用什么账号」打出来，便于排障（密码绝不打日志）。
        println(
            "[db] 数据库类型：${config.databaseType}；目标：${config.databaseJdbcUrl}（user=${config.databaseUser}）",
        )
    }
    embeddedServer(CIO, host = config.host, port = config.port) {
        legadoApplication(config)
    }.start(wait = true)
}

fun Application.legadoApplication(
    config: ServerConfig = ServerConfig.fromEnvironment(),
    /**
     * 测试注入接缝：替换**图片抓取收口**（漫画与小说插图共用同一个实例）。
     *
     * 默认 null ⇒ 真实网络抓取。契约级测试要覆盖「gzip 假图片 / 超大 / 上游 404」
     * 这些只在网络边界上才成立的校验，必须能注入上游字节，否则只能造假绿。
     */
    injectedImageFetcher: MangaImageFetcher? = null,
) {
    val database = Database(config.databaseSpec())
    database.initialize(config.initialAdminPassword)
    // PG 中文正文索引在服务启动后后台构建；构建期间搜索自动回退 LIKE，不阻塞启动。
    database.startPostgresContentIndexBuild()
    // 缓存目录结构升级到 v3 的唯一入口（同一套 `app_setting.cache_layout` 版本判断）：
    // - v2 → v3：漫画根 `images` 改名成 `comic`，动作是**移动**（布局没变 ⇒ 用户零数据损失），
    //   顺带把封面文件名从 `covers/<key>` 改成 `covers/<书名 (书哈希).扩展名>`；
    // - 更旧（v1 散列布局）→ 沿用既有裁决"清掉重下"（与新语义不兼容）；
    // - **幂等**：第二次启动读到 cache_layout=v3 直接 no-op，不做任何磁盘扫描。
    // 无论哪个版本，都会确保「小说插图」根目录存在（空目录，本次不实现写入）。
    migrateCacheLayout(
        database = database,
        comicRoot = config.comicCacheDirectory,
        illustrationRoot = config.illustrationCacheDirectory,
        audioRoot = config.audioCacheDirectory,
        coverRoot = config.coverCacheDirectory,
        log = { message -> log.info(message) },
    )
    // 按配置加载开关（默认关闭），并幂等捕获后端日志到内存环形缓冲，供 /api/debug/logs/backend 排查。
    DebugLogs.loadEnabled(database)
    DebugLogs.installBackendStderrTee()
    val auth = AuthService(database, config.secureCookies)
    val subscriptions = SubscriptionService(database) { message -> log.info(message) }
    val runner = RuleRunner(database = database, defaultHeaders = config.defaultHeaders)
    // 图片抓取的**唯一收口**（漫画与小说正文插图共用）：书源 header + 章节页 Referer + Cookie、
    // 全局限流、gzip 魔数解压、单图体积上限、SSRF 防护都在这里（见 MangaImageFetcher 的说明）。
    // ⚠️ 必须用具名参数：`log` 不是最后一个参数（后面还有测试注入接缝），
    // 尾随 lambda 会绑到 `injectedFetcher` 上，导致类型不匹配。
    val imageFetcher = injectedImageFetcher ?: MangaImageFetcher(config, log = { message -> log.info(message) })
    // 小说正文插图的落盘缓存（`<data>/images/`）。离线缓存章节时顺手把插图抓下来。
    val illustrationCache = IllustrationCache(config.illustrationCacheDirectory, database) { message -> log.info(message) }
    val bookCache = BookCacheService(
        database,
        runner,
        illustrationCache = illustrationCache,
        illustrationFetcher = imageFetcher,
    ) { message -> log.info(message) }
    val edgeTts = EdgeTtsService()
    val httpTtsService = HttpTtsService(database)
    val ttsSessions = TtsSessionService(edgeTts, httpTtsService)
    // WebDAV 存储区在多个地方用到（WebDAV 服务端 + 「从 WebDAV 导入书籍」+ 定时备份导出），
    // 因此在这里先建好，保证几边看到的是同一个根目录。
    val webDavStorage = WebDavStorage(config.webDavDirectory)
    val backupExportScheduler = BackupExportScheduler(
        database,
        webDavStorage,
        BackupExporter(database),
    ) { message -> log.info(message) }
    subscriptions.start()
    bookCache.start()
    backupExportScheduler.start()
    // ⚠️ stopServices 故意**留到自动缓存调度器建好之后再定义**：
    // 它要停 `autoCacheScheduler`，而那个调度器依赖下面才创建的漫画/有声预取服务。
    // 早定义就只能用 `var`+可空，反而更容易在接线时漏掉某一侧。

    install(ContentNegotiation) {
        json(Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true })
    }
    install(Sessions) {
        cookie<UserSession>(AuthService.COOKIE_NAME) {
            cookie.path = "/"
            cookie.httpOnly = true
            cookie.secure = config.secureCookies
            cookie.extensions["SameSite"] = "Strict"
        }
    }
    install(WebSockets)
    install(StatusPages) {
        exception<Throwable> { call, cause ->
            this@legadoApplication.log.error("Unhandled request failure", cause)
            call.respond(HttpStatusCode.InternalServerError, ApiError("internal_error", "服务器内部错误"))
        }
    }
    routing {
        get("/healthz") { call.respond(mapOf("status" to "ok")) }
        // 封面缓存带库：文件名是 `书名 (书哈希).扩展名`，`file_path` 就是索引里那一列
        // （拿不到库时只能按 key 命名/定位，那是上传接口等"还不知道属于哪本书"的场景）。
        val coverCache = CoverCache(config.coverCacheDirectory, database = database)
        // 通用外链图片代理（搜索封面 / RSS 图标）：缓存根与 covers 平级，避免与书籍封面索引混用。
        val imageProxyCache = ImageProxyCache(config.coverCacheDirectory.resolveSibling("image_proxy")) { message ->
            log.info(message)
        }
        // 封面**常驻自愈**：后期封面文件丢了（磁盘清理/误删/换卷）自动补回来。
        // 与 `AudioCacheGc` / `ImageCacheGc` 同风格的低优先级后台 worker：
        // **延迟启动、分批投放、全局限流、绝不阻塞启动与任何用户请求**（见 AGENTS.md `[启动/缓存]`）。
        val coverSelfHeal = CoverSelfHeal(database, coverCache, runner, enabled = config.coverSelfHealEnabled) { message -> log.info(message) }
        if (config.coverSelfHealEnabled) {
            val coverSelfHealJob = launch {
                // 先等一会儿：启动期已经有续做/预取在抢 IO 与书源并发，保洁不该挤进去。
                delay(ServerConfig.COVER_SELF_HEAL_START_DELAY_MS)
                while (isActive) {
                    // runOnce 内部把一切异常都收成一行日志，这里不会因单轮失败退出循环。
                    coverSelfHeal.runOnce()
                    delay(ServerConfig.COVER_SELF_HEAL_INTERVAL_MS)
                }
            }
            environment.monitor.subscribe(ApplicationStopping) { coverSelfHealJob.cancel() }
            environment.monitor.subscribe(ApplicationStopped) { coverSelfHealJob.cancel() }
        }
        // 漫画 P1：L1 字节缓存 + 抓取收口（配额默认 10 GiB，见 ADR-028 的滑窗 GC 裁决）
        val imageCache = ImageCache(config.comicCacheDirectory, database, config.imageCacheQuotaBytes) { message -> log.info(message) }
        val mangaImageFetcher = imageFetcher
        // 漫画 P2：滑窗 GC + 后台预取。
        // GC 的"每次落盘后检查"落在预取循环与章节收口处（每张图都查一次是没必要的写放大）。
        val imageGc = ImageCacheGc(database, imageCache, config.imageCacheQuotaBytes, config.mangaGcEnabled) { message -> log.info(message) }
        val mangaPrefetch = MangaPrefetchService(
            database = database,
            runner = runner,
            imageCache = imageCache,
            fetcher = mangaImageFetcher,
            scope = this@legadoApplication,
            gc = imageGc,
            enabled = config.mangaPrefetchEnabled,
        ) { message -> log.info(message) }
        if (config.mangaGcEnabled) {
            // 定时巡检：不抓图的时候也要能收敛（例如用户手动改小了 LEGADO_MANGA_CACHE_MAX_GB）
            val gcJob = launch {
                while (isActive) {
                    delay(ServerConfig.IMAGE_GC_INTERVAL_MS)
                    imageGc.maybeRun()
                }
            }
            environment.monitor.subscribe(ApplicationStopping) { gcJob.cancel() }
            environment.monitor.subscribe(ApplicationStopped) { gcJob.cancel() }
        }
        // 有声书 P1/P2：L1 字节缓存 + 抓取收口 + 滑窗 GC + 后台批量缓存（方案 G2）
        val audioCache = AudioCache(config.audioCacheDirectory, database, config.audioCacheQuotaBytes) { message -> log.info(message) }
        val audioFetcher = AudioFetcher(config, log = { message -> log.info(message) })
        val audioGc = AudioCacheGc(database, audioCache, config.audioCacheQuotaBytes, config.audioGcEnabled) { message -> log.info(message) }
        val audioPrefetch = AudioPrefetchService(
            database = database,
            runner = runner,
            audioCache = audioCache,
            fetcher = audioFetcher,
            scope = this@legadoApplication,
            gc = audioGc,
            enabled = config.audioPrefetchEnabled,
        ) { message -> log.info(message) }
        if (config.audioGcEnabled) {
            // 定时巡检：不抓音频的时候也要能收敛（例如用户手动改小了 LEGADO_AUDIO_CACHE_MAX_GB）
            val audioGcJob = launch {
                while (isActive) {
                    delay(ServerConfig.AUDIO_GC_INTERVAL_MS)
                    audioGc.maybeRun()
                }
            }
            environment.monitor.subscribe(ApplicationStopping) { audioGcJob.cancel() }
            environment.monitor.subscribe(ApplicationStopped) { audioGcJob.cancel() }
        }
        authRoutes(auth)
        // 自动缓存（小说 / 漫画 / 有声，三组各自独立）。
        // 「忽略内存大小限制」→ `pin = true`（既有 pinned 免 GC 机制，不新造配额旁路）。
        // 入队一律走**既有服务**：小说 BookCacheService，漫画 MangaPrefetchService，有声 AudioPrefetchService。
        // 「正在跑」的集合只为轮转公平：booksPerRound=1 时若不跳过在跑的书，其余书永远轮不到。
        val autoCacheScheduler = AutoCacheScheduler(
            database = database,
            enqueueNovel = { request -> bookCache.enqueue(request) },
            enqueueComic = { request ->
                mangaPrefetch.enqueue(request.sourceId, request.bookUrl, request.fromChapterIndex, request.ahead, request.pin)
            },
            enqueueAudio = { request ->
                audioPrefetch.enqueue(request.sourceId, request.bookUrl, request.fromChapterIndex, request.ahead, request.pin)
            },
            comicRunning = {
                mangaPrefetch.status().filter { it.running }
                    .map { "${it.sourceId}\u0000${it.bookUrl}" }.toSet()
            },
            audioRunning = {
                audioPrefetch.status().filter { it.running }
                    .map { "${it.sourceId}\u0000${it.bookUrl}" }.toSet()
            },
            novelRunning = { bookCache.activeBookKeys() },
            log = { message -> log.info(message) },
        )
        autoCacheScheduler.start()
        // 每天 00:00 自动刷新书架书籍的简介 + 目录；请求失败时保留旧简介/旧目录缓存。
        val shelfRefreshScheduler = ShelfRefreshScheduler(
            database = database,
            runner = runner,
            scope = this@legadoApplication,
            log = { message -> log.info(message) },
        )
        shelfRefreshScheduler.start()
        // 视频类书源：章节地址解析 + m3u8/mp4 流代理（带书源请求头与防盗链 Referer）
        val videoStream = VideoStreamService(database, runner, log = { message -> log.info(message) })
        // 打开书架时只对「未完结 + 已读到最后一章」的书立即查新章（与每日 00:00 刷新共用基线）。
        val shelfUpdateChecker = ShelfUpdateChecker(
            database = database,
            runner = runner,
            scope = this@legadoApplication,
            log = { message -> log.info(message) },
        )
        // 文件页「调试」批量缓存：逐本执行 + 可取消；停机时把在跑的任务取消掉。
        val bulkShelfCache = BulkShelfCacheService(
            database = database,
            runner = runner,
            bookCache = bookCache,
            mangaPrefetch = mangaPrefetch,
            audioPrefetch = audioPrefetch,
            scope = this@legadoApplication,
            log = { message -> log.info(message) },
        )
        // 启动顺序：所有后台服务都建好之后才注册停机钩子（照抄 backupExportScheduler 的接法）
        val stopServices = {
            shelfRefreshScheduler.stop()
            bulkShelfCache.stop()
            autoCacheScheduler.stop()
            subscriptions.stop(); bookCache.stop(); backupExportScheduler.stop()
            ttsSessions.close(); database.close()
        }
        environment.monitor.subscribe(ApplicationStopping) { stopServices() }
        environment.monitor.subscribe(ApplicationStopped) { stopServices() }
        apiRoutes(
            database, auth, runner, coverCache, subscriptions, bookCache, edgeTts, ttsSessions,
            config.localBooksDirectory,
            // 进度文件落在 WebDAV 根目录下的 bookProgress（与手机端备份结构一致）
            BookProgressSync(config.webDavDirectory, database),
            webDavStorage,
            httpTtsService,
            imageCache,
            mangaImageFetcher,
            mangaPrefetch,
            audioCache,
            audioFetcher,
            audioPrefetch,
            illustrationCache,
            // 手动触发一轮封面自愈的入口（`POST /api/bookshelf/self-heal-covers`，便于验收）。
            // 开关关掉时传 null ⇒ 该路由回 503「未启用」，与"不动任何东西"的回滚语义一致。
            coverSelfHeal.takeIf { config.coverSelfHealEnabled },
            autoCacheScheduler,
            bulkShelfCache,
            imageProxyCache = imageProxyCache,
            shelfUpdateChecker = shelfUpdateChecker,
            videoStream = videoStream,
        )
        webDavRoutes(auth, webDavStorage, database, coverCache, runner)
        staticWeb()
    }
}

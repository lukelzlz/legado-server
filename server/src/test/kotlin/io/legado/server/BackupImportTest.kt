package io.legado.server

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** 备份包导入：只认备份内的固定文件名，且不因缺失条目而失败。 */
class BackupImportTest {
    @Test
    fun `imports sources replace rules shelf and reading progress`() {
        val directory = Files.createTempDirectory("legado-backup-import")
        val database = Database(directory.resolve("legado.sqlite").toString())
        try {
            database.initialize("password-for-test")
            val archive = directory.resolve("backup2026-07-12-rk3399pro_pcie.zip")
            writeArchive(
                archive,
                mapOf(
                    "bookSource.json" to
                        """[{"bookSourceUrl":"https://example.com/##聚合","bookSourceName":"示例聚合源","enabled":true}]""",
                    "replaceRule.json" to
                        """[{"id":1767407348980,"name":"去广告","pattern":"广告.*","replacement":"","isRegex":true,"isEnabled":true,"order":1,"timeoutMillisecond":3000}]""",
                    "bookshelf.json" to
                        """[{"name":"十日终焉","author":"杀虫队队员","bookUrl":"https://example.com/book/1","origin":"https://example.com/##聚合","tocUrl":"https://example.com/book/1","coverUrl":"https://example.com/cover.jpg","kind":"连载中,7.9分","totalChapterNum":348,"durChapterIndex":261,"durChapterPos":1334,"durChapterTime":1782343455600}]""",
                    "readRecord.json" to """[{"bookName":"十日终焉","readTime":100}]""",
                ),
            )

            val summary = BackupImporter(database).import(archive)

            assertEquals(1, summary.sources)
            assertEquals(1, summary.rules)
            assertEquals(1, summary.books)
            assertEquals(1, summary.progress)

            // 书源 id 与书架 origin 都必须归一化到同一个 sourceId，否则书架会挂在不存在的书源上。
            val sources = database.listSources(null)
            assertEquals(1, sources.size)
            assertEquals("https://example.com/", sources.first().id)
            assertEquals(1, database.listReplaceRules().size)

            val shelf = database.listBookshelf()
            assertEquals(1, shelf.size)
            assertEquals("十日终焉", shelf.first().name)
            assertEquals("https://example.com/", shelf.first().sourceId)
            assertEquals(261, shelf.first().chapterIndex)
            assertEquals(348, shelf.first().totalChapters)
            assertEquals(348, shelf.first().lastChapterTotal)

            val progress = database.getProgress("https://example.com/", "https://example.com/book/1")
            assertNotNull(progress)
            assertEquals(261, progress!!.chapterIndex)
        } finally {
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    /**
     * 回归：备份导入的书架条目必须把 `coverUrl` 暴露给前端。
     *
     * 备份包只带封面 URL、不带图片本体，导入后 `cover_key` 必为空。
     * 若书架查询不 SELECT `cover_url`，前端既拿不到 key 也拿不到 url，
     * 整架书的封面都会退化成文字占位符（用户可见现象：封面加载不出来）。
     */
    @Test
    fun `backup import queues toc backfill for imported books`() {
        val directory = Files.createTempDirectory("legado-backup-toc")
        val database = Database(directory.resolve("legado.sqlite").toString())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            database.initialize("password-for-test")
            val archive = directory.resolve("backup.zip")
            writeArchive(
                archive,
                mapOf(
                    "bookshelf.json" to
                        """[{"name":"十日终焉","bookUrl":"https://example.com/book/1","origin":"https://example.com/","tocUrl":"https://example.com/book/1","coverUrl":"https://example.com/cover.jpg"}]""",
                ),
            )
            val calls = AtomicInteger()
            val importer = BackupImporter(
                database,
                tocBackfillScope = scope,
                tocFetcher = { _, _ ->
                    calls.incrementAndGet()
                    listOf(Chapter(0, "第1章", "https://example.com/book/1/0"))
                },
            )
            importer.import(archive)
            runBlocking { importer.awaitTocBackfill() }

            assertEquals("导入应自动排入目录补取", 1, calls.get())
        } finally {
            scope.cancel()
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun `toc backfill skips cached and local books and awaits multiple imports`() {
        val directory = Files.createTempDirectory("legado-backup-toc-filter")
        val database = Database(directory.resolve("legado.sqlite").toString())
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            database.initialize("password-for-test")
            database.saveTocCache(
                "https://example.com/",
                "https://example.com/book/cached",
                listOf(Chapter(0, "已缓存章节", "https://example.com/book/cached/0")),
            )
            val archive1 = directory.resolve("backup1.zip")
            writeArchive(
                archive1,
                mapOf(
                    "bookshelf.json" to """[
                        {"name":"已有目录","bookUrl":"https://example.com/book/cached","origin":"https://example.com/","tocUrl":"https://example.com/book/cached"},
                        {"name":"本地书","bookUrl":"local://book-1","origin":"loc_book","tocUrl":"local://book-1"},
                        {"name":"本地前缀书","bookUrl":"local://book-2","origin":"https://example.com/","tocUrl":"local://book-2"},
                        {"name":"待补1","bookUrl":"https://example.com/book/new-1","origin":"https://example.com/","tocUrl":"https://example.com/book/new-1"}
                    ]""",
                ),
            )
            val archive2 = directory.resolve("backup2.zip")
            writeArchive(
                archive2,
                mapOf(
                    "bookshelf.json" to """[
                        {"name":"待补2","bookUrl":"https://example.com/book/new-2","origin":"https://example.com/","tocUrl":"https://example.com/book/new-2"}
                    ]""",
                ),
            )
            val fetchedUrls = java.util.Collections.synchronizedList(mutableListOf<String>())
            val importer = BackupImporter(
                database,
                tocBackfillScope = scope,
                tocFetcher = { _, bookUrl ->
                    if (bookUrl.endsWith("new-1")) Thread.sleep(150)
                    fetchedUrls.add(bookUrl)
                    listOf(Chapter(0, "第1章", "$bookUrl/0"))
                },
            )
            importer.import(archive1)
            importer.import(archive2)
            runBlocking { importer.awaitTocBackfill() }

            assertEquals(
                setOf("https://example.com/book/new-1", "https://example.com/book/new-2"),
                fetchedUrls.toSet(),
            )
        } finally {
            scope.cancel()
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun `shelf items expose coverUrl after backup import`() {
        val directory = Files.createTempDirectory("legado-backup-coverurl")
        val database = Database(directory.resolve("legado.sqlite").toString())
        try {
            database.initialize("password-for-test")
            val archive = directory.resolve("backup.zip")
            writeArchive(
                archive,
                mapOf(
                    "bookshelf.json" to
                        """[{"name":"十日终焉","bookUrl":"https://example.com/book/1","origin":"https://example.com/","tocUrl":"https://example.com/book/1","coverUrl":"https://cdn.example.com/cover.jpg"}]""",
                ),
            )
            BackupImporter(database).import(archive)

            val item = database.listBookshelf().single()
            assertEquals(
                "备份导入的封面 URL 必须透出给前端做回退加载",
                "https://cdn.example.com/cover.jpg",
                item.coverUrl,
            )
            // 无 coverCache 时不会补抓，因此 key 必然为空。
            assertEquals(null, item.coverKey)
        } finally {
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    /**
     * 回归：提供 [CoverCache] 时必须把封面抓成本地副本并回写 `cover_key`，
     * 使封面不依赖外部图床（图床挂掉/离线阅读仍可显示）。
     */
    @Test
    fun `backfills cover cache and writes cover key when cover cache is provided`() {
        val directory = Files.createTempDirectory("legado-backup-coverbackfill")
        val database = Database(directory.resolve("legado.sqlite").toString())
        try {
            database.initialize("password-for-test")
            val coverBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 1, 2, 3, 4)
            val coverCache = CoverCache(
                directory.resolve("covers"),
                fetcher = { "image/png" to coverBytes },
            )
            val archive = directory.resolve("backup.zip")
            writeArchive(
                archive,
                mapOf(
                    "bookshelf.json" to
                        """[{"name":"十日终焉","bookUrl":"https://example.com/book/1","origin":"https://example.com/","tocUrl":"https://example.com/book/1","coverUrl":"https://cdn.example.com/cover.jpg"}]""",
                ),
            )
            BackupImporter(database, coverCache).import(archive)

            val item = database.listBookshelf().single()
            assertNotNull("应回写 cover_key", item.coverKey)
            assertTrue(
                "cover_key 应为 64 位 sha256 hex，实际：${item.coverKey}",
                item.coverKey!!.matches(Regex("[0-9a-f]{64}")),
            )
            // 缓存文件必须真实落盘，且封面接口能取到。
            assertNotNull("封面文件应已落盘", coverCache.file(item.coverKey!!))
            assertEquals("image/png", database.coverContentType(item.coverKey!!))
        } finally {
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    /**
     * 回归：封面抓取失败绝不能影响导入本身（图床 404/超时是常态）。
     */
    @Test
    fun `cover fetch failure does not break the import`() {
        val directory = Files.createTempDirectory("legado-backup-coverfail")
        val database = Database(directory.resolve("legado.sqlite").toString())
        try {
            database.initialize("password-for-test")
            val coverCache = CoverCache(
                directory.resolve("covers"),
                fetcher = { throw IllegalStateException("图床 404") },
            )
            val archive = directory.resolve("backup.zip")
            writeArchive(
                archive,
                mapOf(
                    "bookshelf.json" to
                        """[{"name":"十日终焉","bookUrl":"https://example.com/book/1","origin":"https://example.com/","tocUrl":"https://example.com/book/1","coverUrl":"https://cdn.example.com/broken.jpg"}]""",
                ),
            )
            val summary = BackupImporter(database, coverCache).import(archive)

            assertEquals("导入本身必须成功", 1, summary.books)
            val item = database.listBookshelf().single()
            assertEquals("抓取失败时 cover_key 保持为空", null, item.coverKey)
            assertEquals(
                "仍应保留 coverUrl 供前端直连回退",
                "https://cdn.example.com/broken.jpg",
                item.coverUrl,
            )
        } finally {
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun `keeps newer reading progress instead of the older backup value`() {
        val directory = Files.createTempDirectory("legado-backup-progress")
        val database = Database(directory.resolve("legado.sqlite").toString())
        try {
            database.initialize("password-for-test")
            database.saveProgress(ReadingProgress("https://example.com/", "https://example.com/book/1", "chapter", 900, 0.5))

            val archive = directory.resolve("backup.zip")
            writeArchive(
                archive,
                mapOf(
                    "bookshelf.json" to
                        """[{"name":"十日终焉","bookUrl":"https://example.com/book/1","origin":"https://example.com/","tocUrl":"https://example.com/book/1","durChapterIndex":12,"durChapterTime":1}]""",
                ),
            )

            val summary = BackupImporter(database).import(archive)

            assertEquals(0, summary.progress)
            assertEquals(900, database.getProgress("https://example.com/", "https://example.com/book/1")!!.chapterIndex)
        } finally {
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun `rejects archives without any known backup section`() {
        val directory = Files.createTempDirectory("legado-backup-invalid")
        val database = Database(directory.resolve("legado.sqlite").toString())
        try {
            database.initialize("password-for-test")
            val archive = directory.resolve("random.zip")
            writeArchive(archive, mapOf("notes.txt" to "hello"))

            val error = runCatching { BackupImporter(database).import(archive) }.exceptionOrNull()

            assertTrue("unexpected error: $error", error is IllegalArgumentException)
        } finally {
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    /**
     * 备份包里的**书源分组**（`bookSource.json` 的 `bookSourceGroup`）必须跟着书源一起进来。
     *
     * 备份包里没有「书源分组」这个条目——分组是书源自带的字段；`bookGroup.json` 是**书架**分组。
     * 因此本用例锁定的是「分组字段不被丢掉」，以及「重复导入时分组会更新」。
     */
    @Test
    fun `imports book source groups carried by bookSource json`() {
        val directory = Files.createTempDirectory("legado-backup-source-group")
        val database = Database(directory.resolve("legado.sqlite").toString())
        try {
            database.initialize("password-for-test")
            val archive = directory.resolve("backup2026-07-12-rk3399pro_pcie.zip")
            writeArchive(
                archive,
                mapOf(
                    "bookSource.json" to
                        """[
                            {"bookSourceUrl":"大灰狼融合VIP5.0","bookSourceName":"🍅大灰狼聚合5.5.22(vip完全版)","bookSourceGroup":"大灰狼聚合","enabled":true},
                            {"bookSourceUrl":"https://plain.example/","bookSourceName":"无分组书源","enabled":true}
                        ]""",
                ),
            )

            val summary = BackupImporter(database).import(archive)

            assertEquals(2, summary.sources)
            assertEquals("书源分组随书源一起导入，提示里要如实报出个数", 1, summary.sourceGroups)
            val sources = database.listSources(null)
            assertEquals("大灰狼聚合", sources.first { it.name.startsWith("🍅") }.group)
            assertNull("没有分组字段的书源不应被凭空塞进某个分组", sources.first { it.name == "无分组书源" }.group)
            assertEquals(listOf("大灰狼聚合"), database.listSourceGroups().map { it.name })
            assertEquals("按分组能直接搜到这些书源", 1, database.listSearchSourceRecords(null, "大灰狼聚合").size)

            // 再导一次（分组改名）：upsert 必须更新分组，而不是只有首次插入才生效
            val renamed = directory.resolve("backup-renamed.zip")
            writeArchive(
                renamed,
                mapOf(
                    "bookSource.json" to
                        """[{"bookSourceUrl":"大灰狼融合VIP5.0","bookSourceName":"🍅大灰狼聚合5.5.22(vip完全版)","bookSourceGroup":"聚合源","enabled":true}]""",
                ),
            )
            BackupImporter(database).import(renamed)
            assertEquals(listOf("聚合源"), database.listSourceGroups().map { it.name })
        } finally {
            database.close()
            directory.toFile().deleteRecursively()
        }
    }

    private fun writeArchive(target: Path, sections: Map<String, String>) {
        ZipOutputStream(Files.newOutputStream(target)).use { zip ->
            sections.forEach { (name, body) ->
                zip.putNextEntry(ZipEntry(name))
                zip.write(body.toByteArray(Charsets.UTF_8))
                zip.closeEntry()
            }
        }
    }
}

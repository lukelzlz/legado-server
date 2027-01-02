package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.sql.DriverManager
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.Future

class DatabaseTest {
    @Test
    fun `saves and reads chapter scroll position`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            database.saveProgress(ReadingProgress("source", "book", "chapter", 3, 0.42))

            val progress = database.getProgress("source", "book")!!
            assertEquals(3, progress.chapterIndex)
            assertEquals(0.42, progress.scrollPosition, 0.0001)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `migrates existing reading progress with a zero scroll position`() {
        val path = temporaryDatabase()
        try {
            DriverManager.getConnection("jdbc:sqlite:$path").use { database ->
                database.createStatement().use { statement ->
                    statement.executeUpdate("create table reading_progress (source_id text not null, book_url text not null, chapter_url text not null, chapter_index integer not null, updated_at integer not null, primary key (source_id, book_url))")
                    statement.executeUpdate("insert into reading_progress values ('source', 'book', 'chapter', 2, 1)")
                }
            }

            val database = Database(path)
            database.initialize("password-for-test")

            assertEquals(0.0, database.getProgress("source", "book")!!.scrollPosition, 0.0)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `removing shelf item clears its progress and returns an orphaned cover`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            val book = BookshelfWriteRequest("source", "book", "书名", "作者", "toc", "cover")
            database.saveBookshelf(book, CachedCover("a".repeat(64), "image/jpeg"))
            database.saveProgress(ReadingProgress("source", "book", "chapter", 3, .42))
            assertEquals(1, database.listBookshelf().size)
            assertEquals("a".repeat(64), database.removeBookshelf("source", "book"))
            assertEquals(0, database.listBookshelf().size)
            assertEquals(null, database.getProgress("source", "book"))
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `alternate sources persist on save and update on switch`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            val alt1 = SearchResult("alt-source-1", "测试书", "测试作者", "https://alt1.com/book")
            val alt2 = SearchResult("alt-source-2", "测试书", "测试作者", "https://alt2.com/book")
            val book = BookshelfWriteRequest("main-source", "https://main.com/book", "测试书", "测试作者", "toc", alternateSources = listOf(alt1, alt2))
            database.saveBookshelf(book, null)

            val shelf = database.listBookshelf().single()
            assertEquals(2, shelf.alternateSources.size)
            assertEquals("alt-source-1", shelf.alternateSources[0].sourceId)
            assertEquals("alt-source-2", shelf.alternateSources[1].sourceId)

            // Switch source to alt1
            val switched = database.switchBookshelf("main-source", "https://main.com/book", BookshelfWriteRequest("alt-source-1", "https://alt1.com/book", "测试书", "测试作者", "toc"), null).first
            assertEquals("alt-source-1", switched.sourceId)
            val altSourceIds = switched.alternateSources.map { it.sourceId }
            assertTrue(altSourceIds.contains("main-source"))
            assertTrue(altSourceIds.contains("alt-source-2"))
            org.junit.Assert.assertFalse(altSourceIds.contains("alt-source-1"))
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `shelf completion state persists and old shelves migrate as unread`() {
        val path = temporaryDatabase()
        try {
            DriverManager.getConnection("jdbc:sqlite:$path").use { database ->
                database.createStatement().use { statement ->
                    statement.executeUpdate("create table book_shelf (source_id text not null, book_url text not null, name text not null, author text, toc_url text not null, cover_url text, cover_key text, last_read_at integer not null, primary key (source_id, book_url))")
                    statement.executeUpdate("insert into book_shelf values ('old', 'book', '旧书', null, 'toc', null, null, 1)")
                }
            }
            val database = Database(path); database.initialize("password-for-test")
            assertEquals(false, database.listBookshelf().single().completed)

            database.saveBookshelf(BookshelfWriteRequest("source", "book", "新书", tocUrl = "toc"), null)
            assertEquals(true, database.setBookshelfCompleted("source", "book", true)!!.completed)
            assertEquals(true, database.listBookshelf().first { it.sourceId == "source" }.completed)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `batch import deduplicates source URLs and overwrites existing sources`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            val first = """{"bookSourceUrl":"https://source.example","bookSourceName":"初版"}"""
            val replacement = """{"bookSourceUrl":"https://source.example","bookSourceName":"更新版"}"""

            val initial = database.importSources(listOf(first, replacement))
            assertEquals(1, initial.imported)
            assertEquals(1, initial.skipped)
            assertEquals("更新版", database.listSources(null).single().name)

            val update = database.importSources(listOf(first))
            assertEquals(0, update.imported)
            assertEquals(1, update.updated)
            assertEquals("初版", database.listSources(null).single().name)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `search source records load enabled sources in one filtered query`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            database.importSources(listOf(
                """{"bookSourceUrl":"https://enabled.example","bookSourceName":"可用"}""",
                """{"bookSourceUrl":"https://disabled.example","bookSourceName":"停用","enabled":false}""",
            ))

            assertEquals(listOf("https://enabled.example"), database.listSearchSourceRecords(null).map { it.id })
            assertEquals(listOf("https://enabled.example"), database.listSearchSourceRecords(listOf("https://enabled.example")).map { it.id })
            assertEquals(0, database.listSearchSourceRecords(listOf("https://disabled.example")).size)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `subscription records preserve failure state and can be removed`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            val subscription = database.saveSubscription(SubscriptionWriteRequest("https://example.com/sources.json"))
            database.recordSubscriptionFailure(subscription.id, "网络超时")
            assertEquals("网络超时", database.listSubscriptions().single().lastError)
            assertEquals(true, database.deleteSubscription(subscription.id))
            assertEquals(0, database.listSubscriptions().size)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `initialization enables WAL mode`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            DriverManager.getConnection("jdbc:sqlite:$path").use { conn ->
                val mode = conn.createStatement().use { statement -> statement.executeQuery("pragma journal_mode").use { result -> result.next(); result.getString(1) } }
                assertEquals("wal", mode.lowercase())
            }
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `book content cache is served and removed with its shelf item`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            val book = BookshelfWriteRequest("source", "book", "书名", "作者", "toc")
            database.saveBookshelf(book, null)
            database.beginBookCache("source", "book", 1)
            val cacheResult: Unit = database.cacheBookContent("source", "book", "chapter", ChapterContent("第一章", "已缓存正文"))
            assertEquals(Unit, cacheResult)
            database.finishBookCache("source", "book")

            assertEquals("已缓存正文", database.cachedContent("source", "book", "chapter")!!.content)
            assertEquals("ready", database.listBookshelf().single().cacheState)
            assertEquals(1, database.listBookshelf().single().cachedChapters)
            database.removeBookshelf("source", "book")
            assertEquals(null, database.cachedContent("source", "book", "chapter"))
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `switching a shelf source clears old cached data`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("old", "old-book", "书名", "作者", "old-toc"), null)
            database.saveProgress(ReadingProgress("old", "old-book", "chapter", 2))
            database.cacheBookContent("old", "old-book", "chapter", ChapterContent(content = "旧缓存"))

            val result = database.switchBookshelf("old", "old-book", BookshelfWriteRequest("new", "new-book", "书名", "作者", "new-toc"), null).first

            assertEquals("new", result.sourceId)
            assertEquals("new-book", result.bookUrl)
            assertEquals(null, database.getProgress("old", "old-book"))
            assertEquals(null, database.cachedContent("old", "old-book", "chapter"))
            assertEquals(1, database.listBookshelf().size)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `listSources projects summary fields without loading large payload`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            val largePayload = "{\"bookSourceUrl\":\"https://source.large\",\"bookSourceName\":\"大型书源\",\"bookSourceGroup\":\"精品\",\"customData\":\"" + "X".repeat(20000) + "\"}"
            // 这里要验证的是 listSources 的**投影**（含 source_group 列），因此显式用「备份导入」语义；
            // 普通导入书源文件默认不采用书源自带分组（见 SESSION-033 / SourceGroupTest）。
            database.importSources(listOf(largePayload), applyGroups = true)

            val summaries = database.listSources(null)
            assertEquals(1, summaries.size)
            val summary = summaries.first()
            assertEquals("https://source.large", summary.id)
            assertEquals("大型书源", summary.name)
            assertEquals("https://source.large", summary.url)
            assertEquals("精品", summary.group)
            assertEquals(true, summary.enabled)
            assertEquals(false, summary.isJsSource)
            assertTrue(summary.updatedAt > 0)
            assertEquals(1L, summary.version)

            val filtered = database.listSources("大型")
            assertEquals(1, filtered.size)
            assertEquals("大型书源", filtered.first().name)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `idx_source_name_nocase index exists and supports case-insensitive ordering`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            database.importSources(listOf(
                "{\"bookSourceUrl\":\"https://b.com\",\"bookSourceName\":\"b_book\"}",
                "{\"bookSourceUrl\":\"https://a.com\",\"bookSourceName\":\"A_book\"}",
                "{\"bookSourceUrl\":\"https://c.com\",\"bookSourceName\":\"c_book\"}",
            ))

            val names = database.listSources(null).map { it.name }
            assertEquals(listOf("A_book", "b_book", "c_book"), names)

            DriverManager.getConnection("jdbc:sqlite:$path").use { conn ->
                val indexExists = conn.createStatement().use { st ->
                    st.executeQuery("select 1 from sqlite_master where type='index' and name='idx_source_name_nocase'").use { rs ->
                        rs.next()
                    }
                }
                assertTrue("Index idx_source_name_nocase must exist in schema", indexExists)
            }
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `cachedChapterUrls returns complete set of cached chapter URLs`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            database.cacheBookContent("src-1", "book-1", "https://src.com/c1", ChapterContent("第1章", "内容1"))
            database.cacheBookContent("src-1", "book-1", "https://src.com/c2", ChapterContent("第2章", "内容2"))
            database.cacheBookContent("src-1", "book-1", "https://src.com/c3", ChapterContent("第3章", "内容3"))
            database.cacheBookContent("src-1", "book-2", "https://src.com/other-c1", ChapterContent("第1章", "内容A"))

            val cached = database.cachedChapterUrls("src-1", "book-1")
            assertEquals(setOf("https://src.com/c1", "https://src.com/c2", "https://src.com/c3"), cached)

            val empty = database.cachedChapterUrls("src-1", "book-non-existent")
            assertEquals(emptySet<String>(), empty)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `updateBookCacheProgress updates cached count without modifying other state`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            val book = BookshelfWriteRequest("src-1", "book-1", "书名", "作者", "toc")
            database.saveBookshelf(book, null)
            database.beginBookCache("src-1", "book-1", 100)

            val initialShelf = database.listBookshelf().single()
            assertEquals("caching", initialShelf.cacheState)
            assertEquals(0, initialShelf.cachedChapters)
            assertEquals(100, initialShelf.totalChapters)

            database.updateBookCacheProgress("src-1", "book-1", 45)

            val updatedShelf = database.listBookshelf().single()
            assertEquals("caching", updatedShelf.cacheState)
            assertEquals(45, updatedShelf.cachedChapters)
            assertEquals(100, updatedShelf.totalChapters)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `finishBookCache preserves previously known chapter total`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            val book = BookshelfWriteRequest("src-1", "book-1", "书名", "作者", "toc")
            database.saveBookshelf(book, null)
            database.beginBookCache("src-1", "book-1", 144)
            database.cacheBookContent("src-1", "book-1", "c1", ChapterContent("第1章", "内容"))
            database.finishBookCache("src-1", "book-1", "1 章未缓存")

            val failed = database.listBookshelf().single()
            assertEquals("failed", failed.cacheState)
            assertEquals(1, failed.cachedChapters)
            // Total must not be clobbered by the partially cached count.
            assertEquals(144, failed.totalChapters)

            database.finishBookCache("src-1", "book-1")
            val ready = database.listBookshelf().single()
            assertEquals("ready", ready.cacheState)
            assertEquals(144, ready.totalChapters)
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `concurrent multi-threaded read and write connection pooling`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            database.importSources((1..20).map { "{\"bookSourceUrl\":\"https://src$it.com\",\"bookSourceName\":\"书源$it\"}" })
            database.saveBookshelf(BookshelfWriteRequest("https://src1.com", "https://book1.com", "并发测试", "作者", "toc"), null)

            val executor = Executors.newFixedThreadPool(16)
            try {
                val tasks = mutableListOf<Future<Boolean>>()
                repeat(100) { i ->
                    tasks.add(executor.submit(Callable {
                        if (i % 3 == 0) {
                            database.saveProgress(ReadingProgress("https://src1.com", "https://book1.com", "https://c/$i", i, 0.1 * (i % 10)))
                        } else if (i % 3 == 1) {
                            val list = database.listSources(null)
                            assertEquals(20, list.size)
                        } else {
                            val shelf = database.listBookshelf()
                            assertEquals(1, shelf.size)
                        }
                        true
                    }))
                }

                for (task in tasks) {
                    assertTrue(task.get())
                }
            } finally {
                executor.shutdown()
            }
            database.close()
        } finally { Files.deleteIfExists(java.nio.file.Path.of(path)) }
    }

    @Test
    fun `database close releases write connection and pooled read connections`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.listSources(null)
            database.saveBookshelf(BookshelfWriteRequest("s", "b", "n", "a", "t"), null)

            database.close()

            val error = runCatching { database.listSources(null) }.exceptionOrNull()
            assertNotNull(error)
            assertTrue(error is IllegalStateException)
            assertTrue(error?.message?.contains("closed") == true)
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `updateBookshelfInfo updates book kind and intro`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("src-1", "https://b1", "旧书名", "旧作者", "https://b1/toc"), null)

            val updated = database.updateBookshelfInfo(
                BookshelfInfoUpdateRequest(
                    sourceId = "src-1",
                    bookUrl = "https://b1",
                    name = "旧书名",
                    bookKind = "comic",
                    intro = "新的简介",
                ),
                null,
            )

            assertNotNull(updated)
            assertEquals("comic", updated!!.bookKind)
            assertEquals("新的简介", updated.intro)
            val shelfItem = database.listBookshelf().single()
            assertEquals("comic", shelfItem.bookKind)
            assertEquals("新的简介", shelfItem.intro)

            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `updateBookshelfInfo updates name author and cover`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("src-1", "https://b1", "旧书名", "旧作者", "https://b1/toc"), CachedCover("cover-old", "image/jpeg"))

            val updated = database.updateBookshelfInfo(
                BookshelfInfoUpdateRequest("src-1", "https://b1", "新书名", "新作者", "https://example.com/new.jpg"),
                CachedCover("cover-new", "image/png")
            )

            assertNotNull(updated)
            assertEquals("新书名", updated!!.name)
            assertEquals("新作者", updated.author)
            assertEquals("cover-new", updated.coverKey)

            val shelfItem = database.listBookshelf().single()
            assertEquals("新书名", shelfItem.name)
            assertEquals("新作者", shelfItem.author)
            assertEquals("cover-new", shelfItem.coverKey)

            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `updateBookshelfInfo updates book with null initial cover`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("src-1", "https://b1", "未命名书籍", "会说话的肘子", "https://b1/toc"), null)

            val updated = database.updateBookshelfInfo(
                BookshelfInfoUpdateRequest("src-1", "https://b1", "我是大玩家", "会说话的肘子", "https://example.com/new.jpg"),
                CachedCover("cover-new", "image/png")
            )

            assertNotNull(updated)
            assertEquals("我是大玩家", updated!!.name)
            assertEquals("会说话的肘子", updated.author)
            assertEquals("cover-new", updated.coverKey)

            val shelfItem = database.listBookshelf().single()
            assertEquals("我是大玩家", shelfItem.name)
            assertEquals("cover-new", shelfItem.coverKey)

            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `updateBookshelfInfo updates alternateSources`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(
                BookshelfWriteRequest("loc_book", "local://book-1", "本地小说", null, "local://book-1/toc"),
                null
            )

            val altSources = listOf(
                SearchResult("source-a", "本地小说", "知名作者", "https://a.com/b1", "https://a.com/cover.jpg", "小说简介")
            )
            val updated = database.updateBookshelfInfo(
                BookshelfInfoUpdateRequest(
                    sourceId = "loc_book",
                    bookUrl = "local://book-1",
                    name = "本地小说",
                    author = "知名作者",
                    coverUrl = "https://a.com/cover.jpg",
                    alternateSources = altSources
                ),
                CachedCover("cover-cached", "image/jpeg")
            )

            assertNotNull(updated)
            assertEquals("知名作者", updated!!.author)
            assertEquals("cover-cached", updated.coverKey)
            assertEquals(1, updated.alternateSources.size)
            assertEquals("source-a", updated.alternateSources.first().sourceId)

            val fromDb = database.listBookshelf().single()
            assertEquals("知名作者", fromDb.author)
            assertEquals("cover-cached", fromDb.coverKey)
            assertEquals(1, fromDb.alternateSources.size)
            assertEquals("https://a.com/b1", fromDb.alternateSources.first().bookUrl)

            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `updateBookshelfCover updates cover key and cover cache record`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            val book = BookshelfWriteRequest("src-1", "https://b1", "未命名书籍", "会说话的肘子", "https://b1/toc")
            val saved = database.saveBookshelf(book, null)
            assertNull(saved.coverKey)

            val coverKey = "b".repeat(64)
            val updated = database.updateBookshelfCover("src-1", "https://b1", coverKey, "image/png")
            assertTrue(updated)

            val shelfItem = database.listBookshelf().single()
            assertEquals(coverKey, shelfItem.coverKey)
            assertEquals("image/png", database.coverContentType(coverKey))

            val missingUpdate = database.updateBookshelfCover("src-1", "https://non-existent", coverKey)
            org.junit.Assert.assertFalse(missingUpdate)

            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `book groups CRUD sorting and book assignment`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            val g1 = database.createBookGroup("修仙")
            val g2 = database.createBookGroup("科幻")
            assertEquals("修仙", g1.name)
            assertEquals("科幻", g2.name)

            val book1 = BookshelfWriteRequest("s1", "https://b1", "凡人修仙", "忘语", "https://b1/toc", groupName = "修仙")
            val book2 = BookshelfWriteRequest("s1", "https://b2", "三体", "刘慈欣", "https://b2/toc", groupName = "科幻")
            val book3 = BookshelfWriteRequest("s1", "https://b3", "星门", "老鹰", "https://b3/toc", groupName = "修仙")
            val book4 = BookshelfWriteRequest("s1", "https://b4", "未分组书", "未知", "https://b4/toc")
            database.saveBookshelf(book1, null)
            database.saveBookshelf(book2, null)
            database.saveBookshelf(book3, null)
            database.saveBookshelf(book4, null)

            val groups = database.listBookGroups()
            assertEquals(2, groups.size)
            val xian = groups.first { it.name == "修仙" }
            val huan = groups.first { it.name == "科幻" }
            assertEquals(2, xian.bookCount)
            assertEquals(1, huan.bookCount)

            // Rename group
            val renamed = database.renameBookGroup("修仙", "仙侠修真")
            assertEquals("仙侠修真", renamed.name)
            assertEquals(2, renamed.bookCount)

            val shelf = database.listBookshelf()
            val b1 = shelf.first { it.bookUrl == "https://b1" }
            assertEquals("仙侠修真", b1.groupName)

            // Update single book group
            database.updateBookGroup("s1", "https://b4", "科幻")
            assertEquals("科幻", database.listBookshelf().first { it.bookUrl == "https://b4" }.groupName)

            // Reorder
            val reordered = database.updateBookGroupsOrder(listOf("科幻", "仙侠修真"))
            assertEquals("科幻", reordered[0].name)
            assertEquals("仙侠修真", reordered[1].name)

            // Update privacy
            assertFalse(database.getBookGroup("仙侠修真")!!.isPrivate)
            val updatedPrivacy = database.updateBookGroupPrivacy("仙侠修真", isPrivate = true)
            assertTrue(updatedPrivacy.isPrivate)
            assertTrue(database.listBookGroups().first { it.name == "仙侠修真" }.isPrivate)

            // Delete group - books move to ungrouped (null)
            database.deleteBookGroup("科幻")
            val afterDeleteShelf = database.listBookshelf()
            assertNull(afterDeleteShelf.first { it.bookUrl == "https://b2" }.groupName)
            assertNull(afterDeleteShelf.first { it.bookUrl == "https://b4" }.groupName)

            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `batch bookshelf operations`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path); database.initialize("password-for-test")
            database.createBookGroup("历史")
            val b1 = BookshelfWriteRequest("s1", "https://b1", "书1", "作1", "https://b1/toc")
            val b2 = BookshelfWriteRequest("s1", "https://b2", "书2", "作2", "https://b2/toc")
            val b3 = BookshelfWriteRequest("s1", "https://b3", "书3", "作3", "https://b3/toc")
            database.saveBookshelf(b1, null)
            database.saveBookshelf(b2, null)
            database.saveBookshelf(b3, null)

            val keys = listOf(BookKeyRequest("s1", "https://b1"), BookKeyRequest("s1", "https://b2"))

            // Batch move group
            val moved = database.batchBookshelfOperation(BookshelfBatchRequest("move_group", keys, targetGroup = "历史"))
            assertEquals(2, moved)
            val shelfAfterMove = database.listBookshelf()
            assertEquals("历史", shelfAfterMove.first { it.bookUrl == "https://b1" }.groupName)
            assertEquals("历史", shelfAfterMove.first { it.bookUrl == "https://b2" }.groupName)
            assertNull(shelfAfterMove.first { it.bookUrl == "https://b3" }.groupName)

            // Batch mark completed
            val marked = database.batchBookshelfOperation(BookshelfBatchRequest("mark_completed", keys, completed = true))
            assertEquals(2, marked)
            val shelfAfterMark = database.listBookshelf()
            assertTrue(shelfAfterMark.first { it.bookUrl == "https://b1" }.completed)
            assertTrue(shelfAfterMark.first { it.bookUrl == "https://b2" }.completed)

            // Batch delete
            val deleted = database.batchBookshelfOperation(BookshelfBatchRequest("delete", listOf(BookKeyRequest("s1", "https://b3"))))
            assertEquals(1, deleted)
            assertEquals(2, database.listBookshelf().size)

            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `shelf exposes the actual title of the current reading chapter`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("s", "https://b", "书", "作", "https://b/toc"), null)
            database.saveTocCache(
                "s", "https://b/toc",
                listOf(
                    Chapter(0, "第1章 开始", "https://b/c1"),
                    Chapter(1, "第2章 继续", "https://b/c2"),
                ),
            )
            database.saveProgress(ReadingProgress("s", "https://b", "https://b/c2", 1, 0.5))

            assertEquals("第2章 继续", database.listBookshelf().single().chapterTitle)
            assertEquals("第2章 继续", database.getShelfBookByUrl("https://b")!!.chapterTitle)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `shelf persists and returns source tags`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(
                BookshelfWriteRequest(
                    "s", "https://b", "书", "作", "https://b/toc",
                    sourceKind = "连载中,7.9分,动漫衍生,穿越,2026-03-13 12:17:02",
                ),
                null,
            )
            val tags = listOf("132万", "连载中", "7.9分", "动漫衍生", "穿越")
            assertTrue(database.saveShelfSourceTags("s", "https://b", tags))
            assertEquals(
                "连载中,7.9分,动漫衍生,穿越,2026-03-13 12:17:02",
                database.getShelfSourceKind("s", "https://b"),
            )

            assertEquals(tags, database.listBookshelf().single().sourceTags)
            assertEquals(tags, database.getShelfBookByUrl("https://b")!!.sourceTags)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `cache count only includes chapters in current TOC and repairs stale rows on startup`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("s", "https://b", "书", "作", "https://b/toc"), null)
            database.saveTocCache(
                "s", "https://b/toc",
                listOf(
                    Chapter(0, "第1章", "https://b/c1"),
                    Chapter(1, "第2章", "https://b/c2"),
                ),
            )
            database.cacheBookContent("s", "https://b", "https://b/c1", ChapterContent("第1章", "正文1"))
            database.cacheBookContent("s", "https://b", "https://b/c2", ChapterContent("第2章", "正文2"))
            // 旧目录残留：不在当前目录索引里的章节必须不计入 cached_chapters。
            database.cacheBookContent("s", "https://b", "https://b/old", ChapterContent("旧章", "旧正文"))
            database.beginBookCache("s", "https://b", 2)
            assertEquals(2, database.listBookshelf().single().cachedChapters)
            database.finishBookCache("s", "https://b")
            assertEquals(2, database.listBookshelf().single().cachedChapters)
            database.close()

            // 人工制造历史错误计数与状态，再重新 initialize 模拟线上重启修复。
            DriverManager.getConnection("jdbc:sqlite:$path").use { conn ->
                conn.createStatement().use { stmt ->
                    stmt.executeUpdate("update book_cache_status set cached_chapters=3, state='ready' where source_id='s' and book_url='https://b'")
                }
            }
            val reopened = Database(path)
            reopened.initialize("password-for-test")
            val item = reopened.listBookshelf().single()
            assertEquals(2, item.totalChapters)
            assertEquals(2, item.cachedChapters)
            assertNull(reopened.cachedContent("s", "https://b", "https://b/old"))
            reopened.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `saving a changed TOC recalculates cached chapter count`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("s", "https://b", "书", "作", "https://b/toc"), null)
            database.saveTocCache(
                "s", "https://b/toc",
                listOf(
                    Chapter(0, "第1章", "https://b/c1"),
                    Chapter(1, "第2章", "https://b/c2"),
                ),
            )
            database.cacheBookContent("s", "https://b", "https://b/c1", ChapterContent("第1章", "正文1"))
            database.cacheBookContent("s", "https://b", "https://b/c2", ChapterContent("第2章", "正文2"))
            database.beginBookCache("s", "https://b", 2)
            database.finishBookCache("s", "https://b")
            assertEquals("ready", database.listBookshelf().single().cacheState)

            // 目录更新：c1 已不在新目录中，只剩 c2 命中；不能继续显示 2 或超过 2。
            database.saveTocCache(
                "s", "https://b/toc",
                listOf(
                    Chapter(0, "第2章", "https://b/c2"),
                    Chapter(1, "第3章", "https://b/c3"),
                ),
            )
            val item = database.listBookshelf().single()
            assertEquals(1, item.cachedChapters)
            assertEquals("failed", item.cacheState)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `shelf total chapter count falls back to current TOC when cache status has no total`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("s", "https://b", "书", "作", "https://b/toc"), null)
            database.saveTocCache(
                "s", "https://b/toc",
                listOf(
                    Chapter(0, "第1章", "https://b/c1"),
                    Chapter(1, "第2章", "https://b/c2"),
                    Chapter(2, "第3章", "https://b/c3"),
                ),
            )
            database.saveProgress(ReadingProgress("s", "https://b", "https://b/c2", 1, 0.0))

            // 备份导入的书只有目录和阅读进度，可能没有 book_cache_status / last_chapter_total。
            val item = database.listBookshelf().single()
            assertEquals(3, item.totalChapters)
            assertEquals(1, item.chapterIndex)
            assertEquals(0, item.cachedChapters)
            assertEquals(3, database.getShelfBookByUrl("https://b")!!.totalChapters)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `saving an expanded TOC marks a ready novel incomplete for auto cache`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("s", "https://b", "书", "作", "https://b/toc"), null)
            database.saveTocCache(
                "s", "https://b/toc",
                listOf(
                    Chapter(0, "第1章", "https://b/c1"),
                    Chapter(1, "第2章", "https://b/c2"),
                ),
            )
            database.cacheBookContent("s", "https://b", "https://b/c1", ChapterContent("第1章", "正文1"))
            database.cacheBookContent("s", "https://b", "https://b/c2", ChapterContent("第2章", "正文2"))
            database.beginBookCache("s", "https://b", 2)
            database.finishBookCache("s", "https://b")
            assertEquals("ready", database.listBookshelf().single().cacheState)

            // 00:00 刷新目录新增第 3 章：total 必须跟着目录走，ready 要变成待缓存。
            database.saveTocCache(
                "s", "https://b/toc",
                listOf(
                    Chapter(0, "第1章", "https://b/c1"),
                    Chapter(1, "第2章", "https://b/c2"),
                    Chapter(2, "第3章", "https://b/c3"),
                ),
            )
            val item = database.listBookshelf().single()
            assertEquals(3, item.totalChapters)
            assertEquals(2, item.cachedChapters)
            assertEquals("failed", item.cacheState)
            assertTrue(
                "新增目录章后必须重新成为自动缓存候选",
                database.autoCacheNovelCandidates(10).any { it.bookUrl == "https://b" },
            )
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `finishBookCache requireComplete marks incomplete full cache failed`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.saveBookshelf(BookshelfWriteRequest("s", "https://b", "书", "作", "toc"), null)
            database.beginBookCache("s", "https://b", 3)
            database.cacheBookContent("s", "https://b", "https://b/c1", ChapterContent("第1章", "正文1"))
            database.finishBookCache("s", "https://b", requireComplete = true)
            val item = database.listBookshelf().single()
            assertEquals("failed", item.cacheState)
            assertEquals(3, item.totalChapters)
            assertEquals(1, item.cachedChapters)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `fetchBookDetails prefers stored Android source kind over detail tags`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            val sourceId = "https://source.example"
            database.importSources(
                listOf(
                    """{
                        "bookSourceUrl":"$sourceId",
                        "bookSourceName":"测试源",
                        "ruleBookInfo":{
                            "init":"$.data",
                            "name":"$.name",
                            "wordCount":"$.word_number",
                            "tags":"$.tags",
                            "status":"$.status",
                            "score":"$.score"
                        }
                    }""",
                ),
            )
            val storedKind = "连载中,7.9分,动漫衍生,穿越,2026-03-13 12:17:02"
            database.saveBookshelf(
                BookshelfWriteRequest(
                    sourceId, "https://source.example/book/1", "测试书", "作者", "https://source.example/book/1",
                    sourceKind = storedKind,
                ),
                null,
            )
            val runner = RuleRunner { url ->
                if (url == "https://source.example/book/1") {
                    """{"data":{"name":"测试书","word_number":"140万","tags":"动漫衍生","status":"连载中","score":"8.5"}}"""
                } else error("unexpected URL: $url")
            }

            val details = fetchBookDetails(database, runner, sourceId, "https://source.example/book/1")!!
            assertEquals(
                listOf("140万", "连载中", "7.9分", "动漫衍生", "穿越", "2026-03-13 12:17:02"),
                details.tags,
            )
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    @Test
    fun `saving empty toc preserves positive total chapters in cache status`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            val sourceId = "https://source.example"
            val bookUrl = "https://source.example/book/empty-toc"
            database.saveBookshelf(BookshelfWriteRequest(sourceId, bookUrl, "测试书", "作者", "$bookUrl/toc"), null)
            database.beginBookCache(sourceId, bookUrl, 12)

            // 模拟目录抓取返回空列表（章节索引为 0 行）：不得将已有正数 total_chapters 清零。
            database.saveTocCache(sourceId, "$bookUrl/toc", emptyList())

            assertEquals(12, database.listBookshelf().single().totalChapters)
            database.close()
        } finally {
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }

    private fun temporaryDatabase(): String = Files.createTempFile("legado-server-test", ".sqlite").toString()
}


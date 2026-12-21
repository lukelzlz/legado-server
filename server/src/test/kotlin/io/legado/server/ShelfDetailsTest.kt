package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path

/**
 * 书架简介缓存（`book_shelf.details`）：
 * 只对已在书架里的书生效；写入失败由调用方静默降级（见 `Routes.kt` 的 runCatching）。
 */
class ShelfDetailsTest {

    private fun temporaryDatabase(): String {
        val path = Files.createTempFile("legado-details-test", ".sqlite").toAbsolutePath().toString()
        Files.deleteIfExists(Path.of(path))
        return path
    }

    private fun addBook(database: Database) {
        database.saveBookshelf(
            BookshelfWriteRequest(
                sourceId = "src-1",
                bookUrl = "https://example.com/book/1",
                name = "测试书",
                tocUrl = "https://example.com/toc/1",
            ),
            null,
        )
    }

    @Test
    fun `saves details for a book on the shelf`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            addBook(database)

            assertTrue(database.saveShelfDetails("src-1", "https://example.com/book/1", "一段书籍简介"))

            val item = database.getShelfBookByUrl("https://example.com/book/1")
            assertNotNull(item)
            assertEquals("一段书籍简介", item!!.intro)
            database.close()
        } finally {
            Files.deleteIfExists(Path.of(path))
        }
    }

    @Test
    fun `does not write details for a book outside the shelf`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")

            assertFalse(database.saveShelfDetails("src-1", "https://example.com/not-on-shelf", "不该被保存"))

            assertEquals(0, database.listBookshelf().size)
            database.close()
        } finally {
            Files.deleteIfExists(Path.of(path))
        }
    }

    @Test
    fun `truncates details by code point without splitting surrogate pairs`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            addBook(database)

            // 8001 个 emoji（每个占 2 个 UTF-16 Char），截断后应是 8000 个完整 emoji
            val emoji = "\uD83D\uDE00"
            val longText = emoji.repeat(8001)
            assertTrue(database.saveShelfDetails("src-1", "https://example.com/book/1", longText))

            val stored = database.getShelfBookByUrl("https://example.com/book/1")!!.intro!!
            assertEquals(8000, stored.codePointCount(0, stored.length))
            assertFalse("不能留下半个代理对", stored.last().isHighSurrogate())
            assertFalse("不能以半个代理对开头出现孤立低代理", stored.first().isLowSurrogate())
            database.close()
        } finally {
            Files.deleteIfExists(Path.of(path))
        }
    }
}

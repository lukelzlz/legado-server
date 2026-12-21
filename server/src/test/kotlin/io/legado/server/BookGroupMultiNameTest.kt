package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path

/**
 * 多分组 `book_shelf.group_name`（英文逗号拼接）在分组统计、重命名、删除时的处理：
 * 统计要拆开算；重命名要替换对应项并去重；删除要剔除对应项，空了才置 null。
 */
class BookGroupMultiNameTest {

    private fun temporaryDatabase(): String {
        val path = Files.createTempFile("legado-group-multi-test", ".sqlite").toAbsolutePath().toString()
        Files.deleteIfExists(Path.of(path))
        return path
    }

    private fun addBook(database: Database, url: String, groupName: String?) {
        database.saveBookshelf(
            BookshelfWriteRequest(
                sourceId = "src-1",
                bookUrl = url,
                name = url,
                tocUrl = "$url/toc",
                groupName = groupName,
            ),
            null,
        )
    }

    @Test
    fun `counts books across comma separated groups`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.createBookGroup("科幻")
            database.createBookGroup("历史")
            addBook(database, "https://b1", "科幻,历史")
            addBook(database, "https://b2", "历史")
            addBook(database, "https://b3", "科幻")

            val counts = database.listBookGroups().associate { it.name to it.bookCount }
            assertEquals(2, counts["科幻"])
            assertEquals(2, counts["历史"])
            assertEquals(2, database.getBookGroup("历史")!!.bookCount)
            assertEquals(2, database.getBookGroup("科幻")!!.bookCount)
            database.close()
        } finally {
            Files.deleteIfExists(Path.of(path))
        }
    }

    @Test
    fun `rename replaces the item inside comma separated groups and dedupes`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.createBookGroup("旧")
            addBook(database, "https://b1", "旧,新名")
            addBook(database, "https://b2", "旧")
            addBook(database, "https://b3", "保留,旧")

            database.renameBookGroup("旧", "新名")

            val shelf = database.listBookshelf().associateBy { it.bookUrl }
            assertEquals("新名", shelf["https://b1"]!!.groupName)
            assertEquals("新名", shelf["https://b2"]!!.groupName)
            assertEquals("保留,新名", shelf["https://b3"]!!.groupName)
            assertEquals(3, database.getBookGroup("新名")!!.bookCount)
            database.close()
        } finally {
            Files.deleteIfExists(Path.of(path))
        }
    }

    @Test
    fun `delete removes the item from comma separated groups and nulls empty only`() {
        val path = temporaryDatabase()
        try {
            val database = Database(path)
            database.initialize("password-for-test")
            database.createBookGroup("科幻")
            database.createBookGroup("历史")
            addBook(database, "https://b1", "科幻,历史")
            addBook(database, "https://b2", "历史")

            assertTrue(database.deleteBookGroup("历史"))

            val shelf = database.listBookshelf().associateBy { it.bookUrl }
            assertEquals("科幻", shelf["https://b1"]!!.groupName)
            assertNull(shelf["https://b2"]!!.groupName)
            assertEquals(1, database.listBookGroups().first { it.name == "科幻" }.bookCount)
            database.close()
        } finally {
            Files.deleteIfExists(Path.of(path))
        }
    }
}

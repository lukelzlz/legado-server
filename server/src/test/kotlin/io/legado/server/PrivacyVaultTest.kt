package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class PrivacyVaultTest {

    private fun tempDb(): String = Files.createTempFile("privacy-vault-test-", ".sqlite").toString()

    @Test
    fun `privacy vault hides books from normal shelf and group counts until cleared`() {
        val path = tempDb()
        val database = Database(path)
        try {
            database.initialize("test-pass")
            database.createBookGroup("玄幻")
            database.saveBookshelf(
                BookshelfWriteRequest(
                    sourceId = "https://src.example",
                    bookUrl = "https://src.example/book/1",
                    name = "公开书",
                    tocUrl = "https://src.example/book/1/toc",
                ),
                null,
            )
            database.saveBookshelf(
                BookshelfWriteRequest(
                    sourceId = "https://src.example",
                    bookUrl = "https://src.example/book/2",
                    name = "私密书",
                    tocUrl = "https://src.example/book/2/toc",
                ),
                null,
            )
            database.updateBookGroup("https://src.example", "https://src.example/book/1", "玄幻")
            database.updateBookGroup("https://src.example", "https://src.example/book/2", "玄幻")

            assertFalse(database.hasVaultPassword())
            database.setVaultPassword("123456")
            assertTrue(database.hasVaultPassword())
            assertTrue(database.verifyVaultPassword("123456"))
            assertFalse(database.verifyVaultPassword("000000"))

            val moved = database.setBooksVault(listOf("https://src.example" to "https://src.example/book/2"), true)
            assertEquals(1, moved)

            val normalShelf = database.listBookshelf(includeVault = false)
            assertEquals(listOf("公开书"), normalShelf.map { it.name })
            assertEquals(1, database.listBookGroups().single { it.name == "玄幻" }.bookCount)

            val vaultShelf = database.listVaultBooks()
            assertEquals(listOf("私密书"), vaultShelf.map { it.name })
            assertEquals(1, database.countVaultBooks())

            val restored = database.clearVaultPassword()
            assertEquals(1, restored)
            assertFalse(database.hasVaultPassword())
            assertEquals(2, database.listBookshelf(includeVault = false).size)
        } finally {
            database.close()
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }
}

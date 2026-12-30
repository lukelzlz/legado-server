package io.legado.server

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class AutoCoverBackfillSettingTest {

    private fun tempDb(): String = Files.createTempFile("auto-cover-backfill-test-", ".sqlite").toString()

    @Test
    fun `auto cover backfill setting gates scheduled self-heal while manual force still runs`() {
        val path = tempDb()
        val coverDir = Files.createTempDirectory("cover-setting-test")
        val database = Database(path)
        try {
            database.initialize("test-pass")
            assertTrue(database.isAutoCoverBackfillEnabled())

            val coverCache = CoverCache(coverDir, database)
            val selfHeal = CoverSelfHeal(database, coverCache, enabled = true)

            database.setAutoCoverBackfillEnabled(false)
            assertFalse(database.isAutoCoverBackfillEnabled())

            val scheduled = selfHeal.runOnce(force = false)
            assertFalse("关闭开关后定时巡检应跳过", scheduled.ran)

            val manual = selfHeal.runOnce(force = true)
            assertTrue("手动触发仍应允许运行", manual.ran)
        } finally {
            database.close()
            Files.deleteIfExists(java.nio.file.Path.of(path))
            coverDir.toFile().deleteRecursively()
        }
    }
}

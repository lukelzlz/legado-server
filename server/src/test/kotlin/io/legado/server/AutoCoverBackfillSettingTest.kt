package io.legado.server

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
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

    @Test
    fun `auto refresh intro, toc, and shelf update settings persist and gate background tasks`() = runBlocking {
        val path = tempDb()
        val database = Database(path)
        try {
            database.initialize("test-pass")
            val defaults = database.getAutoTaskSettings()
            assertTrue(defaults.autoCoverBackfill)
            assertTrue(defaults.autoRefreshIntro)
            assertTrue(defaults.autoRefreshToc)
            assertTrue(defaults.autoCheckShelfUpdate)

            val updated = database.updateAutoTaskSettings(
                AutoTaskSettingsPatch(
                    autoRefreshIntro = false,
                    autoRefreshToc = false,
                    autoCheckShelfUpdate = false,
                ),
            )
            assertTrue("局部更新不应影响未传字段", updated.autoCoverBackfill)
            assertFalse(updated.autoRefreshIntro)
            assertFalse(updated.autoRefreshToc)
            assertFalse(updated.autoCheckShelfUpdate)

            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val refreshScheduler = ShelfRefreshScheduler(database, RuleRunner(database), scope)
            val summary = refreshScheduler.runOnce()
            assertEquals(0, summary.total)
            assertEquals(0, summary.introUpdated)
            assertEquals(0, summary.tocUpdated)

            val checker = ShelfUpdateChecker(database, RuleRunner(database), scope)
            val trigger = checker.trigger(force = false)
            assertFalse(trigger.started)
            assertEquals("disabled", trigger.reason)
        } finally {
            database.close()
            Files.deleteIfExists(java.nio.file.Path.of(path))
        }
    }
}

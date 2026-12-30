import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { backupImportNotes } from '../src/backupImportNotes'
import type { BackupImportSummary } from '../src/api'

const here = path.dirname(fileURLToPath(import.meta.url))

// 备份导入结果的提示必须**由摘要数据驱动、只报真实跳过项**。
//
// 背景：旧的过滤规则是「本地图书 + 音频（听书）都跳过」，提示里因此写死了
//   "本地图书 N、音频听书 M"
// 现在音频/漫画都已放行（各自进有声书播放器 / 漫画阅读器），唯一会被跳过的是
// 手机本地图书。若提示还提"音频听书"，用户就会以为自己的听书/漫画又被丢了。

function summaryOf(patch: Partial<BackupImportSummary> & Record<string, unknown> = {}): BackupImportSummary {
  return {
    sources: 0,
    sourcesUpdated: 0,
    rules: 0,
    rulesUpdated: 0,
    books: 3,
    booksUpdated: 0,
    progress: 3,
    ...patch,
  } as BackupImportSummary
}

test('backup import notes - 没有本地图书时不得报告任何跳过', () => {
  const notes = backupImportNotes(summaryOf({ skippedLocal: 0 }))
  assert.equal(notes.skipNote, '', '没有本地图书就不能出现"已跳过"')
  assert.equal(notes.coverNote, '', '封面全部补齐时不该打扰用户')
})

test('backup import notes - 只报告本地图书，绝不提音频/听书', () => {
  const notes = backupImportNotes(summaryOf({ skippedLocal: 14 }))
  assert.match(notes.skipNote, /14/, `跳过条数必须如实出现在提示里：${notes.skipNote}`)
  assert.match(notes.skipNote, /本地图书/, `必须写明跳过原因（手机本地图书）：${notes.skipNote}`)
  for (const forbidden of ['音频', '听书', 'audiobook', 'audio']) {
    assert.equal(
      notes.skipNote.includes(forbidden),
      false,
      `提示里不得再出现「${forbidden}」——听书早已放行，写了会让用户以为又被跳过：${notes.skipNote}`,
    )
  }
})

test('backup import notes - 旧版摘要里的 skippedAudio 字段被彻底忽略', () => {
  // 兼容旧客户端/旧服务端混跑：即便响应里还带着 skippedAudio，也不得影响提示。
  const legacy = summaryOf({ skippedLocal: 0, skippedAudio: 31 } as unknown as Partial<BackupImportSummary>)
  const notes = backupImportNotes(legacy)
  assert.equal(notes.skipNote, '', 'skippedAudio 已废弃，不得再触发"已跳过"提示')
})

test('backup import notes - 封面补抓失败要如实报告张数，并说明已回源重试', () => {
  const notes = backupImportNotes(summaryOf({ coversFetched: 23, coversResourced: 9, coversFailed: 12 }))
  assert.match(notes.coverNote, /12/, `失败张数必须出现：${notes.coverNote}`)
  assert.match(notes.coverNote, /封面/, `必须说明这是封面问题：${notes.coverNote}`)
  assert.match(notes.coverNote, /9/, `回源补上的张数必须出现（用户要求"失效就自动重新请求"）：${notes.coverNote}`)
  assert.match(notes.coverNote, /回源/, `必须说明已经回源重试过：${notes.coverNote}`)
})

test('backup import notes - 书签只报条数（已全量落库，不再有"跳过"一说）', () => {
  // 2026-11-01 起书签**全量落库**（书不在书架也导入，独立的「书签」页能管理它），
  // 所以提示里只剩"导入了多少条"，绝不能再出现"跳过 N 条"。
  const notes = backupImportNotes(summaryOf({ bookmarks: 47 }))
  assert.match(notes.markNote, /47/, `书签条数：${notes.markNote}`)
  assert.equal(notes.markNote.includes('跳过'), false, `不该出现"跳过"：${notes.markNote}`)

  // 旧服务端混跑时可能还带 bookmarksSkipped：必须被彻底忽略
  const legacy = summaryOf({ bookmarks: 47, bookmarksSkipped: 29 } as unknown as Partial<BackupImportSummary>)
  assert.equal(backupImportNotes(legacy).markNote.includes('跳过'), false, '旧字段不得再影响提示')
  assert.equal(backupImportNotes(legacy).markNote.includes('29'), false, '旧字段的数值也不能出现')
})

test('backup import notes - 后台受理封面补抓要如实报告「已受理 N 本」', () => {
  // 封面补抓改成后台异步后，接口返回时 coversFetched/coversFailed 都还是 0，
  // "到底有没有在补"只能靠 coversQueued 说明（用户原话：补上，就弹一下就可以了）。
  const queued = backupImportNotes(summaryOf({ coversQueued: 215 }))
  assert.ok(queued.queuedNote.length > 0, '有书受理时必须弹一句提示')
  assert.match(queued.queuedNote, /215/, `受理本数必须出现：${queued.queuedNote}`)
  assert.equal(queued.queuedNote.includes('backupCoverQueuedNote'), false, '文案不得回退成 key')
  // 后台模式下没有同步结果 ⇒ 不得同时冒出一条"封面失败"的干扰提示
  assert.equal(queued.coverNote, '', '异步模式下不该有同步封面结果提示')

  assert.equal(backupImportNotes(summaryOf({ coversQueued: 0 })).queuedNote, '', '0 本不得出现受理提示')
  assert.equal(backupImportNotes(summaryOf()).queuedNote, '', '字段缺失（旧服务端）不得出现受理提示')
})

test('backup import notes - 导入结果那条 toast 确实插值 queuedNote 且展示时长为 5s', () => {
  // 用户原话：「还有导入备份后的提示显示成功什么的的时间长一些，5s」。
  const pagePath = path.resolve(here, '../src/WebDavSettingsPage.tsx')
  const source = fs.readFileSync(pagePath, 'utf8')

  const start = source.indexOf('const handleImport = async')
  assert.ok(start >= 0, '找不到备份导入调用点 handleImport')
  const end = source.indexOf('const handleImportWebDavBook', start)
  assert.ok(end > start, '找不到 handleImport 的边界')
  const handleImport = source.slice(start, end)

  assert.match(
    handleImport,
    /toast\.success\(\s*`导入完成：[\s\S]*?\$\{markNote\}\$\{skipNote\}\$\{coverNote\}\$\{queuedNote\}`,[\s\S]*?\n\s*5000,/,
    '导入结果 toast 必须包含 ${markNote}${skipNote}${coverNote}${queuedNote} 并显式传 5000ms',
  )

  // 其它 toast 一律不动：文件里除了这一处，不得再出现自定义时长。
  const rest = source.slice(0, start) + source.slice(end)
  assert.equal(/,\s*(?:[1-9]\d{2,}|5000)\)/.test(rest), false, '其它 toast 不得被顺手改时长')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { isRestorableReaderSnapshot, readReaderSnapshot } from '../src/readerSnapshot'

// 回归：开书快照（sessionStorage `legado-open-book-v1`）必须带**非空章节**才能恢复。
//
// 2026-12-08 事故：书源规则坏掉时 /api/books/chapters 返回 200 []，旧版本照样把
// 0 章的书写进快照；刷新后恢复出的 OpenBook.chapters 是空数组，ReaderScreen 里
// `chapter` 恒为 undefined，加载 effect 第一步读 `chapter.url` 直接抛 TypeError，
// 整屏被 ErrorBoundary 兜成「页面渲染遇到异常」。
//
// 这个测试锁三态：正常（有章节）/ 缺 chapters 字段 / chapters 空数组。
// 修复前（parse 成功即恢复）后两种会被误判为可恢复 ⇒ 测试红。

const chapter = (index: number) => ({
  index,
  title: `第 ${index + 1} 章`,
  url: `https://example.com/book/${index}.html`,
})

const book = (chapters: unknown) => ({
  details: { sourceId: 'sfacg', name: '幽灵小姐如是说', author: '温度零点七', tocUrl: 'https://example.com/toc' },
  bookUrl: 'https://example.com/book',
  chapters,
})

test('reader snapshot - 正常快照（有章节）可恢复', () => {
  assert.equal(isRestorableReaderSnapshot({ book: book([chapter(0), chapter(1)]), index: 0 }), true)
})

test('reader snapshot - 缺 chapters 字段不可恢复', () => {
  const snapshot = { book: { details: book([]).details, bookUrl: 'https://example.com/book' }, index: 0 }
  assert.equal(isRestorableReaderSnapshot(snapshot), false, '缺 chapters 的快照恢复后 chapter 是 undefined')
})

test('reader snapshot - chapters 空数组不可恢复（本次事故的快照）', () => {
  assert.equal(
    isRestorableReaderSnapshot({ book: book([]), index: 0 }),
    false,
    '0 章快照恢复后 chapter 恒为 undefined，会再次把阅读器整屏兜成报错页',
  )
})

test('reader snapshot - null / 非对象 / 坏 JSON 都不可恢复', () => {
  assert.equal(isRestorableReaderSnapshot(null), false)
  assert.equal(isRestorableReaderSnapshot('not-a-snapshot'), false)
  assert.equal(readReaderSnapshot('{oops'), null)
  assert.equal(readReaderSnapshot('{"book":null}'), null)
  assert.equal(readReaderSnapshot(JSON.stringify({ book: book([chapter(0)]), index: 3 }))?.index, 3)
})

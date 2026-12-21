/**
 * 开书快照（sessionStorage `legado-open-book-v1`）的解析与恢复判定。
 *
 * 为什么单独成模块：这个判定是 2026-12-08「目录为空整屏崩溃」事故的复发点之一。
 * 修复前只要 `JSON.parse` 成功就恢复快照，0 章的坏快照（旧版本崩溃时写进去的）会
 * 被一路恢复进 `#reader`，`chapter` 恒为 `undefined` ⇒ `chapter.url` 抛 TypeError。
 * 抽出来以后可以单测三态：正常 / 缺 chapters / chapters 空数组。
 */
import type { OpenBook } from './ReaderScreen'

export const READER_STORAGE_KEY = 'legado-open-book-v1'

export type ReaderSnapshot = {
  book: OpenBook
  index: number
  bookmark?: { chapterIndex: number; chapterPos: number; chapterName?: string | null }
}

/**
 * 快照能否安全恢复。
 *
 * 两条硬要求：
 *   1. `book.details` 必须是对象 —— `ReaderScreen` 渲染第一行就是
 *      `currentBook.details.name`，缺 details 的快照恢复后直接 TypeError 整屏报错；
 *      更糟的是此时 `reader` 非空，`main.tsx` 里「快照被拒就清掉」的 effect 会跳过，
 *      坏快照永远清不掉（比 0 章事故更彻底的永久锁死，审查 P2-B）。
 *   2. `book.chapters` 必须是**非空数组** —— 0 章快照恢复出来只会把阅读器带进
 *      `chapter === undefined` 的空态（更早的版本则是整屏 TypeError）。
 *
 * 缺字段、空数组、null、坏 JSON 都视为不可恢复。
 */
export function isRestorableReaderSnapshot(value: unknown): value is ReaderSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const snapshot = value as { book?: unknown }
  if (typeof snapshot.book !== 'object' || snapshot.book === null) return false
  const book = snapshot.book as { chapters?: unknown; details?: unknown }
  if (typeof book.details !== 'object' || book.details === null || Array.isArray(book.details)) return false
  return Array.isArray(book.chapters) && book.chapters.length > 0
}

/** 解析 sessionStorage 里的原始字符串；任何异常/不合格都返回 null。 */
export function readReaderSnapshot(raw: string | null): ReaderSnapshot | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRestorableReaderSnapshot(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 安全写入阅读器开书快照到 `sessionStorage`（不持久化一次性的 `bookmark` 跳转入参）。
 */
export function writeReaderSnapshot(snapshot: { book: OpenBook; index: number }): void {
  if (typeof sessionStorage === 'undefined') return
  if (!isRestorableReaderSnapshot(snapshot)) return
  try {
    sessionStorage.setItem(READER_STORAGE_KEY, JSON.stringify({ book: snapshot.book, index: snapshot.index }))
  } catch {
    // Safari 隐私模式或配额超限时静默忽略，不阻断阅读
  }
}

/**
 * 连续滚动或翻页过程中实时同步更新 `sessionStorage` 快照中的章节与精确进度，
 * 确保任意时刻触发 F5 / 下拉刷新均能精确恢复到刷新前那一行，而不会回退到首次开书章节。
 */
export function updateReaderSnapshotProgress(
  book: OpenBook,
  progress: NonNullable<OpenBook['progress']>,
): void {
  const nextBook: OpenBook = {
    ...book,
    progress,
  }
  writeReaderSnapshot({
    book: nextBook,
    index: progress.chapterIndex,
  })
}

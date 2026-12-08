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
 * 判据只有一条硬要求：`book.chapters` 必须是**非空数组**。缺字段、空数组、null、
 * 坏 JSON 都视为不可恢复；0 章快照恢复出来只会把阅读器带进 `chapter === undefined`
 * 的空态（更早的版本则是整屏 TypeError）。
 */
export function isRestorableReaderSnapshot(value: unknown): value is ReaderSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const snapshot = value as { book?: unknown }
  if (typeof snapshot.book !== 'object' || snapshot.book === null) return false
  const chapters = (snapshot.book as { chapters?: unknown }).chapters
  return Array.isArray(chapters) && chapters.length > 0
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

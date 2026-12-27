import { api } from '../../api'
import { sanitizeImageUrl } from '../../sourceImport'

/** 从「书签」页跳进阅读器时要落到的位置（章序号 + 章内字符偏移；章名用于换源后重新定位）。 */
export type BookmarkJumpTarget = { chapterIndex: number; chapterPos: number; chapterName?: string | null }

/**
 * 解析书架条目应显示的封面地址。
 *
 * 优先用本地缓存副本（`coverKey`，走 `/api/covers/<key>`，无外部依赖且离线可用）；
 * 若没有副本则回退到原始 `coverUrl` 直连。
 */
export function resolveShelfCover(item: { coverKey?: string; coverUrl?: string }): string | null {
  if (item.coverKey) return api.cover(item.coverKey)
  return sanitizeImageUrl(item.coverUrl)
}

/**
 * 从书籍变量（Legado `Book.variable`，一个 JSON 对象字符串）里取出 `custom` 键的值。
 */
export function readCustomVariable(raw?: string): string {
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const v = (parsed as Record<string, unknown>).custom
      return typeof v === 'string' ? v : (v == null ? '' : String(v))
    }
  } catch {
    // 脏 JSON 忽略
  }
  return ''
}

/**
 * 用户点「缓存」之后无论如何都继续轮询的宽限期（毫秒）。
 */
export const CACHE_POLL_GRACE_MS = 30_000

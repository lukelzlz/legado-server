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

/** 书架视图模式（网格 / 列表），持久化至 localStorage。 */
export type ShelfViewMode = 'grid' | 'list'
export const SHELF_VIEW_MODE_STORAGE_KEY = 'legado.shelfViewMode.v1'

export function readShelfViewMode(): ShelfViewMode {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return 'grid'
  }
  try {
    const raw = window.localStorage.getItem(SHELF_VIEW_MODE_STORAGE_KEY)
    return raw === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

export function writeShelfViewMode(mode: ShelfViewMode): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(SHELF_VIEW_MODE_STORAGE_KEY, mode)
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function computeBookProgressPercent(item: {
  completed?: boolean
  chapterIndex?: number
  totalChapters?: number
  lastChapterTotal?: number
  cachedChapters?: number
}): number {
  if (item.completed) return 100
  if (typeof item.chapterIndex !== 'number' || item.chapterIndex < 0) return 0
  const total = Math.max(item.totalChapters || 0, item.lastChapterTotal || 0, item.cachedChapters || 0)
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round(((item.chapterIndex + 1) / total) * 100)))
}

/**
 * 将内部 `sourceId` 格式化为可读的来源域名或名称，避免直接暴露 `s0`/`s1` 或冗长协议前缀。
 */
export function formatSourceLabel(sourceId?: string | null): string {
  if (!sourceId) return ''
  const trimmed = sourceId.trim()
  if (!trimmed || trimmed === 'loc_book') return ''
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const host = new URL(trimmed).hostname.replace(/^www\./i, '')
      return host || trimmed
    } catch {
      return trimmed.replace(/^https?:\/\//i, '').split('/')[0] || trimmed
    }
  }
  // Hide short synthetic test/internal IDs like s0, s1, s2 from card metadata
  if (/^[a-z]\d{1,3}$/i.test(trimmed)) return ''
  return trimmed
}

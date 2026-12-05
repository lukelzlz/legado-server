import { api, type BookDetails, type BookshelfItem, type Chapter } from './api'
import type { OpenBook } from './ReaderScreen'
import { cleanAuthor, cleanTitle } from './searchFilters'

/**
 * 书架条目 → 阅读器 `OpenBook` 的**唯一构造入口**。
 *
 * 书架页（`main.tsx` 的 `openShelfItem`）和发现页「我的书架」条都用它开书：
 * 两边必须拿到同一份 details / 目录 / 合并后的进度，否则同一本书从不同入口进去
 * 会落在不同章节（发现页曾因此被审查拦下）。
 *
 * 进度合并顺序与书架页一致：数据库进度 → 与手机端进度文件合并后取较新的一份。
 * 合并失败是增强能力失败，不影响开书，静默退回数据库进度。
 */
export type Translate = (key: string, defaultValue: string, options?: Record<string, unknown>) => string

/**
 * 发现页「我的书架」条：取最近读的 `limit` 本（`lastReadAt` 倒序，不改原数组）。
 *
 * 排序放纯函数里而不是散在组件中，是为了能被 `test/explore-shelf-strip.test.ts` 直接验证
 * 「倒序 / 截断 / 不变异」三条，而不是只靠人眼看渲染结果。
 */
export function pickRecentShelfBooks(items: BookshelfItem[], limit = 10): BookshelfItem[] {
  return [...items]
    .sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0))
    .slice(0, limit)
}

export type ShelfOpenResult = {
  book: OpenBook
  /** 建议的起始章下标（已按目录长度校正前的原始值，调用方按需 clamp） */
  index: number
  /** 目录取不到、退化成「只有当前一章」的离线模式 */
  offlineFallback: boolean
}

export async function buildShelfOpenBook(item: BookshelfItem, t: Translate): Promise<ShelfOpenResult> {
  // 阅读器里显示封面用的地址（不再回写书架）。三级回退：
  // 本地副本 → 兄弟书源的封面 → **本条自己的 coverUrl**。
  // 最后一级不能省：只靠外链、没有本地副本的书会传 undefined 上去，
  // 而开书路径若写书架，会把 cover_url 抹成 NULL（详见 openReader 的注释）。
  const fallbackCover = item.coverKey
    ? api.cover(item.coverKey)
    : (item.alternateSources?.find(s => s.coverUrl?.trim())?.coverUrl?.trim() || item.coverUrl || undefined)
  const safeDetails: BookDetails = {
    sourceId: item.sourceId,
    name: cleanTitle(item.name) || item.name,
    author: cleanAuthor(item.author) || item.author,
    coverUrl: fallbackCover,
    intro: undefined,
    tocUrl: item.tocUrl,
    bookKind: item.bookKind,
    alternateSources: item.alternateSources,
  }

  try {
    const [chapters, progress] = await Promise.all([
      api.chapters(safeDetails.sourceId, safeDetails.tocUrl),
      api.progress(safeDetails.sourceId, item.bookUrl).catch(() => undefined),
    ])

    // 与手机端 bookProgress 文件夹合并：取「数据库」与「进度文件」中较新的一份。
    let mergedProgress = progress
    try {
      const merged = await api.mergeProgress({
        sourceId: safeDetails.sourceId,
        bookUrl: item.bookUrl,
        chapters,
        bookKind: item.bookKind,
      })
      if (merged?.progress) mergedProgress = merged.progress
    } catch {
      // 忽略：进度文件同步是增强能力，不是开书的前置条件
    }

    const resumeIdx = mergedProgress?.chapterIndex ?? item.chapterIndex ?? 0
    return {
      book: {
        details: safeDetails,
        bookUrl: item.bookUrl,
        chapters,
        bookKind: item.bookKind,
        progress: mergedProgress || (item.chapterIndex !== undefined ? {
          sourceId: item.sourceId,
          bookUrl: item.bookUrl,
          chapterUrl: chapters[resumeIdx]?.url || '',
          chapterIndex: resumeIdx,
          scrollPosition: item.scrollPosition ?? 0,
          updatedAt: item.lastReadAt,
        } : undefined),
      },
      index: resumeIdx,
      offlineFallback: false,
    }
  } catch {
    // Offline / network fallback: allow entering reader so user can read local cached chapters
    const resumeIdx = item.chapterIndex ?? 0
    const fallbackChapters: Chapter[] = [
      { index: resumeIdx, title: t('shelf.chapterAt', '第 {{count}} 章', { count: resumeIdx + 1 }), url: item.tocUrl },
    ]
    return {
      book: {
        details: safeDetails,
        bookUrl: item.bookUrl,
        chapters: fallbackChapters,
        progress: {
          sourceId: item.sourceId,
          bookUrl: item.bookUrl,
          chapterUrl: item.tocUrl,
          chapterIndex: resumeIdx,
          scrollPosition: item.scrollPosition ?? 0,
          updatedAt: item.lastReadAt,
        },
        bookKind: item.bookKind,
      },
      index: resumeIdx,
      offlineFallback: true,
    }
  }
}

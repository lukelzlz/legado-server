/**
 * 双轨精准阅读锚点与跨端进度判定（纯函数模块，零 DOM 耦合，见 PROPOSAL-040 / ADR-039）。
 *
 * ## 设计契约
 *
 * 1. **原文字符坐标系与 `splitParagraphs` 严格同源**：
 *    每个非空段落在渲染时不仅保留清理后的文本，还记录它在原始正文 `rawContent` 中的精确字符区间
 *    `[charStart, charEnd)`。这使得：
 *    - `chapterPos` 与开源阅读 Android 端 `durChapterPos`、书签 `Bookmark.chapterPos` 完全同语义；
 *    - `bookmarkSnippet(rawContent, chapterPos)` 直接切出屏幕阅读基准线上的那句话，零空行累积误差。
 *
 * 2. **统一的阅读基准线（Reading Baseline）**：
 *    无论屏幕高矮、单栏宽窄、是否有内联插图，当前进度均锚定在视口阅读基准线 `baselineY` 穿过的段落与段内比例上；
 *    重排（改字号/行距、横竖屏旋转、窗口缩放）与 `连续滚动 ⇄ 平移分页` 互切均按 `chapterPos` 反查目标段落，
 *    将同一句话精准摆回阅读基准线或对应分页。
 */

import { clampScrollPosition } from './readerSettings'

export type IndexedParagraph = {
  /** 段落序号（0..N-1，与 `splitParagraphs` 输出一一对应） */
  index: number
  /** 去除首尾空白后的段落文本 */
  text: string
  /** 该段落在原始 `rawContent` 中的起始字符下标（0-based，闭区间） */
  charStart: number
  /** 该段落在原始 `rawContent` 中的结束字符下标（开区间，`charStart + text.length`） */
  charEnd: number
}

export type IndexedChapterContent = {
  paragraphs: IndexedParagraph[]
  totalLength: number
}

export type ParagraphViewportMetric = {
  index: number
  /** 段落顶部相对视口顶部的坐标（px） */
  top: number
  /** 段落渲染高度（px） */
  height: number
}

export type ParagraphDocumentMetric = {
  index: number
  /** 段落顶部在文档中的绝对 Y 坐标（`rect.top + scrollY`） */
  topDocY: number
  /** 段落渲染高度（px） */
  height: number
}

export type ReadingAnchorSample = {
  /** 章内 0-based 字符偏移（权威精确锚点） */
  chapterPos: number
  /** 校准后的 0..1 单调阅读比例（向后兼容旧契约与底栏/书架百分比展示） */
  scrollPosition: number
  /** 当前阅读基准线命中的段落序号（空章为 0） */
  paragraphIndex: number
  /** 基准线在该段落内部的垂直推进比例（0..1） */
  intraParagraphRatio: number
}

/**
 * 计算视口阅读基准线 Y 坐标（相对视口顶部，避开悬浮顶栏与全面屏顶部安全区）。
 */
export function computeReadingBaselineY(viewportHeight: number, safeTopPx = 0): number {
  const safe = Number.isFinite(safeTopPx) && safeTopPx > 0 ? safeTopPx : 0
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 800
  return Math.min(Math.round(vh * 0.28), Math.max(72, Math.round(safe + 72)))
}

/**
 * 将原始章节正文切分为带精确原文字符偏移的段落表。
 *
 * 输出的 `paragraphs.map(p => p.text)` 与 `splitParagraphs(raw)` **逐项严格相等**。
 */
export function indexChapterParagraphs(raw: string): IndexedChapterContent {
  if (!raw) return { paragraphs: [], totalLength: 0 }
  const paragraphs: IndexedParagraph[] = []
  let cursor = 0
  const totalLength = raw.length

  while (cursor <= totalLength) {
    const newlineIdx = raw.indexOf('\n', cursor)
    const lineEnd = newlineIdx === -1 ? totalLength : newlineIdx

    // 跳过行首空白
    let start = cursor
    while (start < lineEnd && /\s/.test(raw[start])) start++

    // 跳过行尾空白
    let end = lineEnd
    while (end > start && /\s/.test(raw[end - 1])) end--

    if (end > start) {
      paragraphs.push({
        index: paragraphs.length,
        text: raw.slice(start, end),
        charStart: start,
        charEnd: end,
      })
    }

    if (newlineIdx === -1) break
    cursor = newlineIdx + 1
  }

  return { paragraphs, totalLength }
}

/**
 * 根据章内字符偏移 `chapterPos` 二分/线性定位对应的段落及段内比例。
 */
export function locateParagraphByCharPos(
  paragraphs: ReadonlyArray<IndexedParagraph>,
  chapterPos: number,
): { paragraphIndex: number; intraParagraphRatio: number } {
  if (paragraphs.length === 0) {
    return { paragraphIndex: 0, intraParagraphRatio: 0 }
  }
  const safePos = Number.isFinite(chapterPos) ? Math.max(0, Math.floor(chapterPos)) : 0
  if (safePos <= paragraphs[0].charStart) {
    return { paragraphIndex: 0, intraParagraphRatio: 0 }
  }
  const last = paragraphs[paragraphs.length - 1]
  if (safePos >= last.charEnd) {
    return { paragraphIndex: last.index, intraParagraphRatio: 1 }
  }

  // 二分查找第一个 `charEnd >= safePos` 的段落
  let lo = 0
  let hi = paragraphs.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (paragraphs[mid].charEnd < safePos) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  const hit = paragraphs[lo]
  if (safePos <= hit.charStart) {
    // 落在上一段与本段之间的换行空白处 ⇒ 对齐到本段段首
    return { paragraphIndex: hit.index, intraParagraphRatio: 0 }
  }
  const len = Math.max(1, hit.charEnd - hit.charStart)
  const ratio = Math.min(1, Math.max(0, (safePos - hit.charStart) / len))
  return { paragraphIndex: hit.index, intraParagraphRatio: ratio }
}

/**
 * 从当前视口内的章节区块与段落几何测量值，采样出精确阅读锚点（`chapterPos` + `scrollPosition`）。
 *
 * 修复旧版 `-rect.top / (rect.height - clientHeight)` 在连续滚动下「章底刚进屏幕就提前饱和为 1.0」的缺陷：
 * 连续滚动中本章会一路向上滚到下一章接管阅读基准线 `baselineY`，因此以 `baselineY` 穿过的真实段落字符位置
 * 作为唯一权威坐标，跨屏幕尺寸与字体缩放均保持单调、可逆。
 */
export function sampleViewportReadingAnchor({
  sectionTop,
  sectionHeight,
  paragraphMetrics,
  indexed,
  baselineY,
}: {
  sectionTop: number
  sectionHeight: number
  paragraphMetrics: ReadonlyArray<ParagraphViewportMetric>
  indexed: IndexedChapterContent
  baselineY: number
}): ReadingAnchorSample {
  const { paragraphs, totalLength } = indexed

  // 章首标题仍在阅读基准线或更下方 ⇒ 处于章首 0 起点
  if (sectionTop >= baselineY - 2) {
    return { chapterPos: 0, scrollPosition: 0, paragraphIndex: 0, intraParagraphRatio: 0 }
  }

  if (paragraphs.length === 0 || paragraphMetrics.length === 0 || totalLength <= 0) {
    const fallbackRatio = sectionHeight > 1 ? clampScrollPosition((baselineY - sectionTop) / sectionHeight) : 0
    return {
      chapterPos: Math.round(fallbackRatio * Math.max(0, totalLength)),
      scrollPosition: fallbackRatio,
      paragraphIndex: 0,
      intraParagraphRatio: 0,
    }
  }

  const firstMetric = paragraphMetrics[0]
  if (baselineY <= firstMetric.top) {
    return { chapterPos: 0, scrollPosition: 0, paragraphIndex: firstMetric.index, intraParagraphRatio: 0 }
  }

  for (let i = 0; i < paragraphMetrics.length; i++) {
    const m = paragraphMetrics[i]
    const p = paragraphs[m.index]
    if (!p) continue
    const bottom = m.top + Math.max(1, m.height)

    // 基准线正好穿过本段内部
    if (baselineY >= m.top && baselineY <= bottom) {
      const intra = m.height > 1 ? clampScrollPosition((baselineY - m.top) / m.height) : 0
      const charPos = Math.min(
        totalLength,
        Math.max(0, p.charStart + Math.round(intra * Math.max(0, p.charEnd - p.charStart))),
      )
      return {
        chapterPos: charPos,
        scrollPosition: clampScrollPosition(charPos / totalLength),
        paragraphIndex: p.index,
        intraParagraphRatio: intra,
      }
    }

    // 基准线落在本段与下一段之间的段间距空白内 ⇒ 取下一段开头
    const nextMetric = paragraphMetrics[i + 1]
    if (baselineY > bottom && nextMetric && baselineY < nextMetric.top) {
      const nextP = paragraphs[nextMetric.index]
      const charPos = nextP ? nextP.charStart : p.charEnd
      return {
        chapterPos: charPos,
        scrollPosition: clampScrollPosition(charPos / totalLength),
        paragraphIndex: nextP ? nextP.index : p.index,
        intraParagraphRatio: 0,
      }
    }
  }

  // 所有段落均已滚过阅读基准线（处于本章最末尾收尾区）
  const lastP = paragraphs[paragraphs.length - 1]
  return {
    chapterPos: totalLength,
    scrollPosition: 1,
    paragraphIndex: lastP.index,
    intraParagraphRatio: 1,
  }
}

/**
 * 将双轨锚点（优先 `chapterPos`，缺省回退 `scrollPosition`）反解为目标文档 `scrollY`。
 */
export function resolveTargetScrollY({
  targetMode,
  chapterPos,
  scrollPosition,
  sectionTopDocY,
  sectionHeight,
  paragraphDocMetrics,
  indexed,
  baselineY,
  viewportHeight,
}: {
  targetMode?: 'first' | 'last' | null
  chapterPos?: number | null
  scrollPosition?: number | null
  sectionTopDocY: number
  sectionHeight: number
  paragraphDocMetrics: ReadonlyArray<ParagraphDocumentMetric>
  indexed: IndexedChapterContent
  baselineY: number
  viewportHeight: number
}): number {
  const safeSectionTop = Math.max(0, Math.round(sectionTopDocY))

  if (targetMode === 'first') {
    return safeSectionTop
  }
  if (targetMode === 'last') {
    return Math.max(0, Math.round(sectionTopDocY + Math.max(0, sectionHeight - viewportHeight)))
  }

  // 优先级 1：双轨字符级精确锚点 `chapterPos`
  if (typeof chapterPos === 'number' && Number.isFinite(chapterPos)) {
    if (chapterPos <= 0) {
      return safeSectionTop
    }
    if (indexed.paragraphs.length > 0 && paragraphDocMetrics.length > 0) {
      const { paragraphIndex, intraParagraphRatio } = locateParagraphByCharPos(indexed.paragraphs, chapterPos)
      const metric = paragraphDocMetrics.find(item => item.index === paragraphIndex)
      if (metric) {
        const targetDocY = metric.topDocY + intraParagraphRatio * Math.max(0, metric.height)
        return Math.max(0, Math.round(targetDocY - baselineY))
      }
    }
    if (indexed.totalLength > 0) {
      const ratio = clampScrollPosition(chapterPos / indexed.totalLength)
      return Math.max(0, Math.round(sectionTopDocY + ratio * Math.max(0, sectionHeight - viewportHeight)))
    }
  }

  // 优先级 2：历史纯比例 `scrollPosition` 兼容回退
  if (typeof scrollPosition === 'number' && Number.isFinite(scrollPosition) && scrollPosition > 0) {
    const ratio = clampScrollPosition(scrollPosition)
    return Math.max(0, Math.round(sectionTopDocY + ratio * Math.max(0, sectionHeight - viewportHeight)))
  }

  return safeSectionTop
}

/**
 * 切回前台时，判定远端进度是否属于「其他设备产生且有实质推进/变更的新进度」，用于轻量提示条。
 */
export function shouldPromptRemoteProgress(
  local: {
    chapterIndex: number
    chapterPos?: number | null
    scrollPosition: number
    lastSyncedAt: number
  },
  remote: {
    chapterIndex: number
    chapterPos?: number | null
    scrollPosition: number
    updatedAt: number
  } | null | undefined,
  dismissedUpdatedAt: number | null = null,
): boolean {
  if (!remote || !Number.isFinite(remote.updatedAt) || remote.updatedAt <= 0) return false
  if (dismissedUpdatedAt !== null && remote.updatedAt <= dismissedUpdatedAt) return false
  // 留出 2 秒容差，避免本机刚发出的 keepalive / 异步保存回显误触发提示
  if (remote.updatedAt <= local.lastSyncedAt + 2000) return false

  if (remote.chapterIndex !== local.chapterIndex) {
    return true
  }

  if (
    typeof remote.chapterPos === 'number' &&
    Number.isFinite(remote.chapterPos) &&
    typeof local.chapterPos === 'number' &&
    Number.isFinite(local.chapterPos)
  ) {
    return Math.abs(remote.chapterPos - local.chapterPos) >= 300
  }

  return Math.abs(clampScrollPosition(remote.scrollPosition) - clampScrollPosition(local.scrollPosition)) >= 0.08
}

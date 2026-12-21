/**
 * 连续滚动流引擎（纯函数状态机，零 DOM 耦合，见 PROPOSAL-040 / ADR-039）。
 *
 * ## 核心不变量
 *
 * 1. **流起点干净锚定（Anchor-First）**：
 *    开书或任何显式跳章（目录、底栏滑块、上下章按钮、书签、正文搜索）均把流区间重置为
 *    `{ head: target, tail: target }` —— 目标章上方**零未加载骨架、零异步高度变化**，
 *    首屏正文就绪后单次同步定位即可到位，彻底废除 120 帧 `rAF scrollTo` 抢锁循环。
 *
 * 2. **向下无感追加（Downward Seamless Append）**：
 *    内存中提前预取 `active + 1 .. active + 2`（以及 `head - 1` 供顶部显式前插即刻响应）；
 *    视口接近 `tail` 底边时只向流尾追加下一章，上方几何与 `scrollY` 零变动。
 *
 * 3. **已读远端章节精确等高折叠（Exact-Height Placeholder）**：
 *    **仅**对已真实渲染并实测过高度（`measured.has(index)` 且 `height > 0`）、且滚出视口上方
 *    保留区（`keepRenderedDistance` + `SCROLL_KEEP_ABOVE`）的已读章节收为等高占位；
 *    向下惯性滑动与向上滑回本次已读章节（`head .. active`）全程文档总高不变、零 `scrollTo`。
 *
 * 4. **流起点上方显式触发前插（Explicit Top Prepend）**：
 *    向上滑到 `head` 顶部（`head > 0`）时不自动静默前插；仅当用户点击顶部「加载上一章」条、
 *    键盘激活、或在顶部 `scrollY <= 4` 继续下拉释放（此时无活跃惯性滚动）时，才将预取好的
 *    `head - 1` 同步挂入上方并做一次精确锚点偏移，彻底杜绝打断 iOS/macOS/Android 原生惯性。
 */

export type ScrollStreamRange = {
  head: number
  tail: number
}

export type ScrollStreamSlot = {
  index: number
  /** `text` = 已渲染正文；`placeholder` = 精确等高占位（收起了已读正文）。 */
  mode: 'text' | 'placeholder'
  /** 收起正文前实测的精确像素高度（px）；未测章节为 0。 */
  height: number
}

export type ScrollVirtualizePlan = {
  /** 需要收成等高占位的已读章节下标（均在视口上方保留区之外，且已有精确测量高度）。 */
  toPlaceholder: number[]
  /** 需要从占位还原回正文的章节下标（读者向上滑回本次已读章节时命中）。 */
  toText: number[]
}

/** 视口上方保留区之外最多额外保留多少章已渲染正文。 */
export const SCROLL_KEEP_ABOVE = 3

/** 当前章向下预取正文的领先章数。 */
export const SCROLL_NEIGHBOUR_BUFFER = 2

/** 每次向下扩展流尾的步长（单章或小批推进，绝不铺设大段空骨架）。 */
export const SCROLL_APPEND_BATCH = 1

/** 触屏在流顶部继续下拉触发「加载上一章」的最小垂直位移（px）。 */
export const TOP_PULL_PREPEND_THRESHOLD_PX = 56

/**
 * 开书或显式跳章时的初始流区间：严格锚定在目标章节单章起点。
 */
export function initAnchorStream(targetIndex: number, totalChapters: number): ScrollStreamRange {
  if (!Number.isFinite(totalChapters) || totalChapters <= 0) {
    return { head: 0, tail: -1 }
  }
  const clamped = Math.max(0, Math.min(totalChapters - 1, Math.floor(Number.isFinite(targetIndex) ? targetIndex : 0)))
  return { head: clamped, tail: clamped }
}

/**
 * 视口上方必须始终保持正文渲染的安全像素距离（取两屏高度且不少于 1200px，覆盖高速惯性单帧位移）。
 */
export function keepRenderedDistance(viewportHeight: number): number {
  return Math.max(1200, viewportHeight * 2)
}

/**
 * 计算视口上方第一个必须保持正文渲染的章节下标（收占位的硬下界）。
 */
export function computeFirstRenderedIndex(
  slots: Array<{ index: number; top: number; height: number }>,
  keepDistance: number,
): number {
  let first = Number.POSITIVE_INFINITY
  for (const slot of slots) {
    if (!Number.isFinite(slot.top) || !Number.isFinite(slot.height)) continue
    const bottom = slot.top + slot.height
    if (bottom >= -keepDistance) first = Math.min(first, slot.index)
  }
  return Number.isFinite(first) ? first : Number.NEGATIVE_INFINITY
}

/**
 * 邻居估算高度辅助（仅用于诊断或测试兼容，渲染层严禁将未测章节折叠为估算高度占位）。
 */
export function estimateChapterHeight(
  index: number,
  measured: ReadonlyMap<number, number>,
): number | null {
  for (let offset = 1; offset <= 6; offset++) {
    const before = measured.get(index - offset)
    if (before !== undefined && before > 0) return before
    const after = measured.get(index + offset)
    if (after !== undefined && after > 0) return after
  }
  return null
}

/**
 * 计算本帧需要折叠为等高占位 / 还原回正文的章节。
 *
 * 关键守卫：**只有 `measured.has(slot.index)` 且 `slot.height > 0` 的已测章节才允许折叠为占位**。
 * 未量过真实高度的章节绝不收成占位，确保文档总高度在折叠/还原瞬间 100% 恒定（0px 误差）。
 */
export function planPlaceholders(
  slots: ScrollStreamSlot[],
  firstRenderedIndex: number,
  measured: ReadonlySet<number>,
  keepAbove: number = SCROLL_KEEP_ABOVE,
): ScrollVirtualizePlan {
  const toPlaceholder: number[] = []
  const toText: number[] = []

  const above = slots
    .filter(slot => Number.isFinite(slot.index) && slot.index < firstRenderedIndex)
    .sort((a, b) => a.index - b.index)

  const allowed = new Set(
    keepAbove <= 0 ? [] : above.slice(Math.max(0, above.length - keepAbove)).map(slot => slot.index),
  )

  for (const slot of slots) {
    if (!Number.isFinite(slot.index)) continue
    if (slot.index >= firstRenderedIndex || allowed.has(slot.index)) {
      if (slot.mode === 'placeholder') {
        toText.push(slot.index)
      }
      continue
    }
    if (slot.mode === 'text' && measured.has(slot.index) && slot.height > 0) {
      toPlaceholder.push(slot.index)
    }
  }
  return { toPlaceholder, toText }
}

/**
 * 以 `live` 为中心的前后预取区间（保留既有纯函数契约供缓冲计算使用）。
 */
export function bufferLoadRange(
  live: number,
  totalChapters: number,
  buffer = SCROLL_NEIGHBOUR_BUFFER,
): { from: number; to: number } | null {
  if (totalChapters <= 0) return null
  const center = Math.max(0, Math.min(totalChapters - 1, live))
  return {
    from: Math.max(0, center - buffer),
    to: Math.min(totalChapters - 1, center + buffer),
  }
}

/**
 * 按优先级生成后台内存预取队列：
 *   1. 当前可视章 `activeIndex`
 *   2. 下方紧邻章节 `activeIndex + 1 .. activeIndex + ahead`（保障向下无缝连滚）
 *   3. 流尾下一章 `tail + 1`（当读者已接近流尾时提前备妥）
 *   4. 流首上一章 `head - 1`（保障读者滑回顶部点「加载上一章」时 0 网络等待同帧展开）
 */
export function buildPrefetchQueue(
  activeIndex: number,
  stream: ScrollStreamRange,
  totalChapters: number,
  ahead = SCROLL_NEIGHBOUR_BUFFER,
): number[] {
  if (totalChapters <= 0 || stream.tail < stream.head) return []
  const queue: number[] = []
  const push = (idx: number) => {
    if (idx >= 0 && idx < totalChapters && !queue.includes(idx)) {
      queue.push(idx)
    }
  }
  push(activeIndex)
  for (let offset = 1; offset <= ahead; offset++) {
    push(activeIndex + offset)
  }
  if (stream.tail - activeIndex <= ahead) {
    push(stream.tail + 1)
  }
  if (stream.head > 0) {
    push(stream.head - 1)
  }
  return queue
}

/**
 * 向下追加下一段章节的区间（闭区间）。
 */
export function nextAppendRange(
  loadedTail: number,
  totalChapters: number,
  batch = SCROLL_APPEND_BATCH,
): { from: number; to: number } | null {
  if (totalChapters <= 0 || loadedTail < 0) return null
  const last = Math.min(totalChapters - 1, loadedTail)
  if (last >= totalChapters - 1) return null
  const from = last + 1
  const to = Math.min(totalChapters - 1, from + Math.max(1, batch) - 1)
  return { from, to }
}

/**
 * 判断流尾底边是否已进入需要向下追加下一章的预看窗口。
 *
 * `tailBottomViewportY` 是当前 `tail` 章节底边相对视口顶部的坐标（`rect.bottom`）。
 */
export function shouldAppendDownstream(
  tailBottomViewportY: number,
  viewportHeight: number,
  lookaheadScreens = 2.5,
): boolean {
  if (!Number.isFinite(tailBottomViewportY) || !Number.isFinite(viewportHeight)) return false
  const threshold = viewportHeight + Math.max(1600, viewportHeight * lookaheadScreens)
  return tailBottomViewportY <= threshold
}

/**
 * 判定触屏在流顶部（`scrollY <= 4`）的下拉手势是否满足显式「加载上一章」条件。
 */
export function isTopPullPrependGesture(
  startScrollY: number,
  deltaY: number,
  deltaX: number,
  thresholdPx = TOP_PULL_PREPEND_THRESHOLD_PX,
): boolean {
  if (!Number.isFinite(startScrollY) || startScrollY > 4) return false
  if (!Number.isFinite(deltaY) || deltaY < thresholdPx) return false
  const absX = Number.isFinite(deltaX) ? Math.abs(deltaX) : 0
  return deltaY > absX * 1.4
}

/**
 * 显式前插 `head - 1` 章后的单帧精确滚动落点计算。
 *
 * 当用户在 `head` 章顶部点击/下拉释放加载上一章后：
 * - `anchorTopBefore` / `anchorTopAfter` 是原 `head` 章区块在插入前后的视口 `rect.top`；
 * - 若只做纯锚定（`currentScrollY + delta`），原 `head` 章标题仍贴在屏幕最顶端，用户看不到刚加载出来的上一章结尾；
 * - 因此向上适度露出 `revealRatio`（默认约 42% 屏高，上限 380px）的上一章末尾正文，
 *   让「上一章结尾段落 + 章节分隔线 + 当前章开头」同屏呈现，上下文一目了然且零突兀跳变。
 */
export function computeExplicitPrependScrollY({
  currentScrollY,
  anchorTopBefore,
  anchorTopAfter,
  viewportHeight,
  revealRatio = 0.42,
}: {
  currentScrollY: number
  anchorTopBefore: number
  anchorTopAfter: number
  viewportHeight: number
  revealRatio?: number
}): number {
  const delta = anchorTopAfter - anchorTopBefore
  if (!Number.isFinite(delta) || delta <= 0) return Math.max(0, currentScrollY)
  const preservedY = currentScrollY + delta
  const revealPx = Math.max(0, Math.min(380, Math.round(Math.max(0, viewportHeight) * revealRatio)))
  return Math.max(0, Math.round(preservedY - revealPx))
}

/**
 * 当排版参数（字号、行距、版心宽度、横竖屏旋转等）变化时，上方已折叠占位的旧像素高度全部失效。
 *
 * 裁剪策略：将 `head` 收敛到当前 `activeIndex` 附近仍在 DOM 中真实渲染着正文的连续区间起点，
 * 直接丢弃上方已折叠的过期占位块（读者若想再往上翻，顶部「加载上一章」条天然接管）。
 * 这样既避免一次性展开几十章造成主线程冻结，又彻底消除过期占位高度带来的滚动漂移与底部死空白。
 */
export function trimStreamOnReflow(
  stream: ScrollStreamRange,
  activeIndex: number,
  placeholders: ReadonlySet<number>,
  loadedTextIndices: ReadonlySet<number>,
): ScrollStreamRange {
  if (stream.tail < stream.head) return stream
  const safeActive = Math.max(stream.head, Math.min(stream.tail, activeIndex))
  let nextHead = safeActive
  while (
    nextHead > stream.head &&
    !placeholders.has(nextHead - 1) &&
    loadedTextIndices.has(nextHead - 1)
  ) {
    nextHead -= 1
  }
  let nextTail = safeActive
  while (
    nextTail < stream.tail &&
    !placeholders.has(nextTail + 1) &&
    loadedTextIndices.has(nextTail + 1)
  ) {
    nextTail += 1
  }
  return { head: nextHead, tail: nextTail }
}

/**
 * 视口阅读基准线落在哪一章上（判定「当前章」）。
 *
 * - 常规情况：取最后一个 `top <= viewportTopThreshold` 的章节；
 * - 顶部边界（所有已渲染章节的 `top` 都在阈值下方，例如刚到流顶含顶部内边距）：回退取流里最靠前的那一章，
 *   确保当前章判定永不悬空。
 */
export function chapterIndexAtViewportTop(
  slots: Array<{ index: number; top: number }>,
  viewportTopThreshold = 0,
): number | null {
  let found: number | null = null
  let foundTop = Number.NEGATIVE_INFINITY
  let earliestIndex: number | null = null
  let earliestTop = Number.POSITIVE_INFINITY

  for (const slot of slots) {
    if (!Number.isFinite(slot.top) || !Number.isFinite(slot.index)) continue
    if (slot.top < earliestTop) {
      earliestTop = slot.top
      earliestIndex = slot.index
    }
    if (slot.top <= viewportTopThreshold && slot.top > foundTop) {
      foundTop = slot.top
      found = slot.index
    }
  }
  return found ?? earliestIndex
}

/**
 * 章节区块的稳定 React key（仅由章节下标决定，避免切换状态时重建节点）。
 */
export function scrollSectionKey(index: number): string {
  return `chapter-${index}`
}

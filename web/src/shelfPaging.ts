/**
 * 书架大列表的**分页纯函数**（Issue #103 / PROPOSAL-038 方案 B）。
 *
 * ## 为什么单独一个纯模块
 * 与 `shelfClearCache.ts` / `shelfModalStack.ts` 同因：`main.tsx` ① `import './styles.css'`、
 * ② 模块顶层直接 `createRoot(document.getElementById('root')!)` ⇒ Node 侧**无法 import**
 * （实测 `.css` 报 `Unknown file extension`）。于是「展开 N 页后点下一页到底落在哪一页」
 * 这种最容易写错的状态机算术，只能靠对着源码 grep 字符串来"验证"，等于没验证。
 *
 * 抽成纯函数后，`web/test/shelf-pagination.test.ts` 可以**真正执行**下面这几条算术：
 * 0/1/47/48/49/371/1200 本的页数、末页剩几本、「加载更多」后再翻页是否重渲已看内容、
 * 数据缩水（筛选/删除）后页码是否落到空页。
 *
 * ## 状态模型（与 `ShelfPage` 里的两个 useState 一一对应）
 * - `page`：**当前视窗起始页**，1 基。
 * - `extraPages`：点过几次「加载更多」。视窗一次覆盖 `1 + extraPages` 页。
 *
 * 「加载更多」与「下一页」**必须共用同一套算术**，否则两者会互相打架：
 * 展开到 1–3 页后再点「下一页」，若按 `page + 1` 走会回到第 2 页起点，
 * 把第 2、3 页重渲一遍（内容跳回）。所以「下一页」一律从 `windowEndPage + 1` 起跳。
 */

/** 每页本数。48 = 桌面 4 列 × 12 行的整行数，也是 371 本时末页只剩 35 本的来源。 */
export const SHELF_PAGE_SIZE = 48

export type ShelfPageView = {
  /** 视窗起始页（1 基，已夹到 [1, totalPages]）。 */
  currentPage: number
  /** 视窗结束页（含）。未展开时等于 currentPage。 */
  windowEndPage: number
  /** 总页数；空书架也返回 1（页码器据此决定是否渲染）。 */
  totalPages: number
  /** 本次渲染要切片的起始下标（0 基）。 */
  startIndex: number
  /** 本次渲染要切片结束下标（不含）。 */
  endIndex: number
  /** 本页之后还剩多少本（「加载更多（剩余 X 本）」用）。 */
  remainingCount: number
  hasPrevPage: boolean
  hasNextPage: boolean
}

/**
 * 由（总数, 页码, 已展开页数）算出这一帧该怎么切片。
 *
 * 全部返回值都经过夹取，因此**脏状态不会渲染成空页**：
 * - `page` 超过总页数（筛选把 371 本缩成 62 本）⇒ 夹到末页；
 * - `extraPages` 大到越过末页 ⇒ `windowEndPage` 夹到 `totalPages`，`endIndex` 夹到总数。
 */
export function shelfPageView(totalItems: number, page: number, extraPages: number): ShelfPageView {
  const total = Math.max(0, Math.trunc(totalItems))
  const totalPages = Math.max(1, Math.ceil(total / SHELF_PAGE_SIZE))
  // 空书架：currentPage 固定 1，切片为空，两钮都不可点。
  const currentPage = Math.min(Math.max(1, Math.trunc(page) || 1), totalPages)
  const extra = Math.max(0, Math.trunc(extraPages) || 0)
  const windowEndPage = Math.min(totalPages, currentPage + extra)

  const startIndex = Math.min(total, (currentPage - 1) * SHELF_PAGE_SIZE)
  const endIndex = Math.min(total, startIndex + SHELF_PAGE_SIZE * (1 + extra))

  return {
    currentPage,
    windowEndPage,
    totalPages,
    startIndex,
    endIndex,
    remainingCount: Math.max(0, total - endIndex),
    hasPrevPage: currentPage > 1,
    hasNextPage: windowEndPage < totalPages,
  }
}

/** 该切片是否为空（用于「本页没有书」而不是「书架没有书」的判定）。 */
export function pageSlice<T>(items: readonly T[], view: Pick<ShelfPageView, 'startIndex' | 'endIndex'>): T[] {
  return items.slice(view.startIndex, view.endIndex)
}

/**
 * 「下一页」应该跳到哪一页。
 *
 * **必须**用 `windowEndPage + 1` 而不是 `currentPage + 1`：点过「加载更多」后视窗已覆盖
 * 到 `windowEndPage`，从 `currentPage + 1` 起跳会把已展开的中间页重渲一遍。
 */
export function nextPageTarget(view: Pick<ShelfPageView, 'currentPage' | 'windowEndPage' | 'totalPages'>): number {
  return Math.min(view.totalPages, view.windowEndPage + 1)
}

/** 「上一页」应该跳到哪一页（退回一页并收起「加载更多」的展开）。 */
export function prevPageTarget(view: Pick<ShelfPageView, 'currentPage'>): number {
  return Math.max(1, view.currentPage - 1)
}

/**
 * 数据缩水后，页码是否需要被**写回**状态。
 *
 * 只做「夹取渲染」而不写回 `state.page` 是有毒的：筛选缩到 1 页时 `page` 仍是 7，
 * 用户清掉筛选后又突然回到第 7 页 —— 表现为"页码自己乱跳"。
 * 返回 `null` 表示不用改；返回数字表示应该 `setPage(该值)` 且 `setExtraPages(0)`。
 */
export function pageResetNeeded(totalItems: number, page: number): number | null {
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalItems) / SHELF_PAGE_SIZE))
  return page > totalPages ? totalPages : null
}

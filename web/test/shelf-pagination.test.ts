import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SHELF_PAGE_SIZE,
  shelfPageView,
  pageSlice,
  nextPageTarget,
  prevPageTarget,
  pageResetNeeded,
} from '../src/shelfPaging'

/**
 * 书架分页状态机（PROPOSAL-038 方案 B / Issue #103）。
 *
 * 这些是**真跑**的算术断言 —— 上一轮实现只靠对 `main.tsx` grep 字符串，
 * 而「展开 2 页后点下一页落在哪一页」这类错法在源码里长得跟正确写法极像。
 * 抽成 `shelfPaging.ts` 才能真正执行（见该文件头部的说明）。
 */

test('SHELF_PAGE_SIZE 是 48', () => {
  assert.equal(SHELF_PAGE_SIZE, 48)
})

test('空书架：0 本 → 1 页、切片为 [0,0)、两钮禁用', () => {
  const v = shelfPageView(0, 1, 0)
  assert.equal(v.totalPages, 1)
  assert.equal(v.currentPage, 1)
  assert.equal(v.startIndex, 0)
  assert.equal(v.endIndex, 0)
  assert.equal(v.remainingCount, 0)
  assert.equal(v.hasPrevPage, false)
  assert.equal(v.hasNextPage, false)
})

test('1 / 47 / 48 本都只占 1 页，且无「加载更多」残留', () => {
  for (const n of [1, 47, 48]) {
    const v = shelfPageView(n, 1, 0)
    assert.equal(v.totalPages, 1, `${n} 本应只有 1 页`)
    assert.equal(v.startIndex, 0)
    assert.equal(v.endIndex, n)
    assert.equal(v.remainingCount, 0, `${n} 本不该出现「加载更多」`)
    assert.equal(v.hasPrevPage, false)
    assert.equal(v.hasNextPage, false)
  }
})

test('49 本 → 2 页，末页只剩 1 本', () => {
  assert.equal(shelfPageView(49, 1, 0).totalPages, 2)
  const last = shelfPageView(49, 2, 0)
  assert.equal(last.startIndex, 48)
  assert.equal(last.endIndex, 49)
  assert.equal(last.hasPrevPage, true)
  assert.equal(last.hasNextPage, false)
})

test('371 本 → 8 页，末页 35 本（真实书架的边界）', () => {
  assert.equal(shelfPageView(371, 1, 0).totalPages, 8)
  const last = shelfPageView(371, 8, 0)
  assert.equal(last.startIndex, 336)
  assert.equal(last.endIndex, 371)
  assert.equal(last.endIndex - last.startIndex, 35)
  assert.equal(last.hasNextPage, false)
  assert.equal(last.hasPrevPage, true)
})

test('1200 本 → 25 页，末页满 48 本', () => {
  assert.equal(shelfPageView(1200, 1, 0).totalPages, 25)
  const last = shelfPageView(1200, 25, 0)
  assert.equal(last.endIndex - last.startIndex, 48)
  assert.equal(last.endIndex, 1200)
})

test('第 1 页「加载更多」2 次 → 视窗覆盖 1–3 页、渲染 144 本、剩余 227 本', () => {
  const v = shelfPageView(371, 1, 2)
  assert.equal(v.currentPage, 1)
  assert.equal(v.windowEndPage, 3)
  assert.equal(v.endIndex - v.startIndex, 144)
  assert.equal(v.remainingCount, 371 - 144)
  assert.equal(v.hasPrevPage, false)
})

test('展开到 1–3 页后点「下一页」必须从第 4 页起（不重渲 2、3 页）', () => {
  const v = shelfPageView(371, 1, 2)
  const target = nextPageTarget(v)
  assert.equal(target, 4)
  // 用这个 target 渲染出来的切片，起点必须是 3*48=144（即第 4 页首本）
  const after = shelfPageView(371, target, 0)
  assert.equal(after.startIndex, 144)
  // 关键反例：如果实现用的是 currentPage + 1，会得到第 2 页首本 48 —— 内容跳回去了
  assert.notEqual(after.startIndex, SHELF_PAGE_SIZE)
})

test('「下一页」到末页后夹住，不会越过 totalPages', () => {
  const v = shelfPageView(371, 8, 0)
  assert.equal(nextPageTarget(v), 8)
  assert.equal(v.hasNextPage, false)
})

test('展开页数大到越过末页时，「下一页」仍夹在末页', () => {
  const v = shelfPageView(371, 7, 5) // 7 + 5 = 12 > 8
  assert.equal(v.windowEndPage, 8)
  assert.equal(nextPageTarget(v), 8)
  assert.equal(v.endIndex, 371)
  assert.equal(v.remainingCount, 0)
})

test('「上一页」退回一页并收起展开（extraPages 由调用方清零）', () => {
  const v = shelfPageView(371, 3, 2)
  assert.equal(prevPageTarget(v), 2)
  const after = shelfPageView(371, 2, 0)
  assert.equal(after.startIndex, 48)
  assert.equal(after.endIndex, 96)
})

test('第 1 页「上一页」恒为 1', () => {
  assert.equal(prevPageTarget(shelfPageView(371, 1, 0)), 1)
})

test('脏 page（筛选后 371→62 本，page 还是 7）渲染不落到空页', () => {
  const v = shelfPageView(62, 7, 0)
  assert.equal(v.totalPages, 2)
  assert.equal(v.currentPage, 2, '应夹到末页而不是渲染空切片')
  assert.ok(v.endIndex > v.startIndex, '末页必须有内容')
  assert.equal(v.endIndex, 62)
})

test('pageResetNeeded：越界才返回应写回的页码，否则 null', () => {
  assert.equal(pageResetNeeded(371, 3), null)
  assert.equal(pageResetNeeded(62, 7), 2)
  assert.equal(pageResetNeeded(62, 2), null)
  assert.equal(pageResetNeeded(0, 5), 1)
})

test('pageSlice 与 shelfPageView 的下标严格对齐', () => {
  const items = Array.from({ length: 371 }, (_, i) => i)
  const v = shelfPageView(371, 8, 0)
  const slice = pageSlice(items, v)
  assert.equal(slice.length, 35)
  assert.equal(slice[0], 336)
  assert.equal(slice.at(-1), 370)

  const expanded = shelfPageView(371, 1, 2)
  assert.equal(pageSlice(items, expanded).length, 144)
  assert.equal(pageSlice(items, expanded).at(-1), 143)
})

test('翻遍所有页：不重不漏（并集 = 全量，交集 = 空）', () => {
  for (const n of [0, 1, 47, 48, 49, 96, 371, 1200]) {
    const items = Array.from({ length: n }, (_, i) => i)
    const seen: number[] = []
    const totalPages = shelfPageView(n, 1, 0).totalPages
    for (let p = 1; p <= totalPages; p++) {
      seen.push(...pageSlice(items, shelfPageView(n, p, 0)))
    }
    assert.equal(seen.length, n, `${n} 本逐页翻完应恰好 ${n} 项`)
    assert.deepEqual(seen, items, `${n} 本逐页翻完顺序必须与全量一致`)
  }
})

test('展开视窗逐页推进也不重不漏（模拟连续点「下一页」）', () => {
  const items = Array.from({ length: 371 }, (_, i) => i)
  const seen: number[] = []
  let page = 1
  let extra = 2 // 先展开 3 页
  for (let guard = 0; guard < 50; guard++) {
    const v = shelfPageView(371, page, extra)
    seen.push(...pageSlice(items, v))
    if (!v.hasNextPage) break
    page = nextPageTarget(v)
    extra = 0 // 翻页会收起展开
  }
  assert.equal(seen.length, 371)
  assert.deepEqual(seen, items)
})

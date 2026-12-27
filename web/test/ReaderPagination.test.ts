import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { readAllStyles } from './readAllStyles'
import { fileURLToPath } from 'node:url'
import {
  chapterTurnClassName,
  findFirstFullyVisibleParagraphIndex,
  calculatePaginationLayout,
  isAtBottomBoundary,
  isAtTopBoundary,
  isDoubleColumnActive,
  isTapGesture,
  paginateTapZone,
  scrollTapZone,
  splitParagraphs,
  swipeDirection,
} from '../src/readerInteractions'
import {
  defaultReaderSettings,
  getReaderFontFamily,
  loadReaderSettings,

  parseColumnMode,
  parseMaxWidth,
  parsePageMode,
  parseReaderFont,
  saveReaderSettings,
} from '../src/readerSettings'
import {
  bufferLoadRange,
  chapterIndexAtViewportTop,
  estimateChapterHeight,
  keepRenderedDistance,
  planPlaceholders,
  scrollSectionKey,
} from '../src/readerScrollStream'
import type { ScrollStreamSlot } from '../src/readerScrollStream'

/**
 * 剥掉 JS/TS 注释（块注释与行注释），只用于「源码结构断言」。
 *
 * ⚠️ 必要性：注释里经常引用同一段代码（我自己就写过），直接在原始文本上做 `assert.doesNotMatch`
 * 会命中注释里的示例 —— 本地因换行差异侥幸通过、CI 直接红。所有结构断言都在剥注释后的代码上做。
 * 行注释的正则刻意避开 `://`（URL）与 `http://`，避免把字符串里的内容当成注释起点。
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

test('ReaderPagination - Tap Zones: Scroll reading mode tap zone partitions (top 30%, bottom 30%, middle 40%)', () => {
  const vh = 1000
  assert.equal(scrollTapZone(100, vh), 'previous', 'Top 10% should trigger previous')
  assert.equal(scrollTapZone(299, vh), 'previous', 'Top 29.9% should trigger previous')
  assert.equal(scrollTapZone(300, vh), 'toggle', 'At 30% should trigger toggle menu')
  assert.equal(scrollTapZone(500, vh), 'toggle', 'Middle 50% should trigger toggle menu')
  assert.equal(scrollTapZone(699, vh), 'toggle', '69.9% should trigger toggle menu')
  assert.equal(scrollTapZone(700, vh), 'next', '70% should trigger next')
  assert.equal(scrollTapZone(950, vh), 'next', '95% should trigger next')
})

test('ReaderPagination - Tap Zones: Paginated reading mode tap zone partitions (left 30%, right 30%, middle 40%)', () => {
  const vw = 800
  assert.equal(paginateTapZone(50, vw), 'previous', 'Left zone should trigger previous page')
  assert.equal(paginateTapZone(239, vw), 'previous', 'Left boundary should trigger previous page')
  assert.equal(paginateTapZone(240, vw), 'toggle', 'Middle boundary should trigger toggle')
  assert.equal(paginateTapZone(400, vw), 'toggle', 'Center should trigger toggle')
  assert.equal(paginateTapZone(559, vw), 'toggle', 'Middle right boundary should trigger toggle')
  assert.equal(paginateTapZone(560, vw), 'next', 'Right boundary should trigger next page')
  assert.equal(paginateTapZone(780, vw), 'next', 'Far right should trigger next page')
})

test('ReaderPagination - Boundaries: Top and bottom scroll boundary detection', () => {
  // Top boundary (threshold = 5)
  assert.equal(isAtTopBoundary(0), true)
  assert.equal(isAtTopBoundary(4), true)
  assert.equal(isAtTopBoundary(5), true)
  assert.equal(isAtTopBoundary(6), false)
  assert.equal(isAtTopBoundary(500), false)

  // Bottom boundary (scrollHeight = 2000, clientHeight = 800 => maxScroll = 1200, threshold = 20)
  assert.equal(isAtBottomBoundary(1200, 2000, 800), true, 'Exact bottom is at boundary')
  assert.equal(isAtBottomBoundary(1190, 2000, 800), true, 'Within 20px threshold is at boundary')
  assert.equal(isAtBottomBoundary(1180, 2000, 800), true, 'At 20px threshold is at boundary')
  assert.equal(isAtBottomBoundary(1170, 2000, 800), false, '30px above bottom is not at boundary')
  assert.equal(isAtBottomBoundary(500, 2000, 800), false, 'Mid-page is not at boundary')
})

test('ReaderPagination - Gestures: Tap vs swipe gesture recognition', () => {
  // Tap within 10px
  assert.equal(isTapGesture(100, 200, 104, 203), true)
  assert.equal(isTapGesture(100, 200, 120, 200), false)

  // Horizontal swipe gestures
  assert.equal(swipeDirection(300, 200, 200, 205), 'left', 'Swipe left (dx = -100)')
  assert.equal(swipeDirection(100, 200, 220, 195), 'right', 'Swipe right (dx = +120)')

  // Vertical scroll gestures or small movements should not trigger horizontal swipe
  assert.equal(swipeDirection(100, 100, 105, 300), null, 'Vertical drag is not horizontal swipe')
  assert.equal(swipeDirection(100, 100, 115, 110), null, 'Small movement below minDistance is not swipe')
})

test('ReaderPagination - Settings: Font type and pageMode parsing safety', () => {
  assert.equal(parseReaderFont('song'), 'song')
  assert.equal(parseReaderFont('hei'), 'hei')
  assert.equal(parseReaderFont('kai'), 'kai')
  assert.equal(parseReaderFont('fangsong'), 'fangsong')
  assert.equal(parseReaderFont('system'), 'system')
  assert.equal(parseReaderFont('invalid_font'), 'song')
  assert.equal(parseReaderFont(null), 'song')

  assert.equal(parsePageMode('scroll'), 'scroll')
  assert.equal(parsePageMode('paginate'), 'paginate')
  assert.equal(parsePageMode('unknown'), 'scroll')
  assert.equal(parsePageMode(undefined), 'scroll')

  assert.equal(defaultReaderSettings.pageMode, 'scroll')
  assert.equal(defaultReaderSettings.font, 'song')
  assert.equal(defaultReaderSettings.maxWidth, 860)
  assert.equal(defaultReaderSettings.columnMode, 'auto')
  assert.equal(defaultReaderSettings.sidebarPinned, false)
})

test('ReaderPagination - Settings: Max width and column mode parsing safety', () => {
  assert.equal(parseMaxWidth(860), 860)
  assert.equal(parseMaxWidth(560), 560)
  assert.equal(parseMaxWidth(1400), 1400)
  assert.equal(parseMaxWidth(300), 560, 'Clamps below 560 to 560')
  assert.equal(parseMaxWidth(2000), 1400, 'Clamps above 1400 to 1400')
  assert.equal(parseMaxWidth('invalid'), 860, 'Fallback to default 860')
  assert.equal(parseMaxWidth(null), 860, 'Fallback to default 860')
  assert.equal(parseMaxWidth(undefined), 860, 'Fallback to default 860')

  assert.equal(parseColumnMode('auto'), 'auto')
  assert.equal(parseColumnMode('single'), 'single')
  assert.equal(parseColumnMode('double'), 'double')
  assert.equal(parseColumnMode('triple'), 'auto', 'Fallback invalid mode to auto')
  assert.equal(parseColumnMode(null), 'auto', 'Fallback null to auto')
})

test('ReaderPagination - MultiColumn: isDoubleColumnActive condition evaluation', () => {
  // Auto mode: active only when viewport >= 800
  assert.equal(isDoubleColumnActive('auto', 799), false, 'Auto mode < 800px should be single column')
  assert.equal(isDoubleColumnActive('auto', 800), true, 'Auto mode >= 800px should be double column')
  assert.equal(isDoubleColumnActive('auto', 1200), true, 'Auto mode wide screen should be double column')

  // Single mode: always false regardless of viewport
  assert.equal(isDoubleColumnActive('single', 500), false)
  assert.equal(isDoubleColumnActive('single', 800), false)
  assert.equal(isDoubleColumnActive('single', 1400), false)

  // Double mode: always true
  assert.equal(isDoubleColumnActive('double', 600), true)
  assert.equal(isDoubleColumnActive('double', 1000), true)
})

test('ReaderPagination - MultiColumn: calculatePaginationLayout single column layout', () => {
  const layout = calculatePaginationLayout({
    viewportWidth: 600,
    totalScrollWidth: 1880,
    columnGap: 40,
    columnMode: 'single',
  })

  assert.equal(layout.isDoubleColumn, false)
  assert.equal(layout.columnWidth, 600)
  assert.equal(layout.stride, 640) // 600 + 40
  // (1880 + 40) / 640 = 3 pages
  assert.equal(layout.pageCount, 3)
})

test('ReaderPagination - MultiColumn: calculatePaginationLayout double column layout', () => {
  // Viewport 840px, columnGap 40px => columnWidth = floor((840-40)/2) = 400px
  // Stride = 2 * (400 + 40) = 880px
  const layout = calculatePaginationLayout({
    viewportWidth: 840,
    totalScrollWidth: 2600,
    columnGap: 40,
    columnMode: 'double',
  })

  assert.equal(layout.isDoubleColumn, true)
  assert.equal(layout.columnWidth, 400)
  assert.equal(layout.stride, 880)
  // (2600 + 40) / 880 = 3.0 => 3 spreads
  assert.equal(layout.pageCount, 3)
})

test('ReaderPagination - MultiColumn: calculatePaginationLayout auto mode transition', () => {
  // Narrow viewport 700px in auto mode
  const narrowLayout = calculatePaginationLayout({
    viewportWidth: 700,
    totalScrollWidth: 1440,
    columnGap: 40,
    columnMode: 'auto',
  })
  assert.equal(narrowLayout.isDoubleColumn, false)
  assert.equal(narrowLayout.columnWidth, 700)
  assert.equal(narrowLayout.stride, 740)

  // Wide viewport 900px in auto mode
  const wideLayout = calculatePaginationLayout({
    viewportWidth: 900,
    totalScrollWidth: 2660,
    columnGap: 40,
    columnMode: 'auto',
  })
  assert.equal(wideLayout.isDoubleColumn, true)
  assert.equal(wideLayout.columnWidth, 430) // floor((900-40)/2)
  assert.equal(wideLayout.stride, 940) // 2 * (430 + 40) = 940
})

test('ReaderPagination - Math: Page progress calculation and restoration mapping', () => {
  // Single page chapter
  const pageCount1 = 1
  const pos1 = pageCount1 > 1 ? 0 / (pageCount1 - 1) : 0
  assert.equal(pos1, 0)

  // 5 pages chapter
  const pageCount5 = 5
  // Page 0 (1st)
  assert.equal(0 / (pageCount5 - 1), 0.0)
  // Page 2 (3rd)
  assert.equal(2 / (pageCount5 - 1), 0.5)
  // Page 4 (5th)
  assert.equal(4 / (pageCount5 - 1), 1.0)

  // Restoring pageIndex from scrollPosition float
  const restorePage = (progress: number, count: number) => {
    return Math.min(count - 1, Math.max(0, Math.round(progress * (count - 1))))
  }

  assert.equal(restorePage(0.0, 5), 0)
  assert.equal(restorePage(0.24, 5), 1)
  assert.equal(restorePage(0.5, 5), 2)
  assert.equal(restorePage(0.76, 5), 3)
  assert.equal(restorePage(1.0, 5), 4)
  assert.equal(restorePage(1.5, 5), 4, 'Clamps upper bound')
  assert.equal(restorePage(-0.5, 5), 0, 'Clamps lower bound')
})

test('ReaderPagination - Fonts: getReaderFontFamily returns font stacks with fallbacks', () => {
  assert.match(getReaderFontFamily('song'), /Songti/i)
  assert.match(getReaderFontFamily('hei'), /PingFang/i)
  assert.match(getReaderFontFamily('kai'), /Kaiti/i)
  assert.match(getReaderFontFamily('fangsong'), /FangSong/i)
  assert.match(getReaderFontFamily('system'), /Segoe UI/i)
  // Fallback to song
  assert.match(getReaderFontFamily('unknown' as any), /Songti/i)
})

test('ReaderPagination - Persistence: loadReaderSettings and saveReaderSettings with localStorage', () => {
  const store = new Map<string, string>()
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => { store.set(key, val) },
    removeItem: (key: string) => { store.delete(key) },
    clear: () => store.clear(),
  }

  const prevWindow = (globalThis as any).window
  ;(globalThis as any).window = { localStorage: mockStorage }

  try {
    // Initial load returns default settings
    const initial = loadReaderSettings()
    assert.equal(initial.maxWidth, 860)
    assert.equal(initial.columnMode, 'auto')
    assert.equal(initial.sidebarPinned, false)

    // Save customized settings
    saveReaderSettings({
      ...initial,
      maxWidth: 1100,
      columnMode: 'double',
      sidebarPinned: true,
      fontSize: 22,
    })

    // Load customized settings
    const loaded = loadReaderSettings()
    assert.equal(loaded.maxWidth, 1100)
    assert.equal(loaded.columnMode, 'double')
    assert.equal(loaded.sidebarPinned, true)
    assert.equal(loaded.fontSize, 22)

    // Clamping invalid / out-of-range values
    mockStorage.setItem('legado-reader-settings-v2', JSON.stringify({
      maxWidth: 9999,
      columnMode: 'invalid',
      sidebarPinned: 'yes',
      fontSize: 999,
    }))

    const clamped = loadReaderSettings()
    assert.equal(clamped.maxWidth, 1400, 'Max width clamped to 1400')
    assert.equal(clamped.columnMode, 'auto', 'Column mode fallback to auto')
    assert.equal(clamped.sidebarPinned, false, 'Invalid sidebarPinned fallback to false')
    assert.equal(clamped.fontSize, 28, 'Font size clamped to 28')
  } finally {
    ;(globalThis as any).window = prevWindow
  }
})

test('ReaderPagination - Chapter Transition: Turning back from chapter beginning lands on the last page/position', () => {
  // Scenario 1: Paginated mode backward navigation lands on pageCount - 1
  const resolveTargetPageIndex = (targetMode: 'first' | 'last' | null, initialPos: number | null, pageCount: number, currentPageIndex: number) => {
    if (targetMode === 'last') {
      return pageCount - 1
    } else if (targetMode === 'first') {
      return 0
    } else if (initialPos !== null) {
      return Math.min(pageCount - 1, Math.max(0, Math.round(initialPos * (pageCount - 1))))
    }
    return Math.min(currentPageIndex, pageCount - 1)
  }

  // 6-page chapter when navigating backward
  assert.equal(resolveTargetPageIndex('last', null, 6, 0), 5, 'Navigating backward must land on last page (index 5)')
  // 1-page chapter when navigating backward
  assert.equal(resolveTargetPageIndex('last', null, 1, 0), 0, 'Single page chapter lands on page 0')
  // Navigating forward to next chapter
  assert.equal(resolveTargetPageIndex('first', null, 6, 0), 0, 'Navigating forward must land on first page (index 0)')
  // Resuming saved progress at 50%
  assert.equal(resolveTargetPageIndex(null, 0.5, 6, 0), 3, 'Resuming 50% on 6-page chapter lands on page 3')

  // Scenario 2: Scroll mode backward navigation lands on maxScroll
  const resolveTargetScroll = (targetMode: 'first' | 'last' | null, initialPos: number | null, scrollHeight: number, clientHeight: number) => {
    const maxScroll = Math.max(0, scrollHeight - clientHeight)
    if (targetMode === 'last') {
      return maxScroll
    } else if (targetMode === 'first') {
      return 0
    } else if (initialPos !== null) {
      return Math.round(maxScroll * initialPos)
    }
    return 0
  }

  const scrollHeight = 3500
  const clientHeight = 800
  const maxScroll = 2700

  assert.equal(resolveTargetScroll('last', null, scrollHeight, clientHeight), maxScroll, 'Navigating backward in scroll mode must land on maxScroll (chapter bottom)')
  assert.equal(resolveTargetScroll('first', null, scrollHeight, clientHeight), 0, 'Navigating forward in scroll mode lands on top (0)')
  assert.equal(resolveTargetScroll(null, 0.4, scrollHeight, clientHeight), 1080, 'Resuming 40% progress lands on 1080px')
})

test('ReaderPagination - findFirstFullyVisibleParagraphIndex: finds first fully visible paragraph on screen', () => {
  // Case 1: Scroll mode viewport (height = 800, top = 56 header height, bottom = 800)
  // Paragraph 0: top = 10, bottom = 90 (partially cut by top header 56)
  // Paragraph 1: top = 110, bottom = 220 (fully visible!)
  // Paragraph 2: top = 240, bottom = 360 (fully visible)
  const paragraphs1 = [
    { index: 0, rect: { top: 10, bottom: 90, left: 100, right: 700 } },
    { index: 1, rect: { top: 110, bottom: 220, left: 100, right: 700 } },
    { index: 2, rect: { top: 240, bottom: 360, left: 100, right: 700 } },
  ]
  const scrollViewport = { top: 56, bottom: 800, left: 0, right: 800 }
  assert.equal(findFirstFullyVisibleParagraphIndex(paragraphs1, scrollViewport), 1, 'Should pick paragraph 1 as first fully visible')

  // Case 2: Paginated mode viewport (column track: left = 0, right = 600)
  // Paragraph 0: left = -640, right = -40 (previous page)
  // Paragraph 1: left = -40, right = 200 (crossing page boundary, not fully on current page)
  // Paragraph 2: left = 10, right = 590 (fully on current page)
  // Paragraph 3: left = 10, right = 590 (fully on current page)
  const paragraphs2 = [
    { index: 0, rect: { top: 50, bottom: 150, left: -640, right: -40 } },
    { index: 1, rect: { top: 160, bottom: 260, left: -40, right: 200 } },
    { index: 2, rect: { top: 270, bottom: 380, left: 10, right: 590 } },
    { index: 3, rect: { top: 390, bottom: 500, left: 10, right: 590 } },
  ]
  const paginatedViewport = { top: 40, bottom: 700, left: 0, right: 600 }
  assert.equal(findFirstFullyVisibleParagraphIndex(paragraphs2, paginatedViewport), 2, 'Should pick paragraph 2 as first fully visible on current page')

  // Case 3: Empty paragraphs fallback
  assert.equal(findFirstFullyVisibleParagraphIndex([], scrollViewport), 0, 'Empty list defaults to 0')

  // Case 4: No paragraph fully visible (e.g. huge paragraph taller than viewport), fallback to visible one
  const giantParagraph = [
    { index: 3, rect: { top: -200, bottom: 1200, left: 100, right: 700 } }
  ]
  assert.equal(findFirstFullyVisibleParagraphIndex(giantParagraph, scrollViewport), 3, 'Falls back to visible paragraph if taller than screen')
})

/**
 * 跨章翻页过渡（章末翻到下一章）。
 *
 * 旧实现的观感缺陷：内容替换后 `pageIndex` 由「本章最后一页」变 `0`，
 * 轨道带着 CSS 过渡**倒退**回第一页 —— 方向与手势相反。现在改为沿手势方向滑入。
 */
test('ReaderPagination - Chapter Turn: class contract carries both phase and direction', () => {
  assert.equal(chapterTurnClassName(null, 'next'), 'reader-chapter-turn', '静止时只有基类')
  assert.equal(chapterTurnClassName('pending', 'next'), 'reader-chapter-turn is-pending is-next')
  assert.equal(chapterTurnClassName('in', 'next'), 'reader-chapter-turn is-in is-next')
  assert.equal(chapterTurnClassName('in', 'prev'), 'reader-chapter-turn is-in is-prev')
})

test('ReaderPagination - Chapter Turn: every class the contract emits is actually styled', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const css = readAllStyles()

  // 基类必须有布局声明，否则过渡层不占高度、动画不可见
  assert.ok(/\.reader-chapter-turn\s*\{/.test(css), '缺少 .reader-chapter-turn 基类规则')

  // 「沿手势方向滑入」：向后翻从右侧进、向前翻从左侧进
  for (const [phase, direction] of [['in', 'next'], ['in', 'prev']] as const) {
    const className = chapterTurnClassName(phase, direction)
    const selector = className.split(' ').map(c => `.${c}`).join('')
    assert.ok(css.includes(selector), `CSS 里找不到选择器 ${selector} —— 类名契约与样式已经漂移`)
  }
  assert.ok(/@keyframes\s+reader-turn-in-next/.test(css), '缺少 reader-turn-in-next 关键帧')
  assert.ok(/@keyframes\s+reader-turn-in-prev/.test(css), '缺少 reader-turn-in-prev 关键帧')

  // 向后翻必须从右侧进入（+100%），否则方向仍然是反的
  const nextKeyframes = css.slice(css.indexOf('@keyframes reader-turn-in-next'))
  assert.ok(/translateX\(100%\)/.test(nextKeyframes.slice(0, 200)), 'reader-turn-in-next 应从右侧（+100%）进入')
  const prevKeyframes = css.slice(css.indexOf('@keyframes reader-turn-in-prev'))
  assert.ok(/translateX\(-100%\)/.test(prevKeyframes.slice(0, 200)), 'reader-turn-in-prev 应从左侧（-100%）进入')

  // 跨章期间必须抑制轨道自身的过渡，否则仍会倒退
  assert.ok(/\.reader-paginated-track\.is-turning\s*\{[^}]*transition:\s*none/.test(css), '缺少 .reader-paginated-track.is-turning 的过渡抑制')
})

/**
 * 滚动模式的「三章连续滚动」：窗口平移判定与位置补偿。
 *
 * 目标：读完本章继续往下滚 ⇒ 直接进入下一章（不再有章末换章栏），
 * 且窗口换掉的瞬间**视觉位置不能跳**。
 */
test('ReaderScroll - splitParagraphs matches the single-chapter pipeline', () => {
  assert.deepEqual(splitParagraphs(''), [])
  assert.deepEqual(splitParagraphs('\n\n  \n'), [], '空行与纯空白行都要丢掉')
  assert.deepEqual(splitParagraphs('第一段\n第二段'), ['第一段', '第二段'])
  // 前后空白要去掉，与当前章的 paragraphs 派生口径一致
  assert.deepEqual(splitParagraphs('  缩进段  \n\n\t制表段\t'), ['缩进段', '制表段'])
})


test('ReaderScroll - 连续流的当前章判定：视口顶部落在哪一章，它就是当前章', () => {
  const source = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/features/reader/novel/hooks/useScrollStream.ts'), 'utf-8')
  assert.match(source, /chapterIndexAtViewportTop\(slots, viewportTopThreshold\)/)
  assert.match(source, /advanceStreamChapter\(atTop\)/)
  assert.doesNotMatch(source, /shiftScrollWindow/)
  assert.doesNotMatch(source, /desiredScrollWindow/)

  const slots = [
    { index: 3, top: -7000 },
    { index: 4, top: -300 },
    { index: 5, top: 5000 },
  ]
  assert.equal(chapterIndexAtViewportTop(slots, 240), 4, '视口顶部落在第 4 章内部 ⇒ 当前章是第 4 章')
  assert.equal(chapterIndexAtViewportTop(slots, 5100), 5, '继续往下滚过第 5 章顶部 ⇒ 切到第 5 章')
  const back = [
    { index: 3, top: -15000 },
    { index: 4, top: -2000 },
    { index: 5, top: 6000 },
  ]
  assert.equal(chapterIndexAtViewportTop(back, 240), 4, '向上滚回：当前章回到第 4 章')
  assert.equal(chapterIndexAtViewportTop([], 240), null)
  assert.equal(chapterIndexAtViewportTop([{ index: 1, top: Number.NaN }], 240), null)
})

test('ReaderScroll - 等高占位：上方最多留 3 章、滚回来要能换回正文', () => {
  const vh = 932
  const keepDistance = keepRenderedDistance(vh)
  assert.ok(keepDistance >= vh * 2, '收起距离至少两屏')

  const scrolled = [
    { index: 1, top: -20000, height: 3000 },
    { index: 2, top: -17000, height: 3000 },
    { index: 3, top: -14000, height: 3000 },
    { index: 4, top: -11000, height: 3000 },
    { index: 5, top: -8000, height: 3000 },
    { index: 6, top: 0, height: 3000 },
  ]
  const measured = new Set([1, 2, 3, 4, 5, 6])
  const modes = scrolled.map(slot => ({ index: slot.index, mode: 'text' as const, height: slot.height }))
  const plan = planPlaceholders(modes, 6, measured)
  assert.deepEqual(plan.toPlaceholder, [1, 2], '超出「上方 3 章」上限的才收起')
  assert.deepEqual(planPlaceholders(modes, 6, measured, 0).toPlaceholder, [1, 2, 3, 4, 5])
  assert.deepEqual(planPlaceholders(modes, 6, measured, 5).toPlaceholder, [])
  assert.deepEqual(planPlaceholders(modes, 6, new Set()).toPlaceholder, [],
    '未实测高度的章节绝不收成占位（流起点锚定模型下上方本身不存在未测骨架）')

  const backModes: ScrollStreamSlot[] = [
    { index: 1, mode: 'placeholder', height: 3000 },
    { index: 2, mode: 'placeholder', height: 3000 },
    { index: 3, mode: 'text', height: 3000 },
  ]
  const backPlan = planPlaceholders(backModes, 1, measured)
  assert.ok(backPlan.toText.includes(1) && backPlan.toText.includes(2), '滚回来时占位要换回正文')
  assert.deepEqual(backPlan.toPlaceholder, [], '保留区内的章节不该被收起')

  const heights = new Map<number, number>([[10, 8000], [20, 9000]])
  assert.equal(estimateChapterHeight(11, heights), 8000, '优先取更近的邻居')
  assert.equal(estimateChapterHeight(19, heights), 9000)
  assert.equal(estimateChapterHeight(100, new Map()), null, '毫无参考时返回 null')
})

test('ReaderScroll - 上下各 2 章缓冲预载（用户要求：不要只加载当前章）', () => {
  assert.deepEqual(bufferLoadRange(50, 793), { from: 48, to: 52 })
  assert.deepEqual(bufferLoadRange(0, 793), { from: 0, to: 2 }, '首章向上钳制')
  assert.deepEqual(bufferLoadRange(792, 793), { from: 790, to: 792 }, '末章向下钳制')
  assert.equal(bufferLoadRange(0, 0), null, '空书返回 null')
  assert.deepEqual(bufferLoadRange(50, 793, 0), { from: 50, to: 50 }, '缓冲为 0 时只加载当前章')
})

test('ReaderScroll - 连续流的渲染契约与引擎滚动锚定', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const reader = [
    fs.readFileSync(path.resolve(testDir, '../src/features/reader/novel/components/ScrollStreamCanvas.tsx'), 'utf-8'),
    fs.readFileSync(path.resolve(testDir, '../src/features/reader/novel/hooks/useScrollStream.ts'), 'utf-8'),
  ].join('\n')
  const css = readAllStyles()
  const code = stripComments(reader)

  assert.match(code, /key=\{scrollSectionKey\(entry\.index\)\}/)
  assert.equal(scrollSectionKey(7), 'chapter-7')

  assert.match(code, /data-scroll-placeholder/)
  assert.match(code, /height: `\$\{entry\.height\}px`/)
  assert.match(code, /containIntrinsicSize: `\$\{entry\.height\}px`/)
  assert.match(code, /if \(entry\.height <= 0\) \{[\s\S]{0,900}?ReaderContentSkeleton/,
    '没量到高度的章节必须走正常区块（骨架），不能收成占位块')
  assert.doesNotMatch(code, /height:[\s\S]{0,200}?estimateChapterHeight/, '渲染高度不能来自估算')
  assert.match(code, /entry\.isCurrent\s*\?\s*liveScrollParagraphs\.map/)
  assert.doesNotMatch(code, /scrollStreamMinHeight/, '不得锁死历史最大高度导致缩字号后底部留白')
  assert.doesNotMatch(code, /MIN_GUARD_FRAMES/, '不得运行 120 帧 rAF scrollTo 循环抢夺原生惯性')
  assert.doesNotMatch(code, /data-scroll-strategy/)
  assert.doesNotMatch(code, /shiftScrollWindow/)
  assert.match(css, /\.reading-scroll-window\s*\{[^}]*overflow-anchor:\s*none/s)
  assert.match(css, /\.reading-scroll-placeholder\s*\{[^}]*contain:\s*layout style paint/s)
  const cssCode = stripComments(css)
  assert.match(cssCode, /\.reading-content p[^{]*\{[^}]*text-align:\s*justify/s)
  assert.doesNotMatch(cssCode, /text-wrap:\s*pretty/, '中文正文不要用 text-wrap: pretty')
})

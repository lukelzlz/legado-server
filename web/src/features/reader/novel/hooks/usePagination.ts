import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type WheelEvent as ReactWheelEvent } from 'react'
import type { Chapter } from '../../../../api'
import {
  calculatePaginationLayout,
  findFirstFullyVisibleParagraphIndex,
  type ChapterTurnDirection,
  type ChapterTurnPhase,
} from '../../../../readerInteractions'
import { indexChapterParagraphs, locateParagraphByCharPos, type IndexedChapterContent } from '../../../../readerProgressAnchor'
import { clampScrollPosition, getReaderFontFamily, type ReaderSettings } from '../../../../readerSettings'
import type { CurrentReadingPosition } from '../types'

export interface UsePaginationOptions {
  settings: ReaderSettings
  chapter: Chapter | undefined
  chapterIndex: number
  totalChapters: number
  content: string
  loading: boolean
  indexedCurrentChapter: IndexedChapterContent
  activeDrawerOpen: boolean
  bookmarkJumpTick: number
  currentRef: MutableRefObject<CurrentReadingPosition | null>
  timerRef: MutableRefObject<number | null>
  targetInitialPageRef: MutableRefObject<'first' | 'last' | null>
  initialPagePositionRef: MutableRefObject<number | null>
  initialChapterPosRef: MutableRefObject<number | null>
  changeChapter: (nextIndex: number, targetPage?: 'first' | 'last' | 'auto') => void
  scheduleSnapshotSync: () => void
  preloadNextChapter: (index: number) => void
  preloadPrevChapter: (index: number) => void
  persist: () => void
  triggerReflowReanchor: () => void
}

/**
 * Headless pagination controller:
 * - Preserves reverse chapter turn `targetInitialPageRef = 'last'` waiting for async layout
 * - Preserves `document.fonts` `loadingdone` re-measurement
 * - Preserves `chapterTurnClassName` phase (`pending` -> `in` -> `null`) + 4s fallback
 */
export function usePagination({
  settings,
  chapter,
  chapterIndex,
  totalChapters,
  content,
  loading,
  indexedCurrentChapter,
  activeDrawerOpen,
  bookmarkJumpTick,
  currentRef,
  timerRef,
  targetInitialPageRef,
  initialPagePositionRef,
  initialChapterPosRef,
  changeChapter,
  scheduleSnapshotSync,
  preloadNextChapter,
  preloadPrevChapter,
  persist,
  triggerReflowReanchor,
}: UsePaginationOptions) {
  const columnGap = 40
  const [pageIndex, setPageIndex] = useState(0)
  const [pageCount, setPageCount] = useState(1)
  const [columnWidth, setColumnWidth] = useState(600)
  const [stride, setStride] = useState(640)
  const [isDoubleColumn, setIsDoubleColumn] = useState(false)

  const [chapterTurn, setChapterTurn] = useState<ChapterTurnPhase | null>(null)
  const [chapterTurnDirection, setChapterTurnDirection] = useState<ChapterTurnDirection>('next')
  const chapterTurnPendingRef = useRef(false)
  const wheelTimerRef = useRef<number | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  const stagePaginationReanchor = useCallback(() => {
    const cur = currentRef.current
    if (
      !cur ||
      cur.chapter.url !== chapter?.url ||
      loading ||
      targetInitialPageRef.current !== null ||
      initialChapterPosRef.current !== null ||
      initialPagePositionRef.current !== null
    ) return
    initialChapterPosRef.current = cur.chapterPos
    initialPagePositionRef.current = cur.position
  }, [chapter?.url, currentRef, initialChapterPosRef, initialPagePositionRef, loading, targetInitialPageRef])

  const measurePagination = useCallback(() => {
    const viewport = viewportRef.current
    const body = bodyRef.current
    if (!viewport || !body) return
    const w = viewport.clientWidth
    if (w <= 0) return
    if (loading || !content) return

    const totalScrollWidth = body.scrollWidth
    const layout = calculatePaginationLayout({
      viewportWidth: w,
      totalScrollWidth,
      columnGap,
      columnMode: settings.columnMode,
    })

    setColumnWidth(layout.columnWidth)
    setStride(layout.stride)
    setIsDoubleColumn(layout.isDoubleColumn)
    setPageCount(layout.pageCount)

    const startChapterTurnIn = () => {
      if (!chapterTurnPendingRef.current) return
      chapterTurnPendingRef.current = false
      setChapterTurn('in')
    }

    if (targetInitialPageRef.current === 'last') {
      targetInitialPageRef.current = null
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
      setPageIndex(layout.pageCount - 1)
      startChapterTurnIn()
    } else if (targetInitialPageRef.current === 'first') {
      targetInitialPageRef.current = null
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
      setPageIndex(0)
      startChapterTurnIn()
    } else if (initialChapterPosRef.current !== null && initialChapterPosRef.current > 0) {
      const charPos = initialChapterPosRef.current
      initialChapterPosRef.current = null
      initialPagePositionRef.current = null
      const indexed = indexChapterParagraphs(content)
      const { paragraphIndex } = locateParagraphByCharPos(indexed.paragraphs, charPos)
      const pEl = body.querySelector<HTMLElement>(`[data-paragraph-index="${paragraphIndex}"]`)
      if (pEl && layout.stride > 0) {
        const target = Math.min(layout.pageCount - 1, Math.max(0, Math.floor(pEl.offsetLeft / layout.stride)))
        setPageIndex(target)
      } else {
        const ratio = indexed.totalLength > 0 ? clampScrollPosition(charPos / indexed.totalLength) : 0
        setPageIndex(Math.min(layout.pageCount - 1, Math.max(0, Math.round(ratio * (layout.pageCount - 1)))))
      }
    } else if (initialPagePositionRef.current !== null) {
      const pos = initialPagePositionRef.current
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
      const target = Math.min(layout.pageCount - 1, Math.max(0, Math.round(pos * (layout.pageCount - 1))))
      setPageIndex(target)
    } else {
      setPageIndex(curr => Math.min(curr, layout.pageCount - 1))
    }
  }, [columnGap, content, initialChapterPosRef, initialPagePositionRef, loading, settings.columnMode, targetInitialPageRef])

  useLayoutEffect(() => {
    if (settings.pageMode !== 'paginate') return
    if (loading || !content) return
    measurePagination()
    const viewport = viewportRef.current
    if (!viewport || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measurePagination())
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [
    settings.pageMode,
    content,
    loading,
    settings.fontSize,
    settings.lineHeight,
    settings.letterSpacing,
    settings.paragraphSpacing,
    settings.contentPadding,
    settings.maxWidth,
    settings.columnMode,
    settings.sidebarPinned,
    settings.font,
    measurePagination,
    bookmarkJumpTick,
  ])

  // Re-measure when web fonts finish loading (`document.fonts` `loadingdone`)
  useLayoutEffect(() => {
    if (typeof document === 'undefined' || !document.fonts || loading || !content) return
    const family = getReaderFontFamily(settings.font).split(',')[0].trim().replace(/^["']|["']$/g, '')
    const handleFontLoad = (event: FontFaceSetLoadEvent) => {
      if (!event.fontfaces.some(face => face.family.replace(/^["']|["']$/g, '') === family)) return
      if (settings.pageMode === 'paginate') {
        stagePaginationReanchor()
        measurePagination()
      } else {
        triggerReflowReanchor()
      }
    }
    document.fonts.addEventListener('loadingdone', handleFontLoad)
    return () => document.fonts.removeEventListener('loadingdone', handleFontLoad)
  }, [content, loading, measurePagination, settings.font, settings.pageMode, stagePaginationReanchor, triggerReflowReanchor])

  // 4-second fallback if chapter turn stalls in `pending`
  useEffect(() => {
    if (chapterTurn !== 'pending') return
    const timer = window.setTimeout(() => {
      chapterTurnPendingRef.current = false
      setChapterTurn(null)
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [chapterTurn])

  const beginChapterTurn = useCallback((direction: ChapterTurnDirection) => {
    chapterTurnPendingRef.current = true
    setChapterTurnDirection(direction)
    setChapterTurn('pending')
  }, [])

  const clearChapterTurn = useCallback(() => {
    setChapterTurn(null)
  }, [])

  const goNextPage = useCallback(() => {
    if (pageIndex < pageCount - 1) {
      setPageIndex(p => p + 1)
    } else {
      if (chapterIndex < totalChapters - 1) beginChapterTurn('next')
      changeChapter(chapterIndex + 1, 'first')
    }
  }, [beginChapterTurn, chapterIndex, changeChapter, pageCount, pageIndex, totalChapters])

  const goPrevPage = useCallback(() => {
    if (pageIndex > 0) {
      setPageIndex(p => p - 1)
    } else {
      if (chapterIndex > 0) beginChapterTurn('prev')
      changeChapter(chapterIndex - 1, 'last')
    }
  }, [beginChapterTurn, chapterIndex, changeChapter, pageIndex])

  const onWheelPaginate = useCallback((event: ReactWheelEvent) => {
    if (settings.pageMode !== 'paginate' || activeDrawerOpen || wheelTimerRef.current !== null) return
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (Math.abs(delta) < 25) return
    wheelTimerRef.current = window.setTimeout(() => { wheelTimerRef.current = null }, 220)
    if (delta > 0) goNextPage()
    else goPrevPage()
  }, [activeDrawerOpen, goNextPage, goPrevPage, settings.pageMode])

  // Sync paginated reading progress + character anchor
  useEffect(() => {
    if (settings.pageMode !== 'paginate') return
    const position = pageCount > 1 ? pageIndex / (pageCount - 1) : 0
    const current = currentRef.current
    if (current && chapter) {
      current.position = position
      if (pageIndex === 0) {
        current.chapterPos = 0
      } else if (viewportRef.current && bodyRef.current && indexedCurrentChapter.paragraphs.length > 0) {
        const vRect = viewportRef.current.getBoundingClientRect()
        const pEls = Array.from(bodyRef.current.querySelectorAll<HTMLElement>('[data-paragraph-index]'))
        const pItems = pEls.map(el => {
          const idx = parseInt(el.getAttribute('data-paragraph-index') || '0', 10)
          const r = el.getBoundingClientRect()
          return { index: idx, rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right } }
        })
        const firstIdx = findFirstFullyVisibleParagraphIndex(pItems, {
          top: vRect.top,
          bottom: vRect.bottom,
          left: vRect.left,
          right: vRect.right,
        })
        const hitPara = indexedCurrentChapter.paragraphs[firstIdx]
        if (hitPara) current.chapterPos = hitPara.charStart
      }
      scheduleSnapshotSync()
      if (position >= 0.7) {
        preloadNextChapter(chapter.index)
      } else if (position <= 0.3) {
        preloadPrevChapter(chapter.index)
      }
      if (timerRef.current === null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          persist()
        }, 1200)
      }
    }
  }, [
    chapter,
    currentRef,
    indexedCurrentChapter.paragraphs,
    pageCount,
    pageIndex,
    persist,
    preloadNextChapter,
    preloadPrevChapter,
    scheduleSnapshotSync,
    settings.pageMode,
    timerRef,
  ])

  return {
    pageIndex,
    setPageIndex,
    pageCount,
    columnWidth,
    stride,
    columnGap,
    isDoubleColumn,
    chapterTurn,
    chapterTurnDirection,
    clearChapterTurn,
    viewportRef,
    bodyRef,
    stagePaginationReanchor,
    goNextPage,
    goPrevPage,
    onWheelPaginate,
  }
}

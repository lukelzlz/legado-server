import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  type TouchEvent as ReactTouchEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  computeReadingBaselineY,
  indexChapterParagraphs,
  resolveTargetScrollY,
  sampleViewportReadingAnchor,
  type IndexedChapterContent,
  type ParagraphDocumentMetric,
  type ParagraphViewportMetric,
} from '../../../../readerProgressAnchor'
import {
  buildPrefetchQueue,
  chapterIndexAtViewportTop,
  computeExplicitPrependScrollY,
  computeFirstRenderedIndex,
  initAnchorStream,
  isTopPullPrependGesture,
  keepRenderedDistance,
  planPlaceholders,
  shouldAppendDownstream,
  trimStreamOnReflow,
  type ScrollStreamSlot,
} from '../../../../readerScrollStream'
import { scrollPosition, type ReaderSettings } from '../../../../readerSettings'
import { toast } from '../../../../Toast'
import type { CurrentReadingPosition, OpenBook, ScrollStreamEntry } from '../types'

const SCROLL_DEBUG_KEY = 'legado-scroll-debug'

export interface UseScrollStreamOptions {
  currentBook: OpenBook
  chapterIndex: number
  setChapterIndex: Dispatch<SetStateAction<number>>
  settings: ReaderSettings
  content: string
  loading: boolean
  message: string
  isCurrentChapterLoaded: boolean
  indexedCurrentChapter: IndexedChapterContent
  paragraphs: string[]
  preloadedContentRef: MutableRefObject<Map<string, string>>
  currentRef: MutableRefObject<CurrentReadingPosition | null>
  timerRef: MutableRefObject<number | null>
  targetInitialPageRef: MutableRefObject<'first' | 'last' | null>
  initialPagePositionRef: MutableRefObject<number | null>
  initialChapterPosRef: MutableRefObject<number | null>
  streamAdvanceRef: MutableRefObject<boolean>
  autoPlayNextChapterRef: MutableRefObject<boolean>
  bookmarkJumpTick: number
  illustrationLayoutTick: number
  loadChapterText: (index: number) => Promise<string | null>
  preloadNextChapter: (index: number) => void
  preloadPrevChapter: (index: number) => void
  scheduleSnapshotSync: () => void
  persist: () => void
  stopTts: () => void
  stopAllEngines: () => void
  showBoundaryNotice: (msg: string) => void
  triggerBookmarkJumpTick: () => void
}

/**
 * Headless continuous-scroll stream controller (ADR-039).
 * Strictly preserves:
 * - Zero `window.scrollTo` during scrolling
 * - Exact-height measured placeholders (`scrollHeightsRef`)
 * - Explicit "Load Previous Chapter" trigger + touch top-pull gesture
 * - Dual-track `chapterPos` + `scrollPosition` anchor sampling & reflow re-anchoring
 * - Book identity reset on `sourceId` OR `bookUrl` change (Bug #3 fix)
 */
export function useScrollStream({
  currentBook,
  chapterIndex,
  setChapterIndex,
  settings,
  content,
  loading,
  message,
  isCurrentChapterLoaded,
  indexedCurrentChapter,
  paragraphs,
  preloadedContentRef,
  currentRef,
  timerRef,
  targetInitialPageRef,
  initialPagePositionRef,
  initialChapterPosRef,
  streamAdvanceRef,
  autoPlayNextChapterRef,
  bookmarkJumpTick,
  illustrationLayoutTick,
  loadChapterText,
  preloadNextChapter,
  preloadPrevChapter,
  scheduleSnapshotSync,
  persist,
  stopTts,
  stopAllEngines,
  showBoundaryNotice,
  triggerBookmarkJumpTick,
}: UseScrollStreamOptions) {
  const { t } = useTranslation()

  const [scrollChapters, setScrollChapters] = useState<Map<number, IndexedChapterContent>>(() => new Map())
  const [scrollPlaceholders, setScrollPlaceholders] = useState<Set<number>>(() => new Set())
  const [scrollStream, setScrollStream] = useState<{ head: number; tail: number }>(() =>
    initAnchorStream(chapterIndex, currentBook.chapters.length),
  )
  const [scrollChapterErrors, setScrollChapterErrors] = useState<Map<number, string>>(() => new Map())
  const [prependingPrev, setPrependingPrev] = useState(false)
  const [topPullDistance, setTopPullDistance] = useState(0)

  const scrollHeightsRef = useRef<Map<number, number>>(new Map())
  const appendingTailRef = useRef(false)
  const prependingPrevRef = useRef(false)
  const lastScrollYRef = useRef(0)
  const topTouchRef = useRef<{ startX: number; startY: number; startScrollY: number; rawDy: number; rawDx: number } | null>(null)
  const pendingPrependAnchorRef = useRef<{ anchorIndex: number; anchorTopBefore: number } | null>(null)
  const scrollWindowRef = useRef<HTMLDivElement | null>(null)
  const lastScrollContainerWidthRef = useRef<number>(0)
  const scrollSectionRefs = useRef(new Map<number, HTMLElement>())
  const scrollSectionRefCallbacks = useRef(new Map<number, (el: HTMLElement | null) => void>())

  const getScrollSectionRef = useCallback((index: number) => {
    const existing = scrollSectionRefCallbacks.current.get(index)
    if (existing) return existing
    let lastNode: HTMLElement | null = null
    let callback: (el: HTMLElement | null) => void
    callback = el => {
      if (el) {
        lastNode = el
        scrollSectionRefs.current.set(index, el)
      } else {
        if (scrollSectionRefs.current.get(index) === lastNode) scrollSectionRefs.current.delete(index)
        if (scrollSectionRefCallbacks.current.get(index) === callback) scrollSectionRefCallbacks.current.delete(index)
      }
    }
    scrollSectionRefCallbacks.current.set(index, callback)
    return callback
  }, [])

  const upsertScrollChapter = useCallback((index: number, rawText: string) => {
    const indexed = indexChapterParagraphs(rawText)
    setScrollChapters(prev => {
      const existing = prev.get(index)
      if (existing && existing.totalLength === indexed.totalLength && existing.paragraphs.length === indexed.paragraphs.length) {
        return prev
      }
      const next = new Map(prev)
      next.set(index, indexed)
      return next
    })
  }, [])

  const resetStreamForChapter = useCallback((targetChapterIndex: number, totalChapters: number, clearChapters = false) => {
    scrollHeightsRef.current.clear()
    appendingTailRef.current = false
    if (clearChapters) setScrollChapters(new Map())
    setScrollPlaceholders(new Set())
    setScrollChapterErrors(new Map())
    setScrollStream(initAnchorStream(targetChapterIndex, totalChapters))
  }, [])

  // Bug #3 fix: reset stream whenever `sourceId` OR `bookUrl` changes
  const bookIdentity = `${currentBook.details.sourceId}::${currentBook.bookUrl}`
  const streamBookIdentityRef = useRef(bookIdentity)
  useEffect(() => {
    if (streamBookIdentityRef.current === bookIdentity) return
    streamBookIdentityRef.current = bookIdentity
    resetStreamForChapter(chapterIndex, currentBook.chapters.length, true)
  }, [bookIdentity, chapterIndex, currentBook.chapters.length, resetStreamForChapter])

  // Sync current chapter into stream and run prioritized prefetch queue
  useEffect(() => {
    if (settings.pageMode !== 'scroll') return
    if (isCurrentChapterLoaded && content) {
      upsertScrollChapter(chapterIndex, content)
      setScrollPlaceholders(prev => {
        if (!prev.has(chapterIndex)) return prev
        const next = new Set(prev)
        next.delete(chapterIndex)
        return next
      })
    }

    const queue = buildPrefetchQueue(chapterIndex, scrollStream, currentBook.chapters.length)
    if (queue.length === 0) return
    let cancelled = false
    const run = async () => {
      for (const idx of queue) {
        if (cancelled) return
        const text = await loadChapterText(idx)
        if (cancelled || text === null) continue
        if (idx >= scrollStream.head && idx <= scrollStream.tail) {
          upsertScrollChapter(idx, text)
        }
      }
    }
    void run()
    return () => { cancelled = true }
  }, [chapterIndex, content, currentBook.chapters.length, isCurrentChapterLoaded, loadChapterText, scrollStream, settings.pageMode, upsertScrollChapter])

  // Downward back-pressured append
  const maybeAppendDownstream = useCallback((overrideIdx?: number) => {
    if (settings.pageMode !== 'scroll') return
    const total = currentBook.chapters.length
    const tail = scrollStream.tail
    if (total === 0 || tail < 0 || tail >= total - 1) return
    if (appendingTailRef.current) return
    const nextIdx = overrideIdx ?? (tail + 1)
    if (nextIdx !== tail + 1 || nextIdx >= total) return
    if (overrideIdx === undefined && scrollChapterErrors.has(nextIdx)) return
    if (!scrollChapters.has(tail) && !scrollPlaceholders.has(tail)) return

    if (overrideIdx === undefined) {
      const tailEl = scrollSectionRefs.current.get(tail)
      const scrollport = scrollWindowRef.current
      if (!tailEl || !scrollport) return
      const tailBottom = tailEl.getBoundingClientRect().bottom - scrollport.getBoundingClientRect().top
      if (!shouldAppendDownstream(tailBottom, scrollport.clientHeight)) return
    }

    const nextChapter = currentBook.chapters[nextIdx]
    if (!nextChapter) return

    if (overrideIdx !== undefined) {
      setScrollChapterErrors(prev => {
        if (!prev.has(nextIdx)) return prev
        const next = new Map(prev)
        next.delete(nextIdx)
        return next
      })
    }

    const preloaded = preloadedContentRef.current.get(nextChapter.url)
    if (preloaded !== undefined) {
      upsertScrollChapter(nextIdx, preloaded)
      setScrollStream(prev => ({ head: prev.head, tail: Math.max(prev.tail, nextIdx) }))
      return
    }

    appendingTailRef.current = true
    setScrollStream(prev => ({ head: prev.head, tail: Math.max(prev.tail, nextIdx) }))
    void loadChapterText(nextIdx)
      .then(text => {
        if (text === null) {
          setScrollStream(prev => (prev.tail === nextIdx ? { head: prev.head, tail: Math.max(prev.head, nextIdx - 1) } : prev))
          setScrollChapterErrors(prev => {
            const next = new Map(prev)
            next.set(nextIdx, t('reader.cannotReadContent', '无法读取正文'))
            return next
          })
          return
        }
        upsertScrollChapter(nextIdx, text)
        setScrollChapterErrors(prev => {
          if (!prev.has(nextIdx)) return prev
          const next = new Map(prev)
          next.delete(nextIdx)
          return next
        })
      })
      .finally(() => {
        appendingTailRef.current = false
      })
  }, [currentBook.chapters, loadChapterText, preloadedContentRef, scrollChapterErrors, scrollChapters, scrollPlaceholders, scrollStream.tail, settings.pageMode, t, upsertScrollChapter])

  // Auto-check downstream append after layout for short chapters
  useEffect(() => {
    if (settings.pageMode !== 'scroll') return
    const raf = window.requestAnimationFrame(() => {
      maybeAppendDownstream()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [maybeAppendDownstream, scrollChapters, scrollStream.tail, settings.pageMode])

  // Exact-height placeholder collapse / restore (zero scrollTo)
  const syncScrollPlaceholders = useCallback(() => {
    if (settings.pageMode !== 'scroll') return
    if (scrollStream.tail < scrollStream.head) return

    const scrollport = scrollWindowRef.current
    if (!scrollport) return
    const viewportHeight = scrollport.clientHeight
    const viewportTop = scrollport.getBoundingClientRect().top
    const keepDistance = keepRenderedDistance(viewportHeight)
    const slots: Array<{ index: number; top: number; height: number }> = []
    for (let index = scrollStream.head; index <= scrollStream.tail; index++) {
      const el = scrollSectionRefs.current.get(index)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      slots.push({ index, top: rect.top - viewportTop, height: rect.height })
      if (scrollChapters.has(index) && !scrollPlaceholders.has(index) && rect.height > 0) {
        scrollHeightsRef.current.set(index, rect.height)
      }
    }
    const firstRendered = computeFirstRenderedIndex(slots, keepDistance)
    if (!Number.isFinite(firstRendered)) return

    const modes: ScrollStreamSlot[] = slots.map(slot => ({
      index: slot.index,
      mode: scrollPlaceholders.has(slot.index) ? 'placeholder' : 'text',
      height: scrollHeightsRef.current.get(slot.index) ?? slot.height,
    }))
    const plan = planPlaceholders(modes, firstRendered, new Set(scrollHeightsRef.current.keys()))
    const toCollapse = plan.toPlaceholder.filter(idx => idx !== chapterIndex)

    const restore = new Map<number, IndexedChapterContent>()
    for (const index of plan.toText) {
      if (scrollChapters.has(index)) continue
      const ch = currentBook.chapters[index]
      if (!ch) continue
      const cached = preloadedContentRef.current.get(ch.url)
      if (cached === undefined) {
        void loadChapterText(index).then(text => {
          if (text !== null) upsertScrollChapter(index, text)
        })
        continue
      }
      restore.set(index, indexChapterParagraphs(cached))
    }
    const backToText = plan.toText.filter(index => scrollChapters.has(index) || restore.has(index))
    if (toCollapse.length === 0 && backToText.length === 0) return

    if (restore.size > 0) {
      setScrollChapters(prev => {
        const next = new Map(prev)
        for (const [index, indexed] of restore) next.set(index, indexed)
        return next
      })
    }

    setScrollPlaceholders(prev => {
      const next = new Set(prev)
      for (const index of toCollapse) next.add(index)
      for (const index of backToText) next.delete(index)
      if (next.size === prev.size) {
        let same = true
        for (const index of next) if (!prev.has(index)) { same = false; break }
        if (same) return prev
      }
      return next
    })
  }, [chapterIndex, currentBook.chapters, loadChapterText, preloadedContentRef, scrollChapters, scrollPlaceholders, scrollStream.head, scrollStream.tail, settings.pageMode, upsertScrollChapter])

  useLayoutEffect(() => {
    syncScrollPlaceholders()
  }, [syncScrollPlaceholders, illustrationLayoutTick])

  // Explicit "Load Previous Chapter" prepend
  const handlePrependPrevChapter = useCallback(async () => {
    if (settings.pageMode !== 'scroll') return
    const currentHead = scrollStream.head
    if (currentHead <= 0) {
      showBoundaryNotice(t('reader.firstChapter', '已是第一章'))
      return
    }
    if (prependingPrevRef.current) return
    const targetIdx = currentHead - 1
    const targetChapter = currentBook.chapters[targetIdx]
    if (!targetChapter) return

    prependingPrevRef.current = true
    setPrependingPrev(true)
    try {
      const text = await loadChapterText(targetIdx)
      if (text === null) {
        toast.error(t('reader.cannotReadContent', '无法读取正文'))
        return
      }
      const headEl = scrollSectionRefs.current.get(currentHead)
      pendingPrependAnchorRef.current = {
        anchorIndex: currentHead,
        anchorTopBefore: headEl ? headEl.getBoundingClientRect().top : 0,
      }
      upsertScrollChapter(targetIdx, text)
      setScrollPlaceholders(prev => {
        if (!prev.has(targetIdx)) return prev
        const next = new Set(prev)
        next.delete(targetIdx)
        return next
      })
      setScrollStream(prev => ({ head: Math.min(prev.head, targetIdx), tail: prev.tail }))
    } finally {
      prependingPrevRef.current = false
      setPrependingPrev(false)
    }
  }, [currentBook.chapters, loadChapterText, scrollStream.head, settings.pageMode, showBoundaryNotice, t, upsertScrollChapter])

  // Pre-paint anchor adjustment after explicit prepend
  useLayoutEffect(() => {
    if (settings.pageMode !== 'scroll') return
    const pending = pendingPrependAnchorRef.current
    if (!pending) return
    const anchorEl = scrollSectionRefs.current.get(pending.anchorIndex)
    pendingPrependAnchorRef.current = null
    const scrollport = scrollWindowRef.current
    if (!anchorEl || !scrollport) return
    const nextY = computeExplicitPrependScrollY({
      currentScrollY: scrollport.scrollTop,
      anchorTopBefore: pending.anchorTopBefore,
      anchorTopAfter: anchorEl.getBoundingClientRect().top,
      viewportHeight: scrollport.clientHeight,
    })
    lastScrollYRef.current = nextY
    scrollport.scrollTo({ top: nextY, behavior: 'auto' })
  }, [scrollStream.head, scrollChapters, settings.pageMode])

  // Reflow re-anchor when typography or container width changes
  const triggerReflowReanchor = useCallback(() => {
    if (settings.pageMode !== 'scroll' || loading) return
    const cur = currentRef.current
    if (!cur) return
    scrollHeightsRef.current.clear()
    setScrollPlaceholders(prev => (prev.size === 0 ? prev : new Set()))
    setScrollStream(prev =>
      trimStreamOnReflow(prev, cur.chapter.index, scrollPlaceholders, new Set(scrollChapters.keys())),
    )
    targetInitialPageRef.current = null
    initialChapterPosRef.current = cur.chapterPos
    initialPagePositionRef.current = cur.position
    triggerBookmarkJumpTick()
  }, [currentRef, initialChapterPosRef, initialPagePositionRef, loading, scrollChapters, scrollPlaceholders, settings.pageMode, targetInitialPageRef, triggerBookmarkJumpTick])

  useEffect(() => {
    if (settings.pageMode !== 'scroll') return
    const winEl = scrollWindowRef.current
    if (!winEl || typeof ResizeObserver === 'undefined') return
    lastScrollContainerWidthRef.current = winEl.clientWidth
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const w = entry.contentRect.width
        if (w > 0 && lastScrollContainerWidthRef.current > 0 && Math.abs(w - lastScrollContainerWidthRef.current) > 2) {
          lastScrollContainerWidthRef.current = w
          triggerReflowReanchor()
        } else if (w > 0) {
          lastScrollContainerWidthRef.current = w
        }
      }
    })
    observer.observe(winEl)
    return () => observer.disconnect()
  }, [settings.pageMode, triggerReflowReanchor])

  // Single-pass initial restore / jump positioning
  useLayoutEffect(() => {
    if (settings.pageMode !== 'scroll' || loading || !content) return
    const targetMode = targetInitialPageRef.current
    const initialPos = initialPagePositionRef.current
    const initialCharPos = initialChapterPosRef.current
    if (targetMode === null && initialPos === null && initialCharPos === null) return

    const el = scrollSectionRefs.current.get(chapterIndex)
      ?? document.querySelector<HTMLElement>(`.reading-scroll-window > .reading-content[data-chapter-index="${chapterIndex}"]`)
    const scrollport = scrollWindowRef.current
    if (!el || !scrollport) return

    const viewportTop = scrollport.getBoundingClientRect().top
    const scrollTop = scrollport.scrollTop
    const indexed = scrollChapters.get(chapterIndex) ?? indexChapterParagraphs(content)
    const sectionRect = el.getBoundingClientRect()
    const sectionTopDocY = sectionRect.top - viewportTop + scrollTop
    const paragraphEls = Array.from(el.querySelectorAll<HTMLElement>('[data-paragraph-index]'))
    if (indexed.paragraphs.length > 0 && paragraphEls.length === 0) return

    const paragraphDocMetrics: ParagraphDocumentMetric[] = paragraphEls.map(node => {
      const idx = parseInt(node.getAttribute('data-paragraph-index') || '0', 10)
      const r = node.getBoundingClientRect()
      return { index: idx, topDocY: r.top - viewportTop + scrollTop, height: r.height }
    })

    const baselineY = computeReadingBaselineY(scrollport.clientHeight)
    const targetScroll = resolveTargetScrollY({
      targetMode,
      chapterPos: initialCharPos,
      scrollPosition: initialPos,
      sectionTopDocY,
      sectionHeight: sectionRect.height,
      paragraphDocMetrics,
      indexed,
      baselineY,
      viewportHeight: scrollport.clientHeight,
    })

    lastScrollYRef.current = targetScroll
    scrollport.scrollTo({ top: targetScroll, behavior: 'auto' })

    const clampedByUnappendedNext =
      scrollport.scrollTop + 4 < targetScroll &&
      chapterIndex < currentBook.chapters.length - 1 &&
      scrollStream.tail <= chapterIndex
    if (!clampedByUnappendedNext) {
      targetInitialPageRef.current = null
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
    }
  }, [bookmarkJumpTick, chapterIndex, content, currentBook.chapters.length, initialChapterPosRef, initialPagePositionRef, loading, scrollChapters, scrollStream, settings.pageMode, targetInitialPageRef])

  // Seamless chapter advance on natural scroll boundary crossing
  const advanceStreamChapter = useCallback((nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= currentBook.chapters.length) return
    const previous = currentRef.current?.chapter
    if (previous && nextIndex === previous.index) return
    const target = currentBook.chapters[nextIndex]
    if (!target) return
    streamAdvanceRef.current = true
    currentRef.current = { chapter: target, position: 0, chapterPos: 0 }
    if (!autoPlayNextChapterRef.current) {
      stopTts()
    } else if (settings.ttsEngine === 'webSpeech') {
      stopAllEngines()
    }
    setChapterIndex(nextIndex)
  }, [autoPlayNextChapterRef, currentBook.chapters, currentRef, setChapterIndex, settings.ttsEngine, stopAllEngines, stopTts, streamAdvanceRef])

  // Scroll listener (zero window.scrollTo during scroll)
  useEffect(() => {
    if (settings.pageMode !== 'scroll') return
    const scrollport = scrollWindowRef.current
    if (!scrollport) return
    let rafId: number | null = null
    const onScroll = () => {
      if (rafId !== null) return
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        if (!currentRef.current) return
        const currentY = scrollport.scrollTop
        const scrollDelta = currentY - lastScrollYRef.current
        lastScrollYRef.current = currentY
        const clientHeight = scrollport.clientHeight
        const viewportTopThreshold = scrollport.getBoundingClientRect().top + computeReadingBaselineY(clientHeight)

        const slots: Array<{ index: number; top: number }> = []
        for (let idx = scrollStream.head; idx <= scrollStream.tail; idx++) {
          const el = scrollSectionRefs.current.get(idx)
          if (!el || !el.isConnected) continue
          slots.push({ index: idx, top: el.getBoundingClientRect().top })
        }

        const atTop = chapterIndexAtViewportTop(slots, viewportTopThreshold)
        if (atTop !== null && atTop !== currentRef.current.chapter.index) {
          const movingBackward = atTop < currentRef.current.chapter.index
          const wrongDirection = (movingBackward && scrollDelta > 0) || (!movingBackward && scrollDelta < 0)
          if (!wrongDirection) advanceStreamChapter(atTop)
        }

        const activeCurrent = currentRef.current
        const activeIdx = activeCurrent.chapter.index
        const sectionEl = scrollSectionRefs.current.get(activeIdx)
          ?? document.querySelector<HTMLElement>(`.reading-scroll-window > .reading-content[data-chapter-index="${activeIdx}"]`)

        if (sectionEl?.isConnected && !scrollPlaceholders.has(activeIdx)) {
          const rect = sectionEl.getBoundingClientRect()
          const indexed = scrollChapters.get(activeIdx)
            ?? (activeIdx === chapterIndex && content ? indexedCurrentChapter : { paragraphs: [], totalLength: 0 })
          const pNodes = sectionEl.querySelectorAll<HTMLElement>('[data-paragraph-index]')
          const paragraphMetrics: ParagraphViewportMetric[] = []
          for (let i = 0; i < pNodes.length; i++) {
            const node = pNodes[i]
            const pIdx = parseInt(node.getAttribute('data-paragraph-index') || String(i), 10)
            const r = node.getBoundingClientRect()
            paragraphMetrics.push({ index: pIdx, top: r.top, height: r.height })
          }
          const sample = sampleViewportReadingAnchor({
            sectionTop: rect.top,
            sectionHeight: rect.height,
            paragraphMetrics,
            indexed,
            baselineY: viewportTopThreshold,
          })
          activeCurrent.position = sample.scrollPosition
          activeCurrent.chapterPos = sample.chapterPos
          if (sample.scrollPosition >= 0.6) preloadNextChapter(activeIdx)
          else if (sample.scrollPosition <= 0.3) preloadPrevChapter(activeIdx)
        } else {
          activeCurrent.position = scrollPosition(currentY, scrollport.scrollHeight, clientHeight)
        }

        maybeAppendDownstream()
        syncScrollPlaceholders()
        scheduleSnapshotSync()

        if (timerRef.current === null) {
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null
            persist()
          }, 1200)
        }
      })
    }
    scrollport.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scrollport.removeEventListener('scroll', onScroll)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [
    advanceStreamChapter,
    chapterIndex,
    content,
    currentRef,
    indexedCurrentChapter,
    maybeAppendDownstream,
    persist,
    preloadNextChapter,
    preloadPrevChapter,
    scheduleSnapshotSync,
    scrollChapters,
    scrollPlaceholders,
    scrollStream.head,
    scrollStream.tail,
    settings.pageMode,
    syncScrollPlaceholders,
    timerRef,
  ])

  // Optional debug sampling (localStorage: legado-scroll-debug = '1')
  useEffect(() => {
    if (typeof localStorage === 'undefined' || localStorage.getItem(SCROLL_DEBUG_KEY) !== '1') return
    const store = ((window as unknown as { __scrollDebug?: unknown[] }).__scrollDebug ??= [])
    const liveEl = scrollSectionRefs.current.get(chapterIndex)
    store.push({
      t: Math.round(performance.now()),
      chapterIndex,
      currentRefIndex: currentRef.current?.chapter.index ?? null,
      chapterPos: currentRef.current?.chapterPos ?? null,
      contentLen: content.length,
      loading,
      msg: message,
      stream: `${scrollStream.head}..${scrollStream.tail}`,
      textCount: scrollChapters.size,
      placeholderCount: scrollPlaceholders.size,
      y: Math.round(scrollWindowRef.current?.scrollTop ?? 0),
      sh: scrollWindowRef.current?.scrollHeight ?? 0,
      liveH: liveEl ? Math.round(liveEl.getBoundingClientRect().height) : null,
    })
    if (store.length > 120) store.splice(0, store.length - 120)
  })

  // Touch pull-to-prepend handlers at top of stream
  const onScrollWindowTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (settings.pageMode !== 'scroll' || scrollStream.head <= 0 || prependingPrevRef.current) return
    if (event.currentTarget.scrollTop > 4 || event.touches.length !== 1) {
      topTouchRef.current = null
      return
    }
    const touch = event.touches[0]
    topTouchRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startScrollY: event.currentTarget.scrollTop,
      rawDy: 0,
      rawDx: 0,
    }
  }, [scrollStream.head, settings.pageMode])

  const onScrollWindowTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    const tracker = topTouchRef.current
    if (!tracker || event.touches.length !== 1) return
    if (event.currentTarget.scrollTop > 4) {
      topTouchRef.current = null
      if (topPullDistance !== 0) setTopPullDistance(0)
      return
    }
    const touch = event.touches[0]
    const dy = touch.clientY - tracker.startY
    const dx = touch.clientX - tracker.startX
    tracker.rawDy = dy
    tracker.rawDx = dx
    if (dy > 6 && dy > Math.abs(dx) * 1.2) {
      setTopPullDistance(Math.min(72, Math.round(dy * 0.5)))
    } else if (topPullDistance !== 0) {
      setTopPullDistance(0)
    }
  }, [topPullDistance])

  const onScrollWindowTouchEnd = useCallback(() => {
    const tracker = topTouchRef.current
    topTouchRef.current = null
    if (topPullDistance !== 0) setTopPullDistance(0)
    if (!tracker) return
    if (isTopPullPrependGesture(tracker.startScrollY, tracker.rawDy, tracker.rawDx)) {
      void handlePrependPrevChapter()
    }
  }, [handlePrependPrevChapter, topPullDistance])

  const scrollEntries = useMemo<ScrollStreamEntry[]>(() => {
    const total = currentBook.chapters.length
    if (total === 0 || scrollStream.tail < scrollStream.head) return []
    const entries: ScrollStreamEntry[] = []
    for (let index = scrollStream.head; index <= scrollStream.tail && index < total; index++) {
      const ch = currentBook.chapters[index]
      if (!ch) continue
      const collapsed = scrollPlaceholders.has(index)
      const chapterData = collapsed ? undefined : scrollChapters.get(index)
      const paraTexts = chapterData ? chapterData.paragraphs.map(p => p.text) : null
      entries.push({
        index,
        title: ch.title,
        paragraphs: paraTexts,
        height: scrollHeightsRef.current.get(index) ?? 0,
        needsDivider: index > scrollStream.head,
        isCurrent: index === chapterIndex,
      })
    }
    return entries
  }, [scrollStream, scrollChapters, scrollPlaceholders, currentBook.chapters, chapterIndex])

  const liveScrollParagraphs = useMemo(() => {
    const inStream = scrollChapters.get(chapterIndex)
    return inStream ? inStream.paragraphs.map(p => p.text) : paragraphs
  }, [scrollChapters, chapterIndex, paragraphs])

  const nextFailedChapterIndex = scrollChapterErrors.has(scrollStream.tail + 1) ? scrollStream.tail + 1 : null
  const scrollTailLoaded = useMemo(() => {
    const tail = scrollStream.tail
    if (tail < 0) return false
    return scrollChapters.has(tail) || scrollPlaceholders.has(tail)
  }, [scrollStream.tail, scrollChapters, scrollPlaceholders])

  return {
    scrollChapters,
    scrollPlaceholders,
    scrollStream,
    scrollChapterErrors,
    scrollEntries,
    liveScrollParagraphs,
    nextFailedChapterIndex,
    scrollTailLoaded,
    prependingPrev,
    topPullDistance,
    scrollWindowRef,
    scrollSectionRefs,
    getScrollSectionRef,
    upsertScrollChapter,
    resetStreamForChapter,
    maybeAppendDownstream,
    handlePrependPrevChapter,
    triggerReflowReanchor,
    onScrollWindowTouchStart,
    onScrollWindowTouchMove,
    onScrollWindowTouchEnd,
  }
}

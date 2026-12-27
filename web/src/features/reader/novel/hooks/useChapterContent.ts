import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type BookmarkRecord, type Chapter, type ReadingProgress, type SearchResult } from '../../../../api'
import { bookmarkOffsetFromPosition, bookmarkPositionFraction, bookmarkSnippet } from '../../../../bookmarkPos'
import { splitParagraphs } from '../../../../readerInteractions'
import { indexChapterParagraphs, shouldPromptRemoteProgress } from '../../../../readerProgressAnchor'
import { clampScrollPosition } from '../../../../readerSettings'
import { updateReaderSnapshotProgress, writeReaderSnapshot } from '../../../../readerSnapshot'
import { switchBookSource } from '../../../../sourceSwitch'
import { matchBestChapter } from '../../../../sourceSwitchRemap'
import { toast } from '../../../../Toast'
import type { CurrentReadingPosition, OpenBook } from '../types'

/** Minimum cooldown between foreground cross-device progress checks (ms). */
const FOREGROUND_PROGRESS_CHECK_COOLDOWN_MS = 15_000

export interface UseChapterContentOptions {
  currentBook: OpenBook
  setCurrentBook: Dispatch<SetStateAction<OpenBook>>
  bookName: string
  chapter: Chapter | undefined
  chapterIndex: number
  setChapterIndex: Dispatch<SetStateAction<number>>
  startIndex: number
  startBookmark?: { chapterIndex: number; chapterPos: number }
  currentRef: MutableRefObject<CurrentReadingPosition | null>
  timerRef: MutableRefObject<number | null>
  targetInitialPageRef: MutableRefObject<'first' | 'last' | null>
  initialPagePositionRef: MutableRefObject<number | null>
  initialChapterPosRef: MutableRefObject<number | null>
  streamAdvanceRef: MutableRefObject<boolean>
  onUpsertScrollChapter: (index: number, rawText: string) => void
  onResetStreamForBookSwitch: (targetChapterIndex: number, chapterCount: number) => void
  onChangeChapter: (nextIndex: number, targetPage?: 'first' | 'last' | 'auto') => void
  onTriggerBookmarkJumpTick: () => void
}

export function useChapterContent({
  currentBook,
  setCurrentBook,
  bookName,
  chapter,
  chapterIndex,
  setChapterIndex,
  startIndex,
  startBookmark,
  currentRef,
  timerRef,
  targetInitialPageRef,
  initialPagePositionRef,
  initialChapterPosRef,
  streamAdvanceRef,
  onUpsertScrollChapter,
  onResetStreamForBookSwitch,
  onChangeChapter,
  onTriggerBookmarkJumpTick,
}: UseChapterContentOptions) {
  const { t } = useTranslation()

  const [content, setContent] = useState('')
  const [loadedChapterUrl, setLoadedChapterUrl] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshingChapter, setRefreshingChapter] = useState(false)
  const [remoteProgressBanner, setRemoteProgressBanner] = useState<ReadingProgress | null>(null)

  const preloadedContentRef = useRef(new Map<string, string>())
  const contentLoadsRef = useRef(new Map<string, Promise<string | null>>())
  const snapshotTimerRef = useRef<number | null>(null)
  const restoredRef = useRef(false)
  const pendingBookmarkJumpRef = useRef<{ chapterIndex: number; chapterPos: number } | null>(startBookmark ?? null)
  const lastSyncedAtRef = useRef<number>(currentBook.progress?.updatedAt || Date.now())
  const dismissedRemoteUpdatedAtRef = useRef<number | null>(null)
  const lastForegroundCheckAtRef = useRef<number>(0)

  // Auto-recover full TOC when opened with <= 1 cached chapters
  useEffect(() => {
    if (currentBook.chapters.length <= 1) {
      void api.chapters(currentBook.details.sourceId, currentBook.bookUrl)
        .then(latestChapters => {
          if (latestChapters.length > currentBook.chapters.length) {
            setCurrentBook(prev => ({ ...prev, chapters: latestChapters }))
          }
        })
        .catch(() => undefined)
    }
  }, [currentBook.bookUrl, currentBook.chapters.length, currentBook.details.sourceId, setCurrentBook])

  const isCurrentChapterLoaded = loadedChapterUrl === chapter?.url && !loading

  const indexedCurrentChapter = useMemo(() => {
    if (!content || !isCurrentChapterLoaded) return { paragraphs: [], totalLength: 0 }
    return indexChapterParagraphs(content)
  }, [content, isCurrentChapterLoaded])

  const paragraphs = useMemo(() => {
    if (!content || !isCurrentChapterLoaded) return []
    return splitParagraphs(content)
  }, [content, isCurrentChapterLoaded])

  const syncSnapshotNow = useCallback(() => {
    const current = currentRef.current
    if (!current || currentBook.chapters.length === 0) return
    if (snapshotTimerRef.current !== null) {
      window.clearTimeout(snapshotTimerRef.current)
      snapshotTimerRef.current = null
    }
    updateReaderSnapshotProgress(currentBook, {
      sourceId: currentBook.details.sourceId,
      bookUrl: currentBook.bookUrl,
      chapterUrl: current.chapter.url,
      chapterIndex: current.chapter.index,
      scrollPosition: clampScrollPosition(current.position),
      chapterTitle: current.chapter.title,
      bookKind: currentBook.bookKind,
      chapterPos: current.chapterPos,
      updatedAt: Date.now(),
    })
  }, [currentBook, currentRef])

  const scheduleSnapshotSync = useCallback(() => {
    if (snapshotTimerRef.current !== null) return
    snapshotTimerRef.current = window.setTimeout(() => {
      snapshotTimerRef.current = null
      syncSnapshotNow()
    }, 300)
  }, [syncSnapshotNow])

  const persist = useCallback(() => {
    const current = currentRef.current
    if (!current) return
    syncSnapshotNow()
    const now = Date.now()
    lastSyncedAtRef.current = Math.max(lastSyncedAtRef.current, now)
    void api.saveProgress(
      currentBook.details.sourceId,
      currentBook.bookUrl,
      current.chapter.url,
      current.chapter.index,
      clampScrollPosition(current.position),
      current.chapter.title,
      undefined,
      currentBook.bookKind,
      current.chapterPos,
    ).then(saved => {
      if (saved?.updatedAt) {
        lastSyncedAtRef.current = Math.max(lastSyncedAtRef.current, saved.updatedAt)
      }
    }).catch(() => undefined)
  }, [currentBook.bookKind, currentBook.bookUrl, currentBook.details.sourceId, currentRef, syncSnapshotNow])

  const flushProgressNow = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const current = currentRef.current
    if (!current) return
    syncSnapshotNow()
    lastSyncedAtRef.current = Date.now()
    api.flushProgressKeepalive({
      sourceId: currentBook.details.sourceId,
      bookUrl: currentBook.bookUrl,
      chapterUrl: current.chapter.url,
      chapterIndex: current.chapter.index,
      scrollPosition: clampScrollPosition(current.position),
      chapterTitle: current.chapter.title,
      bookKind: currentBook.bookKind,
      chapterPos: current.chapterPos,
    })
  }, [currentBook.bookKind, currentBook.bookUrl, currentBook.details.sourceId, currentRef, syncSnapshotNow, timerRef])

  const loadChapterText = useCallback((index: number): Promise<string | null> => {
    const target = currentBook.chapters[index]
    if (!target) return Promise.resolve(null)
    const cached = preloadedContentRef.current.get(target.url)
    if (cached !== undefined) return Promise.resolve(cached)
    const inflight = contentLoadsRef.current.get(target.url)
    if (inflight) return inflight
    const task = api.content(currentBook.details.sourceId, target.url, currentBook.bookUrl)
      .then(result => {
        preloadedContentRef.current.set(target.url, result.content)
        return result.content
      })
      .catch(() => null)
      .finally(() => { contentLoadsRef.current.delete(target.url) })
    contentLoadsRef.current.set(target.url, task)
    return task
  }, [currentBook.bookUrl, currentBook.chapters, currentBook.details.sourceId])

  const preloadNextChapter = useCallback((index: number) => {
    if (!currentBook.chapters[index + 1]) return
    void loadChapterText(index + 1)
  }, [currentBook.chapters, loadChapterText])

  const preloadPrevChapter = useCallback((index: number) => {
    if (!currentBook.chapters[index - 1]) return
    void loadChapterText(index - 1)
  }, [currentBook.chapters, loadChapterText])

  // Load current chapter content
  useEffect(() => {
    let cancelled = false
    if (!chapter) return
    const seamlessShift = streamAdvanceRef.current
    streamAdvanceRef.current = false
    const cachedText = preloadedContentRef.current.get(chapter.url)
    if (cachedText === undefined && !seamlessShift) {
      setLoading(true)
      setContent('')
    }
    setMessage('')
    const applyContent = (nextContent: string) => {
      if (cancelled) return
      preloadedContentRef.current.set(chapter.url, nextContent)
      setContent(nextContent)
      setLoadedChapterUrl(chapter.url)
      onUpsertScrollChapter(chapter.index, nextContent)

      if (seamlessShift) {
        if (!currentRef.current || currentRef.current.chapter.index !== chapter.index) {
          currentRef.current = { chapter, position: 0, chapterPos: 0 }
        }
        initialPagePositionRef.current = null
        initialChapterPosRef.current = null
        setLoading(false)
        return
      }

      const isInitialOpen = !restoredRef.current && chapter.index === startIndex
      let position = isInitialOpen ? currentBook.progress?.scrollPosition ?? 0 : 0
      let resolvedChapterPos: number | null = isInitialOpen && typeof currentBook.progress?.chapterPos === 'number'
        ? currentBook.progress.chapterPos
        : (targetInitialPageRef.current === 'last' ? nextContent.length : 0)

      const pendingJump = pendingBookmarkJumpRef.current
      if (pendingJump && pendingJump.chapterIndex === chapter.index) {
        position = bookmarkPositionFraction(pendingJump.chapterPos, nextContent.length)
        resolvedChapterPos = pendingJump.chapterPos
        pendingBookmarkJumpRef.current = null
      } else if (pendingJump) {
        pendingBookmarkJumpRef.current = null
      }
      if (isInitialOpen && resolvedChapterPos === null && position > 0 && nextContent.length > 0) {
        resolvedChapterPos = null
      } else if (resolvedChapterPos !== null && nextContent.length > 0 && !isInitialOpen && !pendingJump) {
        position = bookmarkPositionFraction(resolvedChapterPos, nextContent.length)
      }

      restoredRef.current = true
      currentRef.current = { chapter, position, chapterPos: resolvedChapterPos }
      initialPagePositionRef.current = position
      initialChapterPosRef.current = resolvedChapterPos
      setLoading(false)
    }

    const preloaded = preloadedContentRef.current.get(chapter.url)
    if (preloaded !== undefined) {
      applyContent(preloaded)
    } else {
      void api.content(currentBook.details.sourceId, chapter.url, currentBook.bookUrl)
        .then(result => applyContent(result.content))
        .catch(error => {
          if (!cancelled) setMessage(error instanceof Error ? error.message : t('reader.cannotReadContent', '无法读取正文'))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }
    return () => {
      cancelled = true
    }
  }, [
    chapter,
    currentBook.bookUrl,
    currentBook.details.sourceId,
    currentBook.progress?.chapterPos,
    currentBook.progress?.scrollPosition,
    currentRef,
    initialChapterPosRef,
    initialPagePositionRef,
    onUpsertScrollChapter,
    startIndex,
    streamAdvanceRef,
    t,
    targetInitialPageRef,
  ])

  // Sync currentRef when chapter changes
  useEffect(() => {
    if (!chapter) return
    const current = currentRef.current
    if (current?.chapter.index === chapter.index) return
    currentRef.current = { chapter, position: 0, chapterPos: 0 }
    syncSnapshotNow()
  }, [chapter, currentRef, syncSnapshotNow])

  // Foreground cross-device progress check + lifecycle keepalive flush
  const checkRemoteProgressOnForeground = useCallback(async () => {
    const now = Date.now()
    if (now - lastForegroundCheckAtRef.current < FOREGROUND_PROGRESS_CHECK_COOLDOWN_MS) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    lastForegroundCheckAtRef.current = now
    try {
      let latest = await api.progress(currentBook.details.sourceId, currentBook.bookUrl).catch(() => undefined)
      if (currentBook.chapters.length > 0) {
        const merged = await api.mergeProgress({
          sourceId: currentBook.details.sourceId,
          bookUrl: currentBook.bookUrl,
          chapters: currentBook.chapters,
          bookKind: currentBook.bookKind,
        }).catch(() => undefined)
        if (merged?.progress && (!latest || merged.progress.updatedAt >= latest.updatedAt || merged.source === 'file')) {
          latest = merged.progress
        }
      }
      const cur = currentRef.current
      if (!cur || !latest) return
      if (
        shouldPromptRemoteProgress(
          {
            chapterIndex: cur.chapter.index,
            chapterPos: cur.chapterPos,
            scrollPosition: cur.position,
            lastSyncedAt: lastSyncedAtRef.current,
          },
          latest,
          dismissedRemoteUpdatedAtRef.current,
        )
      ) {
        setRemoteProgressBanner(latest)
      }
    } catch {
      // silent background check
    }
  }, [currentBook.bookKind, currentBook.bookUrl, currentBook.chapters, currentBook.details.sourceId, currentRef])

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushProgressNow()
      } else if (document.visibilityState === 'visible') {
        void checkRemoteProgressOnForeground()
      }
    }
    const onPageHide = () => {
      flushProgressNow()
    }
    const onWindowFocus = () => {
      void checkRemoteProgressOnForeground()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('focus', onWindowFocus)
      flushProgressNow()
    }
  }, [checkRemoteProgressOnForeground, flushProgressNow])

  const refreshCurrentChapter = useCallback(async () => {
    if (!chapter || refreshingChapter) return
    setRefreshingChapter(true)
    try {
      const result = await api.content(currentBook.details.sourceId, chapter.url, currentBook.bookUrl, undefined, true)
      if (result?.content) {
        preloadedContentRef.current.set(chapter.url, result.content)
        setContent(result.content)
        setLoadedChapterUrl(chapter.url)
        onUpsertScrollChapter(chapter.index, result.content)
        toast.success(t('reader.refreshChapterDone', '当前章节已刷新'))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('reader.refreshChapterFailed', '刷新章节失败'))
    } finally {
      setRefreshingChapter(false)
    }
  }, [chapter, currentBook.bookUrl, currentBook.details.sourceId, onUpsertScrollChapter, refreshingChapter, t])

  const reloadAfterRulesChanged = useCallback(() => {
    if (!chapter) return
    const savedCharPos = currentRef.current?.chapter.index === chapter.index ? currentRef.current.chapterPos : null
    const savedRatio = currentRef.current?.chapter.index === chapter.index ? currentRef.current.position : 0
    preloadedContentRef.current.clear()
    onResetStreamForBookSwitch(chapter.index, currentBook.chapters.length)
    setLoadedChapterUrl('')
    setContent('')
    setLoading(true)
    api.content(currentBook.details.sourceId, chapter.url, currentBook.bookUrl)
      .then(res => {
        preloadedContentRef.current.set(chapter.url, res.content)
        onUpsertScrollChapter(chapter.index, res.content)
        setContent(res.content)
        setLoadedChapterUrl(chapter.url)
        initialChapterPosRef.current = savedCharPos
        initialPagePositionRef.current = savedRatio
      })
      .catch(err => {
        setMessage(err.message || t('reader.chapterLoadFailed', '加载章节内容失败'))
      })
      .finally(() => {
        setLoading(false)
      })
  }, [
    chapter,
    currentBook.bookUrl,
    currentBook.chapters.length,
    currentBook.details.sourceId,
    currentRef,
    initialChapterPosRef,
    initialPagePositionRef,
    onResetStreamForBookSwitch,
    onUpsertScrollChapter,
    t,
  ])

  const addBookmarkHere = useCallback(async (): Promise<BookmarkRecord | null> => {
    if (!chapter || loading || !content) {
      toast.warning(t('reader.bookmarkNeedsContent', '正文还没加载完，稍后再加书签'))
      return null
    }
    const current = currentRef.current
    const position = current?.chapter.index === chapter.index ? clampScrollPosition(current.position) : 0
    const offset = bookmarkOffsetFromPosition(position, content.length)
    try {
      const saved = await api.saveBookmark({
        bookName,
        bookAuthor: currentBook.details.author,
        chapterIndex: chapter.index,
        chapterName: chapter.title,
        chapterPos: offset,
        bookText: bookmarkSnippet(content, offset),
        content: '',
      })
      toast.success(t('reader.bookmarkAdded', '已添加书签'))
      return saved
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.failed', '操作失败'))
      return null
    }
  }, [bookName, chapter, content, currentBook.details.author, currentRef, loading, t])

  const jumpToBookmark = useCallback((bookmark: BookmarkRecord) => {
    if (currentBook.chapters.length === 0) return
    const target = matchBestChapter(currentBook.chapters, bookmark.chapterName ?? undefined, bookmark.chapterIndex).index
    if (target === chapterIndex) {
      if (content) {
        const fraction = bookmarkPositionFraction(bookmark.chapterPos, content.length)
        const current = currentRef.current
        if (current) {
          current.position = fraction
          current.chapterPos = bookmark.chapterPos
        }
        targetInitialPageRef.current = null
        initialChapterPosRef.current = bookmark.chapterPos
        initialPagePositionRef.current = fraction
        onTriggerBookmarkJumpTick()
      } else {
        pendingBookmarkJumpRef.current = { chapterIndex: target, chapterPos: bookmark.chapterPos }
      }
      return
    }
    pendingBookmarkJumpRef.current = { chapterIndex: target, chapterPos: bookmark.chapterPos }
    onChangeChapter(target, 'auto')
  }, [
    chapterIndex,
    content,
    currentBook.chapters,
    currentRef,
    initialChapterPosRef,
    initialPagePositionRef,
    onChangeChapter,
    onTriggerBookmarkJumpTick,
    targetInitialPageRef,
  ])

  const handleJumpToRemoteProgress = useCallback(() => {
    if (!remoteProgressBanner) return
    const target = Math.max(0, Math.min(currentBook.chapters.length - 1, remoteProgressBanner.chapterIndex))
    lastSyncedAtRef.current = Math.max(lastSyncedAtRef.current, remoteProgressBanner.updatedAt || Date.now())
    dismissedRemoteUpdatedAtRef.current = remoteProgressBanner.updatedAt
    const targetCharPos = typeof remoteProgressBanner.chapterPos === 'number' ? remoteProgressBanner.chapterPos : null
    const targetRatio = clampScrollPosition(remoteProgressBanner.scrollPosition)
    setRemoteProgressBanner(null)

    if (target === chapterIndex && content) {
      const fraction = targetCharPos !== null ? bookmarkPositionFraction(targetCharPos, content.length) : targetRatio
      if (currentRef.current) {
        currentRef.current.position = fraction
        currentRef.current.chapterPos = targetCharPos
      }
      targetInitialPageRef.current = null
      initialChapterPosRef.current = targetCharPos
      initialPagePositionRef.current = fraction
      onTriggerBookmarkJumpTick()
      return
    }
    if (targetCharPos !== null) {
      pendingBookmarkJumpRef.current = { chapterIndex: target, chapterPos: targetCharPos }
    }
    onChangeChapter(target, 'auto')
    if (targetCharPos === null) {
      initialPagePositionRef.current = targetRatio
    }
  }, [
    chapterIndex,
    content,
    currentBook.chapters.length,
    currentRef,
    initialChapterPosRef,
    initialPagePositionRef,
    onChangeChapter,
    onTriggerBookmarkJumpTick,
    remoteProgressBanner,
    targetInitialPageRef,
  ])

  const dismissRemoteProgressBanner = useCallback(() => {
    if (remoteProgressBanner) {
      dismissedRemoteUpdatedAtRef.current = remoteProgressBanner.updatedAt
    }
    setRemoteProgressBanner(null)
  }, [remoteProgressBanner])

  /**
   * Bug #3 fix: reset scroll stream & cached text whenever EITHER `bookUrl` OR `sourceId` changes.
   */
  const handleSwitchSource = useCallback(async (chosen: {
    result: SearchResult
    chapters: Chapter[]
    targetChapterIndex: number
  }) => {
    const switched = await switchBookSource(currentBook, chosen, t('common.unknown', '未知书名'))
    const newOpenBook: OpenBook = {
      details: switched.book.details,
      bookUrl: switched.book.bookUrl,
      chapters: switched.book.chapters,
      progress: {
        sourceId: switched.book.details.sourceId,
        bookUrl: switched.book.bookUrl,
        chapterUrl: switched.book.chapters[chosen.targetChapterIndex]?.url || '',
        chapterIndex: chosen.targetChapterIndex,
        scrollPosition: 0,
        updatedAt: Date.now(),
      },
    }

    const identityChanged =
      newOpenBook.bookUrl !== currentBook.bookUrl ||
      newOpenBook.details.sourceId !== currentBook.details.sourceId
    preloadedContentRef.current.clear()
    contentLoadsRef.current.clear()
    if (identityChanged) {
      onResetStreamForBookSwitch(chosen.targetChapterIndex, newOpenBook.chapters.length)
      setLoadedChapterUrl('')
      setContent('')
      setLoading(true)
    }

    setCurrentBook(newOpenBook)
    setChapterIndex(chosen.targetChapterIndex)
    if (newOpenBook.chapters.length > 0) {
      writeReaderSnapshot({ book: newOpenBook, index: chosen.targetChapterIndex })
    }
  }, [currentBook, onResetStreamForBookSwitch, setChapterIndex, setCurrentBook, t])

  return {
    content,
    setContent,
    loadedChapterUrl,
    setLoadedChapterUrl,
    message,
    setMessage,
    loading,
    setLoading,
    refreshingChapter,
    isCurrentChapterLoaded,
    indexedCurrentChapter,
    paragraphs,
    preloadedContentRef,
    remoteProgressBanner,
    syncSnapshotNow,
    scheduleSnapshotSync,
    persist,
    flushProgressNow,
    loadChapterText,
    preloadNextChapter,
    preloadPrevChapter,
    refreshCurrentChapter,
    reloadAfterRulesChanged,
    addBookmarkHere,
    jumpToBookmark,
    handleJumpToRemoteProgress,
    dismissRemoteProgressBanner,
    handleSwitchSource,
  }
}

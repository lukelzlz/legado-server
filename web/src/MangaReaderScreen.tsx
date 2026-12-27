import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type Chapter, type MangaImageItem, type SearchResult } from './api'
import { Icon } from './icons'
import { isLocalBook } from './localBook'
import { clearMangaManifests, getMangaManifest, putMangaManifest, warmChapterImages } from './mangaOffline'
import { OfflineCacheModal } from './OfflineCacheModal'
import { type OpenBook, VirtualChapterList } from './ReaderScreen'
import type { ReaderTheme } from './readerSettings'
import { SourceSwitchModal, notifySourceSwitchFallback, remapChapterAfterSourceSwitch, switchBookSource } from './sourceSwitch'
import { toast } from './Toast'
import { useConfirm } from './ui/ConfirmDialog'
import { ReaderDrawer, ReaderDrawerBackdrop } from './features/reader/shared/ReaderDrawer'
import { ReaderHeader, ReaderIconButton } from './features/reader/shared/ReaderHeader'
import { CacheProgressView, TocCacheFooter } from './features/reader/shared/TocCacheFooter'
import { useReaderChrome } from './features/reader/shared/useReaderChrome'

type MangaReaderScreenProps = {
  openBook: OpenBook
  startIndex: number
  onClose: () => void
  theme: ReaderTheme
}

type MangaFitMode = 'width' | 'original'

type MangaUiSettings = {
  fit: MangaFitMode
  autoHideToolbars: boolean
}

const UI_SETTINGS_KEY = 'legado_manga_ui'
const AUTO_HIDE_DELAY_MS = 3200
const OFFLINE_POLL_MS = 3000
const NEXT_CHAPTER_PREFETCH_RATIO = 0.7

function loadUiSettings(): MangaUiSettings {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(UI_SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MangaUiSettings>
      return { fit: parsed.fit === 'original' ? 'original' : 'width', autoHideToolbars: parsed.autoHideToolbars !== false }
    }
  } catch {
    // ignore storage errors
  }
  return { fit: 'width', autoHideToolbars: true }
}

/**
 * Image frame class controlling 60vh placeholder before load (`is-loaded` collapses placeholder for seamless stitching).
 */
export function mangaImageFrameClass(isLoaded: boolean): string {
  return isLoaded ? 'manga-image-frame is-loaded' : 'manga-image-frame'
}

/**
 * Pure renderer for server prefetch running progress (delegates to shared `CacheProgressView`).
 */
export function mangaCacheProgressMarkup(props: {
  percent: number
  done: number
  planned: number
  serverCachingLabel: string
  unitLabel: string
  cancelLabel: string
  onCancel: () => void
}): React.ReactElement {
  return CacheProgressView(props)
}

export function MangaReaderScreen({ openBook, startIndex, onClose, theme }: MangaReaderScreenProps) {
  const { t } = useTranslation()
  const confirmDialog = useConfirm()

  const [activeBook, setActiveBook] = useState<OpenBook>(openBook)
  const chapters = activeBook.chapters
  const [chapterIndex, setChapterIndex] = useState(() => Math.max(0, Math.min(startIndex, Math.max(0, chapters.length - 1))))
  const [sliderChapterIndex, setSliderChapterIndex] = useState(chapterIndex)
  const [isDraggingSlider, setIsDraggingSlider] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)
  const [images, setImages] = useState<MangaImageItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<Set<number>>(() => new Set())
  const [activeImage, setActiveImage] = useState(0)
  const [showSourceSwitch, setShowSourceSwitch] = useState(false)
  const [chapterQuery, setChapterQuery] = useState('')
  const [settings, setSettings] = useState<MangaUiSettings>(loadUiSettings)
  const [retryTokens, setRetryTokens] = useState<Record<number, number>>({})
  const [loaded, setLoaded] = useState<Set<number>>(() => new Set())
  const [cachedChapters, setCachedChapters] = useState<Set<string>>(() => new Set())
  const [offlineRunning, setOfflineRunning] = useState(false)
  const [prefetchProgress, setPrefetchProgress] = useState<{ done: number; planned: number } | null>(null)
  const [offlineStatsModal, setOfflineStatsModal] = useState(false)
  const [inShelf, setInShelf] = useState(true)
  const [prefetchFailure, setPrefetchFailure] = useState<{ failed: number; reason: string } | null>(null)
  const [offlineSnapshot, setOfflineSnapshot] = useState(false)

  const scrollRef = useRef<HTMLElement | null>(null)
  const imageRefs = useRef<Array<HTMLDivElement | null>>([])
  const restoredRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const prefetchedNextRef = useRef<Set<number>>(new Set())

  const chapter = chapters[chapterIndex]
  const total = images.length
  const loadedCount = loaded.size
  const progressPercent = total > 0 ? Math.round((loadedCount / total) * 100) : 0
  const prefetchPercent = prefetchProgress && prefetchProgress.planned > 0
    ? Math.min(100, Math.round((prefetchProgress.done / prefetchProgress.planned) * 100))
    : 0
  const localBook = isLocalBook({ sourceId: activeBook.details.sourceId, bookUrl: activeBook.bookUrl })

  const chrome = useReaderChrome({
    bookName: activeBook.details.name,
    chapterTitle: chapter?.title,
    serverTitle: t('reader.serverTitle', '阅读服务器'),
    docked: !settings.autoHideToolbars,
    initialToolbarsVisible: true,
    autoHideDelayMs: AUTO_HIDE_DELAY_MS,
    disableEsc: showSourceSwitch || offlineStatsModal,
  })
  const { activeDrawer, setActiveDrawer, toolbarsVisible, revealToolbars, toggleToolbars } = chrome

  const filteredChapters = useMemo(() => {
    const query = chapterQuery.trim()
    if (!query) return chapters
    return chapters.filter(item => item.title.includes(query))
  }, [chapters, chapterQuery])

  const updateSettings = useCallback((patch: Partial<MangaUiSettings>) => {
    setSettings(prev => {
      const next = { ...prev, ...patch }
      try {
        localStorage.setItem(UI_SETTINGS_KEY, JSON.stringify(next))
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])

  // Progress semantics: (activeImage + 1) / total (never pixel offset)
  const persist = useCallback((index: number, imageIndex: number, imageTotal: number) => {
    const target = chapters[index]
    if (!target) return
    const position = imageTotal > 0 ? Math.min(1, Math.max(0, (imageIndex + 1) / imageTotal)) : 0
    void api.saveProgress(
      activeBook.details.sourceId,
      activeBook.bookUrl,
      target.url,
      target.index,
      position,
      target.title,
      undefined,
      activeBook.bookKind ?? 'comic',
    ).catch(() => undefined)
  }, [chapters, activeBook.bookUrl, activeBook.bookKind, activeBook.details.sourceId])

  // Load chapter image manifest (re-runs on chapterIndex OR retryNonce — Bug #2 fix)
  useEffect(() => {
    const target = chapters[chapterIndex]
    if (!target) {
      setImages([])
      setError(t('manga.noChapters', '本书没有可阅读的章节'))
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setFailed(new Set())
    setLoaded(new Set())
    setRetryTokens({})
    setActiveImage(0)
    restoredRef.current = false
    void api.mangaManifest(activeBook.details.sourceId, target.url, activeBook.bookUrl, target.index, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        const list = result?.images ?? []
        setImages(list)
        setOfflineSnapshot(false)
        setFailed(new Set(list.filter(item => item.status === 'failed').map(item => item.index)))
        if (list.length === 0) {
          setError(t('manga.emptyManifest', '图片规则未提取到任何图片，请检查该书源的正文规则'))
        } else {
          persist(chapterIndex, 0, list.length)
          void putMangaManifest({
            sourceId: activeBook.details.sourceId,
            bookUrl: activeBook.bookUrl,
            chapterUrl: target.url,
            chapterIndex: target.index,
            title: target.title,
            images: list,
          })
          void warmChapterImages(list.map(item => item.key), { signal: controller.signal })
        }
        void api.mangaPrefetch(activeBook.details.sourceId, activeBook.bookUrl, target.index, 0).catch(() => undefined)
      })
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return
        const snapshot = await getMangaManifest(activeBook.details.sourceId, target.url)
        if (controller.signal.aborted) return
        if (snapshot && snapshot.images.length > 0) {
          setImages(snapshot.images)
          setFailed(new Set())
          setOfflineSnapshot(true)
          setError('')
          return
        }
        setImages([])
        setOfflineSnapshot(false)
        setError(err instanceof Error ? err.message : t('manga.loadFailed', '图片清单加载失败'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [chapterIndex, retryNonce, chapters, activeBook.details.sourceId, activeBook.bookUrl, persist, t])

  const refreshCachedChapters = useCallback(() => {
    void api.getCachedChapters(activeBook.details.sourceId, activeBook.bookUrl)
      .then(result => setCachedChapters(new Set(result?.cachedChapterUrls ?? [])))
      .catch(() => undefined)
  }, [activeBook.details.sourceId, activeBook.bookUrl])

  useEffect(() => {
    refreshCachedChapters()
  }, [refreshCachedChapters])

  useEffect(() => {
    if (total > 0 && loadedCount === total) refreshCachedChapters()
  }, [total, loadedCount, refreshCachedChapters])

  // Single polling loop while offline prefetch is running
  useEffect(() => {
    if (!offlineRunning) return
    const timer = window.setInterval(() => {
      refreshCachedChapters()
      void api.mangaPrefetchStatus()
        .then(list => {
          const mine = (list ?? []).find(item => item.sourceId === activeBook.details.sourceId && item.bookUrl === activeBook.bookUrl)
          if (mine) {
            setPrefetchProgress({ done: mine.done, planned: mine.planned })
            const failedCount = Number(mine.failed ?? 0)
            setPrefetchFailure(failedCount > 0 ? { failed: failedCount, reason: mine.lastError ?? '' } : null)
          } else {
            setOfflineRunning(false)
            setPrefetchProgress(null)
          }
        })
        .catch(() => undefined)
    }, OFFLINE_POLL_MS)
    return () => window.clearInterval(timer)
  }, [offlineRunning, refreshCachedChapters, activeBook.details.sourceId, activeBook.bookUrl])

  // One-shot initial status check (uses activeBook — Bug #1 fix)
  useEffect(() => {
    let cancelled = false
    void api.mangaPrefetchStatus()
      .then(list => {
        if (cancelled) return
        const mine = (list ?? []).find(item => item.sourceId === activeBook.details.sourceId && item.bookUrl === activeBook.bookUrl)
        if (mine) {
          setOfflineRunning(true)
          setPrefetchProgress({ done: mine.done, planned: mine.planned })
        }
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [activeBook.details.sourceId, activeBook.bookUrl])

  // Bookshelf status & toggle (uses activeBook — Bug #1 fix)
  const refreshShelfState = useCallback(() => {
    void api.bookshelf()
      .then(list => setInShelf(list.some(item => item.sourceId === activeBook.details.sourceId && item.bookUrl === activeBook.bookUrl)))
      .catch(() => undefined)
  }, [activeBook.details.sourceId, activeBook.bookUrl])

  useEffect(() => {
    refreshShelfState()
  }, [refreshShelfState])

  const toggleShelf = useCallback(async () => {
    const details = activeBook.details
    try {
      if (inShelf) {
        const ok = await confirmDialog({
          message: t('shelf.removeFromShelfConfirm', { name: details.name, defaultValue: `移出“${details.name}”将清除书架、阅读进度和缓存封面，确定继续吗？` }),
          tone: 'danger',
        })
        if (!ok) return
        await api.removeFromBookshelf(details.sourceId, activeBook.bookUrl)
        setInShelf(false)
        toast.info(t('reader.removedFromShelfToast', { name: details.name, defaultValue: `《${details.name}》已移出书架` }))
        return
      }
      const fallbackCover = details.coverUrl || details.alternateSources?.find(s => s.coverUrl?.trim())?.coverUrl?.trim()
      await api.addToBookshelf({
        sourceId: details.sourceId,
        bookUrl: activeBook.bookUrl,
        name: details.name,
        author: details.author,
        tocUrl: details.tocUrl,
        coverUrl: fallbackCover || undefined,
        alternateSources: details.alternateSources,
        intro: details.intro,
      })
      setInShelf(true)
      toast.success(t('reader.addedToShelfToast', { name: details.name, defaultValue: `《${details.name}》已加入书架` }))
    } catch {
      toast.error(t('shelf.toggleShelfFailed', '操作书架失败'))
    }
  }, [activeBook, confirmDialog, inShelf, t])

  const requestOffline = useCallback((ahead: number, from = chapterIndex) => {
    const remaining = chapters.length - 1 - from
    const span = Math.min(ahead, Math.max(0, remaining))
    const whole = span >= remaining
    void api.mangaPrefetch(activeBook.details.sourceId, activeBook.bookUrl, Math.max(0, from), span, whole)
      .then(result => {
        if (result?.queued) {
          setOfflineRunning(true)
          setPrefetchProgress(null)
          setPrefetchFailure(null)
          toast.success(
            whole
              ? t('manga.offlineQueuedAll', '已加入整本离线队列（后台缓存，可继续阅读）')
              : t('manga.offlineQueued', { count: span + 1, defaultValue: `已加入离线队列（共 ${span + 1} 章）` }),
          )
        } else {
          toast.info(t('manga.offlineNothing', '没有需要缓存的内容'))
        }
      })
      .catch(() => toast.error(t('manga.offlineFailed', '离线缓存请求失败')))
  }, [chapters.length, chapterIndex, activeBook.details.sourceId, activeBook.bookUrl, t])

  const handleSwitchSource = useCallback(async (chosen: { result: SearchResult; chapters: Chapter[]; targetChapterIndex: number }) => {
    const switched = await switchBookSource(activeBook, chosen, t('common.unknown', '未知书名'))
    const { sourceId, bookUrl } = switched.previous

    setActiveBook(prev => ({ ...prev, ...switched.book }))
    setChapterIndex(switched.targetChapterIndex)
    setOfflineRunning(false)
    prefetchedNextRef.current.clear()

    void clearMangaManifests(sourceId, bookUrl).catch(() => undefined)
    void api.clearImageCache(sourceId, bookUrl).catch(() => undefined)

    notifySourceSwitchFallback(
      remapChapterAfterSourceSwitch(chosen.chapters, chapters[chapterIndex]?.title, chapterIndex),
      t,
    )
  }, [activeBook, chapters, chapterIndex, t])

  const requestOfflineRange = useCallback((fromChapter: number, toChapter: number) => {
    const totalCount = chapters.length
    if (totalCount === 0) return
    const from = Math.min(Math.max(1, Math.floor(fromChapter) || 1), totalCount)
    const to = Math.min(Math.max(from, Math.floor(toChapter) || from), totalCount)
    requestOffline(to - from, from - 1)
  }, [chapters.length, requestOffline])

  // Cancel prefetch without deleting cached images (uses activeBook — Bug #1 fix)
  const cancelOffline = useCallback(async () => {
    try {
      await api.cancelMangaPrefetch(activeBook.details.sourceId, activeBook.bookUrl)
      setOfflineRunning(false)
      setPrefetchProgress(null)
      toast.info(t('reader.cancelledCacheToast', { name: activeBook.details.name, defaultValue: `已取消《${activeBook.details.name}》的离线缓存` }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('reader.cancelCacheFailed', '无法取消缓存'))
    }
  }, [activeBook.details.sourceId, activeBook.bookUrl, activeBook.details.name, t])

  const downloadToDevice = useCallback(() => {
    requestOffline(chapters.length, 0)
  }, [chapters.length, requestOffline])

  // Restore saved image index
  useEffect(() => {
    if (restoredRef.current || loading || total === 0) return
    const progress = openBook.progress
    if (!progress || progress.chapterUrl !== chapter?.url || !progress.scrollPosition) {
      restoredRef.current = true
      return
    }
    const targetIndex = Math.min(total - 1, Math.max(0, Math.round(progress.scrollPosition * total) - 1))
    if (targetIndex <= 0) {
      restoredRef.current = true
      return
    }
    const node = imageRefs.current[targetIndex]
    const hasHeight = Boolean(node && node.offsetHeight > 0)
    if (!hasHeight && loadedCount === 0) return
    restoredRef.current = true
    setActiveImage(targetIndex)
    node?.scrollIntoView?.({ block: 'start' })
  }, [loading, total, loadedCount, openBook.progress, chapter?.url])

  // Scroll listener for active image & 70% next-chapter prefetch
  useEffect(() => {
    const container = scrollRef.current
    if (!container || total === 0) return
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        const anchor = container.scrollTop + container.clientHeight * 0.4
        let current = 0
        for (let i = 0; i < imageRefs.current.length; i++) {
          const node = imageRefs.current[i]
          if (!node) continue
          if (node.offsetTop <= anchor) current = i
          else break
        }
        setActiveImage(current)
        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = window.setTimeout(() => persist(chapterIndex, current, total), 800)
        const scrollable = container.scrollHeight - container.clientHeight
        if (
          scrollable > 0 &&
          container.scrollTop / scrollable >= NEXT_CHAPTER_PREFETCH_RATIO &&
          !prefetchedNextRef.current.has(chapterIndex)
        ) {
          prefetchedNextRef.current.add(chapterIndex)
          if (chapters[chapterIndex + 1]) {
            void api.mangaPrefetch(activeBook.details.sourceId, activeBook.bookUrl, chapterIndex + 1, 0).catch(() => undefined)
          }
        }
      })
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    }
  }, [chapterIndex, total, persist, chapters, activeBook.details.sourceId, activeBook.bookUrl])

  const changeChapter = useCallback((next: number) => {
    if (next < 0 || next >= chapters.length || next === chapterIndex) return
    persist(chapterIndex, activeImage, Math.max(1, total))
    setChapterIndex(next)
    scrollRef.current?.scrollTo({ top: 0 })
    revealToolbars()
  }, [chapters.length, chapterIndex, persist, activeImage, total, revealToolbars])

  useEffect(() => {
    if (!isDraggingSlider) setSliderChapterIndex(chapterIndex)
  }, [chapterIndex, isDraggingSlider])

  const displayChapterIndex = isDraggingSlider ? sliderChapterIndex : chapterIndex
  const displayChapterTitle = chapters[displayChapterIndex]?.title ?? ''

  const handleSliderCommit = () => {
    setIsDraggingSlider(false)
    if (sliderChapterIndex !== chapterIndex && sliderChapterIndex >= 0 && sliderChapterIndex < chapters.length) {
      changeChapter(sliderChapterIndex)
    }
  }

  const retryImage = useCallback((index: number) => {
    setFailed(prev => {
      const next = new Set(prev)
      next.delete(index)
      return next
    })
    setLoaded(prev => {
      const next = new Set(prev)
      next.delete(index)
      return next
    })
    setRetryTokens(prev => ({ ...prev, [index]: (prev[index] ?? 0) + 1 }))
  }, [])

  const markLoaded = useCallback((index: number) => {
    setLoaded(prev => (prev.has(index) ? prev : new Set(prev).add(index)))
  }, [])

  const fitClass = settings.fit === 'original' ? 'is-fit-original' : 'is-fit-width'

  return (
    <main className={`reader-workspace manga-workspace theme-${theme} ${toolbarsVisible ? 'toolbars-open' : 'toolbars-hidden'} ${fitClass}`}>
      <ReaderHeader
        inert={activeDrawer !== null}
        titleTooltip={activeBook.details.name}
        title={
          <>
            {activeBook.details.name}
            {chapter && <small className="manga-header-chapter">{chapter.title}</small>}
          </>
        }
        left={
          <>
            <ReaderIconButton
              label={t('manga.back', '返回')}
              icon="arrowLeft"
              onClick={() => { persist(chapterIndex, activeImage, Math.max(1, total)); onClose() }}
            />
            <ReaderIconButton
              label={t('reader.catalog', '目录')}
              icon="list"
              onClick={() => { chrome.toggleDrawer('toc'); revealToolbars() }}
            />
          </>
        }
        right={
          <>
            {total > 0 && (
              <span className="manga-counter" title={t('manga.imageProgressHint', '已加载图片数 / 总张数')}>
                {loadedCount < total ? `${loadedCount}/${total}` : `${activeImage + 1}/${total}`}
              </span>
            )}
            <ReaderIconButton
              label={t('reader.settings', '阅读设置')}
              icon="settings"
              onClick={() => { chrome.toggleDrawer('settings'); revealToolbars() }}
            />
          </>
        }
      />

      {!loading && !error && total > 0 && loadedCount < total && (
        <div className="manga-progress-bar" role="progressbar" aria-valuenow={progressPercent} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${progressPercent}%` }} />
        </div>
      )}

      {offlineSnapshot && (
        <div className="manga-offline-banner" role="status">
          <Icon name="cloudDownload" />
          <span>{t('manga.offlineBanner', '离线阅读：本章用的是本机已缓存的图片，缺图会明确标出')}</span>
        </div>
      )}

      <ReaderDrawer
        side="left"
        open={activeDrawer === 'toc'}
        onClose={() => setActiveDrawer(null)}
        ariaLabel={t('reader.tocDrawer', '目录抽屉')}
        icon="list"
        title={t('reader.toc', '目录')}
        subtitle={t('reader.totalChapters', { count: chapters.length, defaultValue: `共 ${chapters.length} 章` })}
        closeLabel={t('reader.closeToc', '关闭目录')}
      >
        <div className="chapter-search">
          <Icon name="search" />
          <input
            value={chapterQuery}
            onChange={event => setChapterQuery(event.target.value)}
            placeholder={t('reader.searchChapter', '搜索章节')}
          />
        </div>
        <VirtualChapterList
          chapters={filteredChapters}
          activeChapterIndex={chapterIndex}
          onSelect={index => { changeChapter(index); setActiveDrawer(null) }}
          itemHeight={40}
          overscan={8}
          autoScrollKey={activeDrawer === 'toc' ? 1 : 0}
          cachedUrlsSet={cachedChapters}
        />
        <TocCacheFooter
          cacheTarget="server"
          isLocal={localBook}
          totalChapters={chapters.length}
          serverCaching={offlineRunning}
          serverPercent={prefetchPercent}
          serverDone={prefetchProgress?.done ?? 0}
          serverPlanned={prefetchProgress?.planned ?? 0}
          onCancelServerCache={() => void cancelOffline()}
          includeCurrentButton
          currentButtonLabel={t('manga.offlineCurrent', '本章')}
          currentButtonTitle={t('manga.offlineCurrentTitle', '缓存当前这一章的全部图片')}
          onCacheCurrent={() => requestOffline(0)}
          allButtonTitle={t('manga.offlineAllTitle', '缓存整本漫画（GC 永不自动淘汰）')}
          onCacheNext50={() => requestOffline(50)}
          onCacheNext100={() => requestOffline(100)}
          onCacheAll={() => requestOffline(chapters.length)}
          onCacheCustomRange={(from, to) => requestOfflineRange(from, to)}
          rangeDisabled={offlineRunning}
          onPrimaryCacheAction={downloadToDevice}
          onOpenManageCache={() => setOfflineStatsModal(true)}
          hint={
            offlineRunning
              ? t('manga.offlineRunning', '正在后台缓存，目录里绿点表示该章已可离线阅读')
              : t('manga.offlineHint', { count: cachedChapters.size, defaultValue: `已离线 ${cachedChapters.size} 章 · 绿点表示整章可离线阅读` })
          }
          failureHint={
            prefetchFailure
              ? t('reader.cacheFailedImages', {
                count: prefetchFailure.failed,
                reason: prefetchFailure.reason || t('common.unknownReason', '未知原因'),
                defaultValue: `${prefetchFailure.failed} 张图片缓存失败（最近：${prefetchFailure.reason || '未知原因'}），可稍后重试`,
              })
              : undefined
          }
          inShelf={inShelf}
          onSwitchSource={() => { setActiveDrawer(null); setShowSourceSwitch(true) }}
          onToggleShelf={() => void toggleShelf()}
        />
      </ReaderDrawer>

      <ReaderDrawer
        side="right"
        open={activeDrawer === 'settings'}
        onClose={() => setActiveDrawer(null)}
        ariaLabel={t('manga.settingsDrawer', '漫画设置抽屉')}
        icon="settings"
        title={t('manga.settings', '漫画设置')}
        closeLabel={t('common.close', '关闭')}
      >
        <div className="drawer-scroll-content">
          <section className="setting-section">
            <span className="setting-label">{t('manga.imageFit', '图片适配')}</span>
            <div className="page-modes">
              <button
                type="button"
                className={settings.fit === 'width' ? 'selected' : ''}
                aria-pressed={settings.fit === 'width'}
                onClick={() => updateSettings({ fit: 'width' })}
              >
                {t('manga.fitWidth', '适宽')}
              </button>
              <button
                type="button"
                className={settings.fit === 'original' ? 'selected' : ''}
                aria-pressed={settings.fit === 'original'}
                onClick={() => updateSettings({ fit: 'original' })}
              >
                {t('manga.fitOriginal', '原始尺寸')}
              </button>
            </div>
            <small className="setting-hint">
              {settings.fit === 'width'
                ? t('manga.fitWidthHint', '图片撑满屏幕宽度，适合条漫与单页阅读')
                : t('manga.fitOriginalHint', '按原始像素显示，大图可左右拖动查看细节')}
            </small>
          </section>
          <section className="setting-section">
            <span className="setting-label">{t('manga.immersive', '沉浸阅读')}</span>
            <div className="page-modes">
              <button
                type="button"
                className={settings.autoHideToolbars ? 'selected' : ''}
                aria-pressed={settings.autoHideToolbars}
                onClick={() => updateSettings({ autoHideToolbars: true })}
              >
                {t('manga.autoHideOn', '自动隐藏工具条')}
              </button>
              <button
                type="button"
                className={!settings.autoHideToolbars ? 'selected' : ''}
                aria-pressed={!settings.autoHideToolbars}
                onClick={() => updateSettings({ autoHideToolbars: false })}
              >
                {t('manga.autoHideOff', '常驻显示')}
              </button>
            </div>
            <small className="setting-hint">{t('manga.immersiveHint', '自动隐藏时单击画面可唤出工具条')}</small>
          </section>
        </div>
      </ReaderDrawer>

      {activeDrawer !== null && <ReaderDrawerBackdrop onClose={() => setActiveDrawer(null)} />}

      {showSourceSwitch && (
        <SourceSwitchModal
          bookName={activeBook.details.name}
          author={activeBook.details.author}
          currentSourceId={activeBook.details.sourceId}
          currentBookUrl={activeBook.bookUrl}
          currentChapterTitle={chapter?.title}
          currentChapterIndex={chapterIndex}
          knownAlternateSources={activeBook.details.alternateSources}
          onSwitch={handleSwitchSource}
          onClose={() => setShowSourceSwitch(false)}
        />
      )}

      <section className="manga-scroll" ref={scrollRef} onClick={toggleToolbars}>
        {loading && (
          <div className="reader-loading-container" aria-label={t('manga.loading', '正在加载图片清单')}>
            <div className="reader-loading-badge"><span className="reader-loading-spinner-ring" />{t('manga.loading', '正在加载图片清单')}</div>
          </div>
        )}
        {!loading && error && (
          <div className="manga-error-box">
            <p className="reader-error">{error}</p>
            <div className="manga-error-actions">
              <button type="button" className="subtle-button" onClick={event => { event.stopPropagation(); setRetryNonce(n => n + 1) }}>
                {t('manga.retry', '重试')}
              </button>
              <button type="button" className="subtle-button" onClick={event => { event.stopPropagation(); changeChapter(chapterIndex + 1) }} disabled={chapterIndex >= chapters.length - 1}>
                {t('manga.nextChapter', '下一章')}
              </button>
            </div>
          </div>
        )}
        {!loading && !error && images.map(item => (
          <div
            key={`${item.index}-${retryTokens[item.index] ?? 0}`}
            className={mangaImageFrameClass(loaded.has(item.index))}
            ref={node => { imageRefs.current[item.index] = node }}
            style={item.width && item.height ? { aspectRatio: `${item.width} / ${item.height}`, minHeight: 0 } : undefined}
          >
            {failed.has(item.index) ? (
              <button type="button" className="manga-image-failed" onClick={event => { event.stopPropagation(); retryImage(item.index) }}>
                <Icon name="image" />
                <span>{t('manga.imageFailed', { index: item.index + 1, defaultValue: `第 ${item.index + 1} 张加载失败，点击重试` })}</span>
                <small>
                  {offlineSnapshot
                    ? t('manga.imageMissingOffline', '该图没有缓存到本机（离线状态下拉不到）。联网后重试即可补上。')
                    : t('manga.imageFailedHint', '服务端已尝试带书源的 Referer/Cookie 代抓；反复失败通常意味着该源需要登录，或图床链接已失效')}
                </small>
              </button>
            ) : (
              <img
                src={api.imageUrl(item.key)}
                alt={t('manga.imageAlt', { index: item.index + 1, defaultValue: `第 ${item.index + 1} 张` })}
                loading={item.index < 3 ? 'eager' : 'lazy'}
                decoding="async"
                onLoad={() => markLoaded(item.index)}
                onError={() => setFailed(prev => new Set(prev).add(item.index))}
              />
            )}
          </div>
        ))}
        {!loading && !error && total > 0 && (
          <div className="manga-end-of-chapter">
            <button type="button" className="subtle-button" onClick={event => { event.stopPropagation(); changeChapter(chapterIndex + 1) }} disabled={chapterIndex >= chapters.length - 1}>
              {t('manga.nextChapter', '下一章')}
            </button>
          </div>
        )}
      </section>

      <footer className="reader-floating-footer" inert={activeDrawer !== null} onClick={event => event.stopPropagation()}>
        <div className="reader-chapter-control-bar">
          <button type="button" className="reader-chapter-btn prev" disabled={chapterIndex <= 0} onClick={() => changeChapter(chapterIndex - 1)} aria-label={t('manga.prevChapter', '上一章')}>
            <Icon name="arrowLeft" />
          </button>
          <div className="reader-chapter-slider-wrap">
            <div className="reader-chapter-info">
              <span className="reader-chapter-title">{displayChapterTitle}</span>
              <small>{displayChapterIndex + 1} / {chapters.length}</small>
            </div>
            <input
              type="range"
              className="reader-chapter-slider"
              min={0}
              max={Math.max(0, chapters.length - 1)}
              value={displayChapterIndex}
              onPointerDown={() => setIsDraggingSlider(true)}
              onChange={event => setSliderChapterIndex(Number(event.target.value))}
              onPointerUp={handleSliderCommit}
              onTouchEnd={handleSliderCommit}
              onKeyUp={event => {
                if (event.key === 'Enter' || event.key === ' ') handleSliderCommit()
              }}
              aria-label={t('manga.chapterSlider', '章节进度')}
            />
          </div>
          <button type="button" className="reader-chapter-btn next" disabled={chapterIndex >= chapters.length - 1} onClick={() => changeChapter(chapterIndex + 1)} aria-label={t('manga.nextChapter', '下一章')}>
            <Icon name="arrowRight" />
          </button>
        </div>

        <nav className="mobile-reader-nav manga-mobile-nav" aria-label={t('reader.readingTools', '阅读工具')}>
          <button type="button" className="subtle-button mobile-nav-btn" onClick={() => { chrome.openDrawer('toc'); revealToolbars() }}>
            <Icon name="list" /><span>{t('reader.catalog', '目录')}</span>
          </button>
          <button
            type="button"
            className="subtle-button mobile-nav-btn"
            aria-pressed={settings.fit === 'original'}
            onClick={() => updateSettings({ fit: settings.fit === 'width' ? 'original' : 'width' })}
          >
            <Icon name="image" /><span>{settings.fit === 'width' ? t('manga.fitWidth', '适宽') : t('manga.fitOriginal', '原始尺寸')}</span>
          </button>
          <button type="button" className="subtle-button mobile-nav-btn" onClick={() => { chrome.openDrawer('settings'); revealToolbars() }}>
            <Icon name="settings" /><span>{t('reader.settings', '设置')}</span>
          </button>
        </nav>
      </footer>

      {offlineStatsModal && (
        <OfflineCacheModal
          onClose={() => {
            setOfflineStatsModal(false)
            refreshCachedChapters()
          }}
        />
      )}
    </main>
  )
}

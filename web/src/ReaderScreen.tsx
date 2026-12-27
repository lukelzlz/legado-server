import React, {
  type CSSProperties,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { isLocalBook } from './localBook'
import { getReaderFontFamily, type ReaderSettings } from './readerSettings'
import { PaginatedCanvas } from './features/reader/novel/components/PaginatedCanvas'
import { ReaderFooterBar } from './features/reader/novel/components/ReaderFooterBar'
import { ReaderModals } from './features/reader/novel/components/ReaderModals'
import { ReaderMoreDialog } from './features/reader/novel/components/ReaderMoreDialog'
import { ReaderSettingsDrawer } from './features/reader/novel/components/ReaderSettingsDrawer'
import { ReaderTocDrawer } from './features/reader/novel/components/ReaderTocDrawer'
import { ScrollStreamCanvas } from './features/reader/novel/components/ScrollStreamCanvas'
import { useBookCacheSync } from './features/reader/novel/hooks/useBookCacheSync'
import { useChapterContent } from './features/reader/novel/hooks/useChapterContent'
import { usePagination } from './features/reader/novel/hooks/usePagination'
import { useReaderGestures } from './features/reader/novel/hooks/useReaderGestures'
import { useReaderTts } from './features/reader/novel/hooks/useReaderTts'
import { useScrollStream } from './features/reader/novel/hooks/useScrollStream'
import type { CurrentReadingPosition, OpenBook } from './features/reader/novel/types'
import { ReaderDrawerBackdrop } from './features/reader/shared/ReaderDrawer'
import { ReaderHeader, ReaderIconButton } from './features/reader/shared/ReaderHeader'
import { useReaderChrome } from './features/reader/shared/useReaderChrome'
import { VirtualChapterList, type VirtualChapterListProps } from './features/reader/shared/VirtualChapterList'

export type { OpenBook, VirtualChapterListProps }
export { VirtualChapterList }

type ReaderScreenProps = {
  openBook: OpenBook
  startIndex: number
  settings: ReaderSettings
  onSettingsChange: (next: ReaderSettings) => void
  onClose: () => void
  startBookmark?: { chapterIndex: number; chapterPos: number }
}

export function ReaderScreen({
  openBook,
  startIndex,
  settings,
  onSettingsChange,
  onClose,
  startBookmark,
}: ReaderScreenProps) {
  const { t } = useTranslation()

  const [currentBook, setCurrentBook] = useState<OpenBook>(openBook)
  const [chapterIndex, setChapterIndex] = useState(startIndex)
  const [chapterQuery, setChapterQuery] = useState('')
  const deferredQuery = useDeferredValue(chapterQuery)
  const [illustrationLightbox, setIllustrationLightbox] = useState<{ src: string; alt: string } | null>(null)
  const [illustrationLayoutTick, setIllustrationLayoutTick] = useState(0)
  const [bookmarkJumpTick, setBookmarkJumpTick] = useState(0)
  const [showTtsSettings, setShowTtsSettings] = useState(false)
  const [showSourceSwitch, setShowSourceSwitch] = useState(false)
  const [showReplaceRules, setShowReplaceRules] = useState(false)
  const [offlineStatsModal, setOfflineStatsModal] = useState(false)
  const [showBookmarks, setShowBookmarks] = useState(false)
  const [showContentSearch, setShowContentSearch] = useState(false)

  const moreDialogRef = useRef<HTMLDialogElement>(null)
  const currentRef = useRef<CurrentReadingPosition | null>(null)
  const timerRef = useRef<number | null>(null)
  const targetInitialPageRef = useRef<'first' | 'last' | null>(null)
  const initialPagePositionRef = useRef<number | null>(null)
  const initialChapterPosRef = useRef<number | null>(null)
  const streamAdvanceRef = useRef(false)
  const autoPlayNextChapterRef = useRef(false)

  // Stable bridge refs between peer hooks (eliminates circular dependencies)
  const upsertScrollChapterRef = useRef<(index: number, rawText: string) => void>(() => undefined)
  const resetStreamRef = useRef<(index: number, total: number, clearChapters?: boolean) => void>(() => undefined)
  const changeChapterRef = useRef<(nextIndex: number, targetPage?: 'first' | 'last' | 'auto') => void>(() => undefined)
  const stopTtsRef = useRef<() => void>(() => undefined)
  const stopAllEnginesRef = useRef<() => void>(() => undefined)
  const triggerReflowReanchorRef = useRef<() => void>(() => undefined)
  const showBoundaryNoticeRef = useRef<(msg: string) => void>(() => undefined)

  const safeChapterIndex = Math.max(0, Math.min(Math.max(0, currentBook.chapters.length - 1), chapterIndex))
  const chapter = currentBook.chapters[safeChapterIndex]
  const bookName = currentBook.details.name || t('reader.defaultBookName', '书籍正文')
  const localBook = isLocalBook({ sourceId: currentBook.details.sourceId, bookUrl: currentBook.bookUrl })

  const hasModalOpen =
    showSourceSwitch ||
    showBookmarks ||
    showContentSearch ||
    showTtsSettings ||
    showReplaceRules ||
    offlineStatsModal ||
    Boolean(illustrationLightbox)

  // Unified reader chrome (Esc close, focus restore, document.title, mobile immersive / desktop docked)
  const chrome = useReaderChrome({
    bookName,
    chapterTitle: chapter?.title,
    serverTitle: t('reader.serverTitle', '阅读服务器'),
    docked: settings.dockToolbars,
    initialToolbarsVisible: true,
    disableEsc: hasModalOpen,
  })
  const isEffectiveDocked = !chrome.isMobileViewport && settings.dockToolbars
  const [mobileToolbarsVisible, setMobileToolbarsVisible] = useState(false)
  const toolbarsVisible = isEffectiveDocked
    ? true
    : chrome.isMobileViewport
      ? mobileToolbarsVisible
      : chrome.toolbarsVisible

  const toggleImmersiveToolbars = useCallback(() => {
    if (isEffectiveDocked || chrome.activeDrawer !== null) return
    if (chrome.isMobileViewport) setMobileToolbarsVisible(prev => !prev)
    else chrome.toggleToolbars()
  }, [chrome, isEffectiveDocked])

  const previousDayThemeRef = useRef<Exclude<ReaderSettings['theme'], 'dark' | 'ink'>>(
    settings.theme === 'dark' || settings.theme === 'ink' ? 'light' : settings.theme,
  )
  useEffect(() => {
    if (settings.theme !== 'dark' && settings.theme !== 'ink') {
      previousDayThemeRef.current = settings.theme
    }
  }, [settings.theme])

  const isDarkTheme = settings.theme === 'dark' || settings.theme === 'ink'
  const toggleNightMode = useCallback(() => {
    onSettingsChange({ ...settings, theme: isDarkTheme ? previousDayThemeRef.current : 'dark' })
  }, [isDarkTheme, onSettingsChange, settings])

  const triggerBookmarkJumpTick = useCallback(() => setBookmarkJumpTick(tick => tick + 1), [])
  const onIllustrationSettled = useCallback(() => setIllustrationLayoutTick(tick => tick + 1), [])

  const filteredChapters = useMemo(() => {
    const query = deferredQuery.trim().toLowerCase()
    if (!query) return currentBook.chapters
    const numQuery = /^\d+$/.test(query) ? parseInt(query, 10) : null
    return currentBook.chapters.filter(item => {
      if (item.title.toLowerCase().includes(query)) return true
      if (numQuery !== null && (item.index === numQuery - 1 || item.index === numQuery)) return true
      return false
    })
  }, [deferredQuery, currentBook.chapters])

  const cacheSync = useBookCacheSync({ currentBook, bookName, chapterIndex })

  const chapterState = useChapterContent({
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
    onUpsertScrollChapter: useCallback((idx: number, raw: string) => upsertScrollChapterRef.current(idx, raw), []),
    onResetStreamForBookSwitch: useCallback((idx: number, total: number) => resetStreamRef.current(idx, total, true), []),
    onChangeChapter: useCallback((idx: number, tp?: 'first' | 'last' | 'auto') => changeChapterRef.current(idx, tp), []),
    onTriggerBookmarkJumpTick: triggerBookmarkJumpTick,
  })

  const changeChapter = useCallback((nextIndex: number, targetPage: 'first' | 'last' | 'auto' = 'auto') => {
    if (nextIndex < 0 || nextIndex >= currentBook.chapters.length || nextIndex === chapterIndex) {
      if (nextIndex < 0 || nextIndex >= currentBook.chapters.length) {
        showBoundaryNoticeRef.current(nextIndex < 0 ? t('reader.firstChapter', '已是第一章') : t('reader.lastChapter', '已是最后一章'))
      }
      return
    }
    chapterState.persist()
    if (!autoPlayNextChapterRef.current) stopTtsRef.current()
    else if (settings.ttsEngine === 'webSpeech') stopAllEnginesRef.current()
    targetInitialPageRef.current = targetPage === 'auto' ? null : targetPage
    initialChapterPosRef.current = targetPage === 'first' ? 0 : null
    resetStreamRef.current(nextIndex, currentBook.chapters.length, false)
    chapterState.setLoadedChapterUrl('')
    chapterState.setContent('')
    chapterState.setLoading(true)
    setChapterIndex(nextIndex)
    chrome.closeDrawer()
  }, [chapterIndex, chapterState, chrome, currentBook.chapters.length, settings.ttsEngine, t])

  changeChapterRef.current = changeChapter

  const scroll = useScrollStream({
    currentBook,
    chapterIndex,
    setChapterIndex,
    settings,
    content: chapterState.content,
    loading: chapterState.loading,
    message: chapterState.message,
    isCurrentChapterLoaded: chapterState.isCurrentChapterLoaded,
    indexedCurrentChapter: chapterState.indexedCurrentChapter,
    paragraphs: chapterState.paragraphs,
    preloadedContentRef: chapterState.preloadedContentRef,
    currentRef,
    timerRef,
    targetInitialPageRef,
    initialPagePositionRef,
    initialChapterPosRef,
    streamAdvanceRef,
    autoPlayNextChapterRef,
    bookmarkJumpTick,
    illustrationLayoutTick,
    loadChapterText: chapterState.loadChapterText,
    preloadNextChapter: chapterState.preloadNextChapter,
    preloadPrevChapter: chapterState.preloadPrevChapter,
    scheduleSnapshotSync: chapterState.scheduleSnapshotSync,
    persist: chapterState.persist,
    stopTts: useCallback(() => stopTtsRef.current(), []),
    stopAllEngines: useCallback(() => stopAllEnginesRef.current(), []),
    showBoundaryNotice: useCallback((msg: string) => showBoundaryNoticeRef.current(msg), []),
    triggerBookmarkJumpTick,
  })

  upsertScrollChapterRef.current = scroll.upsertScrollChapter
  resetStreamRef.current = scroll.resetStreamForChapter
  triggerReflowReanchorRef.current = scroll.triggerReflowReanchor

  const pagination = usePagination({
    settings,
    chapter,
    chapterIndex,
    totalChapters: currentBook.chapters.length,
    content: chapterState.content,
    loading: chapterState.loading,
    indexedCurrentChapter: chapterState.indexedCurrentChapter,
    activeDrawerOpen: chrome.activeDrawer !== null,
    bookmarkJumpTick,
    currentRef,
    timerRef,
    targetInitialPageRef,
    initialPagePositionRef,
    initialChapterPosRef,
    changeChapter,
    scheduleSnapshotSync: chapterState.scheduleSnapshotSync,
    preloadNextChapter: chapterState.preloadNextChapter,
    preloadPrevChapter: chapterState.preloadPrevChapter,
    persist: chapterState.persist,
    triggerReflowReanchor: scroll.triggerReflowReanchor,
  })

  const tts = useReaderTts({
    currentBook,
    bookName,
    chapter,
    chapterIndex,
    setChapterIndex,
    settings,
    onSettingsChange,
    content: chapterState.content,
    loading: chapterState.loading,
    loadedChapterUrl: chapterState.loadedChapterUrl,
    paragraphs: chapterState.paragraphs,
    scrollChapters: scroll.scrollChapters,
    scrollWindowRef: scroll.scrollWindowRef,
    scrollSectionRefs: scroll.scrollSectionRefs,
    viewportRef: pagination.viewportRef,
    bodyRef: pagination.bodyRef,
    stride: pagination.stride,
    pageCount: pagination.pageCount,
    setPageIndex: pagination.setPageIndex,
    currentRef,
    streamAdvanceRef,
    autoPlayNextChapterRef,
    persist: chapterState.persist,
    changeChapter,
    preloadNextChapter: chapterState.preloadNextChapter,
  })

  stopTtsRef.current = tts.stopTts
  stopAllEnginesRef.current = tts.stopAllEngines

  const gestures = useReaderGestures({
    pageMode: settings.pageMode,
    loading: chapterState.loading,
    activeDrawerOpen: chrome.activeDrawer !== null,
    hasBlockingOverlay: hasModalOpen || tts.offlineTtsConfirmOpen,
    moreDialogRef,
    scrollWindowRef: scroll.scrollWindowRef,
    chapterIndex,
    totalChapters: currentBook.chapters.length,
    scrollStreamTail: scroll.scrollStream.tail,
    illustrationLightboxOpen: Boolean(illustrationLightbox),
    onCloseIllustrationLightbox: useCallback(() => setIllustrationLightbox(null), []),
    onCloseDrawer: chrome.closeDrawer,
    onToggleToolbars: toggleImmersiveToolbars,
    onChangeChapter: changeChapter,
    onGoPrevPage: pagination.goPrevPage,
    onGoNextPage: pagination.goNextPage,
    onPrependPrevChapter: useCallback(() => void scroll.handlePrependPrevChapter(), [scroll]),
    onAppendDownstream: scroll.maybeAppendDownstream,
  })

  showBoundaryNoticeRef.current = gestures.showBoundaryNotice

  // Re-anchor on typography or pageMode change
  const typographySignature = `${settings.fontSize}|${settings.lineHeight}|${settings.letterSpacing}|${settings.paragraphSpacing}|${settings.contentPadding}|${settings.maxWidth}|${settings.font}|${settings.sidebarPinned}|${settings.columnMode}`
  const prevTypographyRef = useRef(typographySignature)
  useLayoutEffect(() => {
    if (prevTypographyRef.current === typographySignature) return
    prevTypographyRef.current = typographySignature
    if (settings.pageMode === 'paginate') pagination.stagePaginationReanchor()
    else triggerReflowReanchorRef.current()
  }, [pagination, settings.pageMode, typographySignature])

  const prevPageModeRef = useRef(settings.pageMode)
  useLayoutEffect(() => {
    if (prevPageModeRef.current === settings.pageMode) return
    prevPageModeRef.current = settings.pageMode
    const cur = currentRef.current
    if (!cur) return
    targetInitialPageRef.current = null
    initialChapterPosRef.current = cur.chapterPos
    initialPagePositionRef.current = cur.position
    if (settings.pageMode === 'scroll') {
      resetStreamRef.current(cur.chapter.index, currentBook.chapters.length, false)
    }
    triggerBookmarkJumpTick()
  }, [currentBook.chapters.length, settings.pageMode, triggerBookmarkJumpTick])

  const readerStyle = {
    '--reader-font-size': `${settings.fontSize}px`,
    '--reader-line-height': settings.lineHeight,
    '--reader-letter-spacing': `${settings.letterSpacing}px`,
    '--reader-paragraph-spacing': `${settings.paragraphSpacing}em`,
    '--reader-content-padding': `${settings.contentPadding}px`,
    '--reader-max-width': `${settings.maxWidth}px`,
    '--reader-font-family': getReaderFontFamily(settings.font),
  } as CSSProperties

  if (!chapter) {
    return (
      <main className={`reader-workspace theme-${settings.theme}`} style={readerStyle}>
        <div className="reader-empty-chapters">
          <h2>{t('reader.emptyChapters', '目录为空')}</h2>
          <p>{t('reader.emptyChaptersHint', '没有拿到这本书的章节列表，通常是书源规则或目录缓存出了问题。返回书架重试一次，仍不行就换一个书源。')}</p>
          <button type="button" className="primary-button" onClick={() => { tts.stopTts(); onClose() }}>
            {t('reader.backToShelf', '返回书架')}
          </button>
        </div>
      </main>
    )
  }

  const workspaceClassName = [
    'reader-workspace',
    isEffectiveDocked ? 'reader-workspace-docked' : 'reader-workspace-immersive',
    `theme-${settings.theme}`,
    settings.sidebarPinned ? 'sidebar-pinned' : '',
    tts.ttsActive ? 'tts-bar-active' : '',
    !isEffectiveDocked ? (toolbarsVisible ? 'toolbars-open' : 'toolbars-hidden') : '',
  ].filter(Boolean).join(' ')

  return (
    <main className={workspaceClassName} style={readerStyle}>
      <ReaderHeader
        inert={chrome.activeDrawer !== null}
        title={bookName}
        titleTooltip={bookName}
        left={
          <>
            <ReaderIconButton
              label={t('reader.backToShelf', '返回书架')}
              icon="arrowLeft"
              onClick={() => { chapterState.flushProgressNow(); tts.stopTts(); onClose() }}
            />
            <ReaderIconButton
              className="reader-desktop-action reader-toc-toggle-btn"
              label={t('reader.catalog', '目录')}
              icon="list"
              ariaPressed={settings.sidebarPinned}
              onClick={() => {
                if (settings.sidebarPinned) {
                  onSettingsChange({ ...settings, sidebarPinned: false })
                  chrome.closeDrawer()
                } else {
                  chrome.openDrawer('toc')
                }
              }}
            />
            <ReaderIconButton label={t('search.content', '正文搜索')} icon="search" onClick={() => setShowContentSearch(true)} />
          </>
        }
        right={
          <>
            <ReaderIconButton
              className={`reader-desktop-action${chapterState.refreshingChapter ? ' refreshing' : ''}`}
              label={t('reader.refreshChapter', '刷新当前章节')}
              icon="refresh"
              onClick={() => void chapterState.refreshCurrentChapter()}
            />
            <ReaderIconButton className="reader-desktop-action" label={t('reader.switchSource', '切换书源')} icon="compass" onClick={() => setShowSourceSwitch(true)} />
            <ReaderIconButton className="reader-desktop-action" label={t('reader.bookmarks', '书签')} icon="bookmark" onClick={() => setShowBookmarks(true)} />
            <ReaderIconButton className="reader-desktop-action" label={t('reader.settings', '阅读设置')} icon="settings" onClick={() => chrome.openDrawer('settings')} />
            <ReaderIconButton
              label={!tts.ttsActive ? t('reader.readChapter', '朗读本章') : tts.ttsPlayState === 'playing' ? t('reader.pauseReading', '暂停朗读') : t('reader.resumeReading', '继续朗读')}
              icon={tts.ttsActive && tts.ttsPlayState === 'playing' ? 'pause' : 'volume2'}
              onClick={tts.toggleTts}
            />
            <ReaderIconButton className="reader-desktop-action" label={t('common.more', '更多')} icon="more" onClick={() => moreDialogRef.current?.showModal()} />
          </>
        }
      />

      <ReaderTocDrawer
        open={chrome.activeDrawer === 'toc'}
        sidebarPinned={settings.sidebarPinned}
        chapters={currentBook.chapters}
        filteredChapters={filteredChapters}
        chapterIndex={chapterIndex}
        chapterQuery={chapterQuery}
        cachedChapterUrls={cacheSync.cachedChapterUrls}
        localBook={localBook}
        serverCaching={cacheSync.cacheStatus.state === 'caching'}
        serverPercent={cacheSync.cachePercent}
        serverDone={cacheSync.cacheStatus.cached}
        serverPlanned={cacheSync.cacheStatus.total || currentBook.chapters.length}
        localSyncing={cacheSync.localSyncing}
        localSyncCurrent={cacheSync.localSyncProgress.current}
        localSyncTotal={cacheSync.localSyncProgress.total}
        requestingRange={cacheSync.requestingRange}
        inShelf={cacheSync.inShelf}
        onClose={() => {
          if (settings.sidebarPinned) onSettingsChange({ ...settings, sidebarPinned: false })
          chrome.closeDrawer()
        }}
        onTogglePin={() => {
          const sidebarPinned = !settings.sidebarPinned
          onSettingsChange({ ...settings, sidebarPinned })
          chrome.setActiveDrawer(sidebarPinned ? null : 'toc')
        }}
        onChapterQueryChange={setChapterQuery}
        onSelectChapter={index => { changeChapter(index); chrome.closeDrawer() }}
        onCancelServerCache={() => void cacheSync.handleCancelCache()}
        onCancelLocalSync={cacheSync.cancelLocalSync}
        onCacheNext50={() => void cacheSync.handleCacheRange('next50')}
        onCacheNext100={() => void cacheSync.handleCacheRange('next100')}
        onCacheAll={() => void cacheSync.handleCacheRange('all')}
        onCacheCustomRange={(s, e) => void cacheSync.handleCacheRange('custom', s, e)}
        onSyncToLocal={() => void cacheSync.handleSyncToLocal()}
        onOpenManageCache={() => { chrome.closeDrawer(); setOfflineStatsModal(true) }}
        onSwitchSource={() => { chrome.closeDrawer(); setShowSourceSwitch(true) }}
        onToggleShelf={() => void cacheSync.toggleShelf()}
      />

      <ReaderSettingsDrawer
        open={chrome.activeDrawer === 'settings'}
        onClose={chrome.closeDrawer}
        settings={settings}
        onChange={onSettingsChange}
        onOpenReplaceRules={() => setShowReplaceRules(true)}
      />

      {chrome.activeDrawer && <ReaderDrawerBackdrop onClose={chrome.closeDrawer} />}

      <section className="reader-main" inert={chrome.activeDrawer !== null}>
        {settings.pageMode === 'paginate' ? (
          <PaginatedCanvas
            viewportRef={pagination.viewportRef}
            bodyRef={pagination.bodyRef}
            sourceId={currentBook.details.sourceId}
            bookUrl={currentBook.bookUrl}
            chapter={chapter}
            chapterIndex={chapterIndex}
            font={settings.font}
            loading={chapterState.loading}
            message={chapterState.message}
            paragraphs={chapterState.paragraphs}
            pageIndex={pagination.pageIndex}
            pageCount={pagination.pageCount}
            columnWidth={pagination.columnWidth}
            columnGap={pagination.columnGap}
            stride={pagination.stride}
            isDoubleColumn={pagination.isDoubleColumn}
            chapterTurn={pagination.chapterTurn}
            chapterTurnDirection={pagination.chapterTurnDirection}
            ttsActive={tts.ttsActive}
            activeParagraphIndex={tts.activeParagraphIndex}
            activeSentenceText={tts.activeSentenceText}
            onPointerDown={gestures.onPointerDown}
            onPointerUp={gestures.onPointerUp}
            onWheel={pagination.onWheelPaginate}
            onChapterTurnAnimationEnd={pagination.clearChapterTurn}
            onParagraphClick={tts.handleParagraphClick}
            onOpenIllustration={(src, alt) => setIllustrationLightbox({ src, alt })}
            onIllustrationSettled={onIllustrationSettled}
          />
        ) : (
          <ScrollStreamCanvas
            scrollWindowRef={scroll.scrollWindowRef}
            sourceId={currentBook.details.sourceId}
            bookUrl={currentBook.bookUrl}
            chapters={currentBook.chapters}
            chapter={chapter}
            chapterIndex={chapterIndex}
            font={settings.font}
            content={chapterState.content}
            loading={chapterState.loading}
            message={chapterState.message}
            scrollStream={scroll.scrollStream}
            scrollEntries={scroll.scrollEntries}
            liveScrollParagraphs={scroll.liveScrollParagraphs}
            scrollChapterErrors={scroll.scrollChapterErrors}
            nextFailedChapterIndex={scroll.nextFailedChapterIndex}
            scrollTailLoaded={scroll.scrollTailLoaded}
            prependingPrev={scroll.prependingPrev}
            topPullDistance={scroll.topPullDistance}
            ttsActive={tts.ttsActive}
            activeParagraphIndex={tts.activeParagraphIndex}
            activeSentenceText={tts.activeSentenceText}
            getScrollSectionRef={scroll.getScrollSectionRef}
            onPointerDown={gestures.onPointerDown}
            onPointerUp={gestures.onPointerUp}
            onTouchStart={scroll.onScrollWindowTouchStart}
            onTouchMove={scroll.onScrollWindowTouchMove}
            onTouchEnd={scroll.onScrollWindowTouchEnd}
            onPrependPrevChapter={() => void scroll.handlePrependPrevChapter()}
            onRetryDownstream={idx => scroll.maybeAppendDownstream(idx)}
            onOpenSwitchSource={() => setShowSourceSwitch(true)}
            onParagraphClick={tts.handleParagraphClick}
            onOpenIllustration={(src, alt) => setIllustrationLightbox({ src, alt })}
            onIllustrationSettled={onIllustrationSettled}
          />
        )}

        {chapterState.remoteProgressBanner && (
          <div className="reader-remote-progress-banner" role="status">
            <span className="reader-remote-progress-text">
              {t('reader.remoteProgressDetected', {
                title: chapterState.remoteProgressBanner.chapterTitle || currentBook.chapters[chapterState.remoteProgressBanner.chapterIndex]?.title || `#${chapterState.remoteProgressBanner.chapterIndex + 1}`,
                defaultValue: `检测到其他设备已读至《${chapterState.remoteProgressBanner.chapterTitle || currentBook.chapters[chapterState.remoteProgressBanner.chapterIndex]?.title || `#${chapterState.remoteProgressBanner.chapterIndex + 1}`}》`,
              })}
            </span>
            <div className="reader-remote-progress-actions">
              <button type="button" className="subtle-button" onClick={chapterState.dismissRemoteProgressBanner}>{t('reader.stayHere', '留在此处')}</button>
              <button type="button" className="primary-button" onClick={chapterState.handleJumpToRemoteProgress}>{t('reader.jumpToRemoteProgress', '跳转过去')}</button>
            </div>
          </div>
        )}
        {gestures.boundaryMessage && <p className="reader-boundary-message" role="status">{gestures.boundaryMessage}</p>}
      </section>

      <ReaderFooterBar
        chapters={currentBook.chapters}
        chapterIndex={chapterIndex}
        loading={chapterState.loading}
        isDarkTheme={isDarkTheme}
        inert={chrome.activeDrawer !== null}
        onChangeChapter={changeChapter}
        onOpenToc={() => chrome.openDrawer('toc')}
        onOpenSettings={() => chrome.openDrawer('settings')}
        onToggleNightMode={toggleNightMode}
        onOpenMore={() => moreDialogRef.current?.showModal()}
      />

      <ReaderMoreDialog
        dialogRef={moreDialogRef}
        refreshingChapter={chapterState.refreshingChapter}
        onAddBookmark={() => void chapterState.addBookmarkHere()}
        onOpenBookmarks={() => setShowBookmarks(true)}
        onOpenSwitchSource={() => setShowSourceSwitch(true)}
        onRefreshChapter={() => void chapterState.refreshCurrentChapter()}
        onOpenOfflineCache={() => setOfflineStatsModal(true)}
      />

      <ReaderModals
        currentBook={currentBook}
        bookName={bookName}
        chapter={chapter}
        chapterIndex={chapterIndex}
        settings={settings}
        onSettingsChange={onSettingsChange}
        paragraphsCount={chapterState.paragraphs.length}
        showSourceSwitch={showSourceSwitch}
        onCloseSourceSwitch={() => setShowSourceSwitch(false)}
        onSwitchSource={chapterState.handleSwitchSource}
        showBookmarks={showBookmarks}
        onCloseBookmarks={() => setShowBookmarks(false)}
        onAddBookmarkHere={chapterState.addBookmarkHere}
        onJumpToBookmark={chapterState.jumpToBookmark}
        showContentSearch={showContentSearch}
        onCloseContentSearch={() => setShowContentSearch(false)}
        onChangeChapter={changeChapter}
        ttsActive={tts.ttsActive}
        ttsPlayState={tts.ttsPlayState}
        activeParagraphIndex={tts.activeParagraphIndex}
        currentChunkIndex={tts.currentChunkIndex}
        totalChunks={tts.ttsData.chunks.length}
        activeSentenceText={tts.activeSentenceText}
        sleepTimer={tts.sleepTimer}
        onSleepTimerChange={tts.setSleepTimer}
        remainingSeconds={tts.remainingSeconds}
        onToggleTts={tts.toggleTts}
        onPrevChunk={tts.handlePrevChunk}
        onNextChunk={tts.handleNextChunk}
        onPrevChapterTts={tts.handlePrevChapterTts}
        onNextChapterTts={tts.handleNextChapterTts}
        onStopTts={tts.stopTts}
        showTtsSettings={showTtsSettings}
        onOpenTtsSettings={() => setShowTtsSettings(true)}
        onCloseTtsSettings={() => setShowTtsSettings(false)}
        showReplaceRules={showReplaceRules}
        onCloseReplaceRules={() => setShowReplaceRules(false)}
        onRulesChanged={chapterState.reloadAfterRulesChanged}
        offlineStatsModal={offlineStatsModal}
        onCloseOfflineStatsModal={() => { setOfflineStatsModal(false); void cacheSync.syncCacheStatus() }}
        offlineTtsConfirmOpen={tts.offlineTtsConfirmOpen}
        onCancelOfflineTts={() => tts.setOfflineTtsConfirmOpen(false)}
        onConfirmOfflineTts={tts.confirmOfflineWebSpeech}
        illustrationLightbox={illustrationLightbox}
        onCloseIllustrationLightbox={() => setIllustrationLightbox(null)}
      />
    </main>
  )
}

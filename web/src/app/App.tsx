import React, { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type BookDetails, type BookshelfItem, type Chapter, setCsrfToken, type SourceSummary } from '../api'
import { Login } from '../Login'
import { type OpenBook, ReaderScreen } from '../ReaderScreen'
import { MangaReaderScreen } from '../MangaReaderScreen'
import { AudiobookPlayerScreen } from '../AudiobookPlayerScreen'
const VideoPlayerScreen = lazy(() => import('../VideoPlayerScreen').then(m => ({ default: m.VideoPlayerScreen })))
import { loadReaderSettings, type ReaderSettings, saveReaderSettings } from '../readerSettings'
import { syncDocumentTheme } from '../AppHeader'
import { cleanAuthor, cleanTitle } from '../searchFilters'
import { useSearchStore } from '../searchStore'
import { matchBestChapter } from '../sourceSwitchRemap'
import { SubscriptionPage } from '../SubscriptionPage'
import { ReplaceRulesPage } from '../ReplaceRulesPage'
import { BookmarksPage } from '../BookmarksPage'
import { WebDavSettingsPage } from '../WebDavSettingsPage'
import { ExplorePage } from '../ExplorePage'
import { OfflineCacheModal } from '../OfflineCacheModal'
import { PwaManager } from '../PwaManager'
import { ErrorBoundary } from '../ErrorBoundary'
import { flushOfflineProgress } from '../offlineStorage'
import { READER_STORAGE_KEY, readReaderSnapshot } from '../readerSnapshot'
import { toast, ToastContainer } from '../Toast'
import { ConfirmProvider } from '../ui/ConfirmDialog'
import { changeAppLanguage, normalizeLocale } from '../i18n'
import { AppShell } from './AppShell'
import { type AppRoute, navigateToRoute, pageFromHash } from './router'
import { SourcesPage } from '../features/sources/SourcesPage'
import { LibraryPage } from '../features/library/LibraryPage'
import { ShelfPage } from '../features/shelf/ShelfPage'
import { BookDetailPage } from '../features/shelf/BookDetailPage'
import type { BookmarkJumpTarget } from '../features/shelf/shelfHelpers'

export function App() {
  const { t } = useTranslation()
  const [ready, setReady] = useState(false)
  const [authenticated, setAuthenticated] = useState(false)
  const [settings, setSettings] = useState<ReaderSettings>(loadReaderSettings)
  /**
   * 开书快照只解析一次：`reader` 与初始 `page` 都要用它决定「能不能恢复到 #reader」。
   * 不能恢复（0 章 / 缺 chapters / 坏 JSON）时必须当成没有快照处理，并归一化到书架。
   */
  const [restoredReader] = useState(() =>
    typeof sessionStorage !== 'undefined'
      ? readReaderSnapshot(sessionStorage.getItem(READER_STORAGE_KEY))
      : null,
  )
  const [page, setPage] = useState<AppRoute>(() => {
    const fromHash = pageFromHash()
    return fromHash === 'reader' && !restoredReader ? 'shelf' : fromHash
  })
  const [readerReturnPage, setReaderReturnPage] = useState<AppRoute>('shelf')
  const [sources, setSources] = useState<SourceSummary[]>([])
  const [selected, setSelected] = useState<SourceSummary | null>(null)
  const [reader, setReader] = useState(restoredReader)
  const [showOfflineCache, setShowOfflineCache] = useState(false)
  const search = useSearchStore()

  useEffect(() => {
    saveReaderSettings(settings)
    syncDocumentTheme(settings.theme)
    if (settings.theme !== 'auto' || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onSchemeChange = () => {
      syncDocumentTheme('auto')
    }
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onSchemeChange)
      return () => media.removeEventListener('change', onSchemeChange)
    }
    media.addListener?.(onSchemeChange)
    return () => media.removeListener?.(onSchemeChange)
  }, [settings])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onPageHide = () => {
      void api.autoExportBackup('page').catch(() => undefined)
    }
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handleOnline = () => {
      void flushOfflineProgress(async (item) => {
        await api.saveProgress(
          item.sourceId,
          item.bookUrl,
          item.chapterUrl,
          item.chapterIndex,
          item.scrollPosition,
          item.chapterTitle,
          item.positionMs,
          item.bookKind,
          item.chapterPos,
          item.updatedAt,
        )
      })
    }
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [])

  useEffect(() => {
    void api.session().then(async result => {
      setAuthenticated(result.authenticated)
      setCsrfToken(result.csrfToken ?? null)
      if (result.authenticated) {
        void api.sources().then(setSources).catch(() => undefined)
        try {
          const locRes = await api.getLocale()
          if (locRes?.locale) {
            await changeAppLanguage(normalizeLocale(locRes.locale))
          }
        } catch {
          // Ignore locale sync errors
        }
      }
    }).finally(() => setReady(true))
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    // 打开站点根地址默认停在书架，并规范化地址栏
    if (!location.hash && !reader) navigateToRoute('shelf', { replace: true })
    const sync = () => setPage(pageFromHash())
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  useEffect(() => {
    if (reader || typeof sessionStorage === 'undefined') return
    if (sessionStorage.getItem(READER_STORAGE_KEY) !== null) sessionStorage.removeItem(READER_STORAGE_KEY)
    if (pageFromHash() === 'reader') {
      navigateToRoute('shelf', { replace: true })
      setPage('shelf')
    }
  }, [page, reader])

  const navigate = (next: AppRoute) => {
    if (next === 'reader' && !reader) return
    navigateToRoute(next)
    setPage(next)
  }

  const openReader = (book: OpenBook, index: number, origin: AppRoute = 'library', bookmark?: BookmarkJumpTarget) => {
    if (!Array.isArray(book.chapters) || book.chapters.length === 0) {
      toast.error(t('reader.emptyChaptersHint', '没有拿到这本书的章节列表，通常是书源规则或目录缓存出了问题。返回书架重试一次，仍不行就换一个书源。'))
      if (pageFromHash() === 'reader') {
        const fallback: AppRoute = origin === 'reader' ? 'shelf' : origin
        navigateToRoute(fallback, { replace: true })
        setPage(fallback)
      }
      return
    }
    const value = bookmark ? { book, index, bookmark } : { book, index }
    setReader(value)
    setReaderReturnPage(origin)
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(READER_STORAGE_KEY, JSON.stringify({ book, index }))
    }
    navigateToRoute('reader')
    setPage('reader')
  }

  const openShelfItem = async (item: BookshelfItem, bookmark?: BookmarkJumpTarget) => {
    const readerOrigin: AppRoute = pageFromHash() === 'detail' ? 'detail' : 'shelf'
    const fallbackCover = item.coverKey
      ? api.cover(item.coverKey)
      : (item.alternateSources?.find(s => s.coverUrl?.trim())?.coverUrl?.trim() || item.coverUrl || undefined)
    const safeDetails: BookDetails = {
      sourceId: item.sourceId,
      name: cleanTitle(item.name) || item.name,
      author: cleanAuthor(item.author) || item.author,
      coverUrl: fallbackCover,
      intro: undefined,
      tocUrl: item.tocUrl,
      bookKind: item.bookKind,
      alternateSources: item.alternateSources,
    }

    try {
      const [initialChapters, progress] = await Promise.all([
        api.chapters(safeDetails.sourceId, safeDetails.tocUrl),
        api.progress(safeDetails.sourceId, item.bookUrl).catch(() => undefined),
      ])
      let chapters = initialChapters
      if (chapters.length === 0 && item.bookUrl && item.bookUrl !== safeDetails.tocUrl) {
        chapters = await api.chapters(safeDetails.sourceId, item.bookUrl).catch(() => chapters)
      }

      let mergedProgress = progress
      try {
        const merged = await api.mergeProgress({
          sourceId: safeDetails.sourceId,
          bookUrl: item.bookUrl,
          chapters,
          bookKind: item.bookKind,
        })
        if (merged?.progress) mergedProgress = merged.progress
      } catch {
        // Ignore progress file merge error
      }

      const resumeIdx = mergedProgress?.chapterIndex ?? item.chapterIndex ?? 0
      const jump = bookmark
        ? (() => {
            const matched = matchBestChapter(chapters, bookmark.chapterName ?? undefined, bookmark.chapterIndex).index
            const index = Math.max(0, Math.min(matched, chapters.length - 1))
            return { index, bookmark: { chapterIndex: chapters[index]?.index ?? index, chapterPos: bookmark.chapterPos } }
          })()
        : null
      openReader({
        details: safeDetails,
        bookUrl: item.bookUrl,
        chapters,
        bookKind: item.bookKind,
        progress: mergedProgress || (item.chapterIndex !== undefined ? {
          sourceId: item.sourceId,
          bookUrl: item.bookUrl,
          chapterUrl: chapters[resumeIdx]?.url || '',
          chapterIndex: resumeIdx,
          scrollPosition: item.scrollPosition ?? 0,
          chapterPos: item.chapterPos ?? null,
          updatedAt: item.lastReadAt,
        } : undefined),
      }, jump?.index ?? resumeIdx, readerOrigin, jump?.bookmark)
    } catch {
      const resumeIdx = item.chapterIndex ?? 0
      const fallbackChapters: Chapter[] = [
        { index: resumeIdx, title: t('shelf.chapterAt', '第 {{count}} 章', { count: resumeIdx + 1 }), url: item.tocUrl },
      ]
      openReader({
        details: safeDetails,
        bookUrl: item.bookUrl,
        chapters: fallbackChapters,
        progress: {
          sourceId: item.sourceId,
          bookUrl: item.bookUrl,
          chapterUrl: item.tocUrl,
          chapterIndex: resumeIdx,
          scrollPosition: item.scrollPosition ?? 0,
          chapterPos: item.chapterPos ?? null,
          updatedAt: item.lastReadAt,
        },
        bookKind: item.bookKind,
      }, resumeIdx, readerOrigin)
      toast.warning(t('reader.slowSourceOfflineFallback', '书源网络较慢，已为您进入离线阅读模式'))
    }
  }

  const openBookmarkTarget = async (target: {
    bookName: string
    bookAuthor?: string | null
    chapterIndex: number
    chapterPos: number
  }) => {
    const normalize = (value?: string | null) => (value ?? '').replace(/\s+/g, '').trim()
    try {
      const shelf = await api.bookshelf()
      const author = normalize(target.bookAuthor)
      const name = normalize(target.bookName)
      const item = shelf.find(entry =>
        normalize(entry.name) === name
        && (author === '' ? normalize(entry.author) === '' : normalize(entry.author) === author))
        ?? shelf.find(entry => normalize(entry.name) === name)
      if (!item) {
        toast.error(t('bookmarks.notInShelf', '这本书不在书架里，无法跳转（书签仍保留）'))
        return
      }
      await openShelfItem(item, { chapterIndex: target.chapterIndex, chapterPos: target.chapterPos })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.failed', '操作失败'))
    }
  }

  const logout = async () => {
    try {
      await api.logout()
    } finally {
      setCsrfToken(null)
      setAuthenticated(false)
    }
  }

  const refreshSources = () => {
    void api.sources().then(setSources).catch(() => undefined)
  }

  if (!ready) {
    return (
      <main className={`app-loading theme-${settings.theme}`}>
        <span>{t('common.openingReader', '正在打开阅读空间...')}</span>
      </main>
    )
  }

  if (!authenticated) {
    return (
      <ConfirmProvider theme={settings.theme}>
        <div className={`app-shell theme-${settings.theme}`}>
          <ToastContainer />
          <PwaManager />
          <Login onLogin={() => {
            setAuthenticated(true)
            refreshSources()
            void api.getLocale().then(locRes => {
              if (locRes?.locale) void changeAppLanguage(normalizeLocale(locRes.locale))
            }).catch(() => undefined)
          }} />
        </div>
      </ConfirmProvider>
    )
  }

  if (page === 'reader' && reader) {
    const closeReader = () => {
      void api.autoExportBackup('book').catch(() => undefined)
      navigate(readerReturnPage)
    }
    if (reader.book.bookKind === 'comic') {
      return (
        <ConfirmProvider theme={settings.theme}>
          <div className={`app-shell theme-${settings.theme}`}>
            <ToastContainer />
            <MangaReaderScreen openBook={reader.book} startIndex={reader.index} onClose={closeReader} theme={settings.theme} />
          </div>
        </ConfirmProvider>
      )
    }
    if (reader.book.bookKind === 'audio') {
      return (
        <ConfirmProvider theme={settings.theme}>
          <div className={`app-shell theme-${settings.theme}`}>
            <ToastContainer />
            <AudiobookPlayerScreen openBook={reader.book} startIndex={reader.index} onClose={closeReader} theme={settings.theme} />
          </div>
        </ConfirmProvider>
      )
    }
    if (reader.book.bookKind === 'video') {
      return (
        <ConfirmProvider theme={settings.theme}>
          <div className={`app-shell theme-${settings.theme}`}>
            <ToastContainer />
            <Suspense fallback={<div className="reader-loading-badge"><span className="reader-loading-spinner-ring" /></div>}>
              <VideoPlayerScreen openBook={reader.book} startIndex={reader.index} onClose={closeReader} theme={settings.theme} />
            </Suspense>
          </div>
        </ConfirmProvider>
      )
    }
    return (
      <ConfirmProvider theme={settings.theme}>
        <div className={`app-shell theme-${settings.theme}`}>
          <ToastContainer />
          <ReaderScreen
            openBook={reader.book}
            startIndex={reader.index}
            startBookmark={reader.bookmark}
            settings={settings}
            onSettingsChange={setSettings}
            onClose={closeReader}
          />
        </div>
      </ConfirmProvider>
    )
  }

  return (
    <ConfirmProvider theme={settings.theme}>
      <div className={`app-shell theme-${settings.theme}`}>
        <ToastContainer />
        <PwaManager />
        <AppShell
          page={page}
          settings={settings}
          searching={search.loading}
          onSettingsChange={setSettings}
          onNavigate={navigate}
          onOpenOfflineCache={() => setShowOfflineCache(true)}
          onLogout={() => void logout()}
        >
          <ErrorBoundary>
            {page === 'sources' ? (
              <SourcesPage selected={selected} onSelect={setSelected} onSourcesChange={refreshSources} />
            ) : page === 'subscriptions' ? (
              <SubscriptionPage onSourcesChange={refreshSources} />
            ) : page === 'rules' ? (
              <ReplaceRulesPage />
            ) : page === 'webdav' ? (
              <WebDavSettingsPage
                settings={settings}
                onSettingsChange={setSettings}
                onOpenOfflineCache={() => setShowOfflineCache(true)}
              />
            ) : page === 'explore' ? (
              <ExplorePage onOpen={(book, index) => openReader(book, index, 'explore')} />
            ) : page === 'detail' ? (
              <BookDetailPage
                theme={settings.theme}
                onBack={() => navigate('shelf')}
                onOpen={(item, jump) => void openShelfItem(item, jump)}
              />
            ) : page === 'shelf' ? (
              <ShelfPage theme={settings.theme} onOpen={(item, jump) => void openShelfItem(item, jump)} />
            ) : page === 'bookmarks' ? (
              <BookmarksPage onOpenBookmark={target => void openBookmarkTarget(target)} />
            ) : (
              <LibraryPage sources={sources} onOpen={(book, index) => openReader(book, index, 'library')} />
            )}
          </ErrorBoundary>
        </AppShell>
        {showOfflineCache && (
          <OfflineCacheModal onClose={() => setShowOfflineCache(false)} />
        )}
      </div>
    </ConfirmProvider>
  )
}

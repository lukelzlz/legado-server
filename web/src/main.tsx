import { FormEvent, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import { api, BookDetails, BookGroup, BookshelfItem, Chapter, LocalSearchHit, NetworkImportPreview, SearchResult, SearchStreamEvent, setCsrfToken, SourceGroupSummary, SourceRecord, SourceSummary, streamSearch, UNGROUPED_SOURCE_GROUP } from './api'
import { Icon } from './icons'
import { Logo } from './Logo'
import { Login } from './Login'
import { OpenBook, ReaderScreen } from './ReaderScreen'
import { MangaReaderScreen } from './MangaReaderScreen'
import { AudiobookPlayerScreen } from './AudiobookPlayerScreen'
import { loadReaderSettings, ReaderSettings, ReaderTheme, saveReaderSettings } from './readerSettings'
import { AppHeader, syncDocumentTheme } from './AppHeader'
import { cleanAuthor, cleanTitle, defaultSearchFilters, filterSearchGroups, isExactMatch, isPopularMatch, SearchFilters, SearchGroup, SortMode } from './searchFilters'
import { groupSearchResults, searchStore, SourceChoice, SourceChoiceStatus, useSearchStore } from './searchStore'
import { SourceSwitchModal } from './SourceSwitchModal'
import { GlobalSearchModal } from './GlobalSearchModal'
import { useBackdropWheelForward } from './useBackdropWheel'
import { matchBestChapter } from './sourceSwitchRemap'
import { SourceLoginModal } from './SourceLoginModal'
import { NetworkImportModal } from './NetworkImportModal'
import { SubscriptionPage } from './SubscriptionPage'
import { ReplaceRulesModal } from './ReplaceRulesModal'
import { ReplaceRulesPage } from './ReplaceRulesPage'
import { BookmarksPage } from './BookmarksPage'
import { escapeHijackedSimpleEntry } from './simpleEntry'
import { WebDavSettingsPage } from './WebDavSettingsPage'
import { ExplorePage } from './ExplorePage'
import { OfflineCacheModal } from './OfflineCacheModal'
import { SourceHealthModal } from './SourceHealthModal'
import { bookInGroup, clearCachedIntro, cleanIntroText, readCachedIntro, splitBookGroups, writeCachedIntro } from './shelfBookText'
import { SourceGroupManagerModal } from './SourceGroupManagerModal'
import { SearchBox } from './SearchBox'
import { removeGroupSourceOverrides, SearchScopeBar } from './SearchScopeBar'
import { SearchScopePickerModal } from './SearchScopePickerModal'
import { ShelfKindTag } from './ShelfKindTag'
import { isLocalBook } from './localBook'
import { PwaManager } from './PwaManager'
import { ErrorBoundary } from './ErrorBoundary'
import { clearOfflineBook, flushOfflineProgress } from './offlineStorage'
import { ClearCacheScope, stepsForScope } from './shelfClearCache'
import { SHELF_MODAL_SHELF, shelfModalReducer } from './shelfModalStack'
import { SHELF_PAGE_SIZE, shelfPageView, pageSlice, nextPageTarget, prevPageTarget, pageResetNeeded } from './shelfPaging'
import { ButtonSpinner } from './ButtonSpinner'
import { READER_STORAGE_KEY, readReaderSnapshot } from './readerSnapshot'
import { toast, ToastContainer } from './Toast'
import { formatSourceJson } from './sourceFormat'
import { SourceDebugPanel } from './SourceDebugPanel'
import './styles.css'
import './i18n'
import { changeAppLanguage, normalizeLocale } from './i18n'

import { clearStoredInspections, getInitialOrStoredInspections, inspectAllSourcesConcurrently, SourceHealthInspection } from './sourceInspector'
import { sanitizeImageUrl } from './sourceImport'
import { imageCandidates } from './imageUrls'
import { BookCover } from './BookCover'

export { sanitizeImageUrl }
export type { SourceChoice, SourceChoiceStatus }

/**
 * 解析书架条目应显示的封面地址。
 *
 * 优先用本地缓存副本（`coverKey`，走 `/api/covers/<key>`，无外部依赖且离线可用）；
 * 若没有副本则回退到原始 `coverUrl` 直连。
 *
 * 这个回退必不可少：从 Legado 备份包导入的书架条目**只有 coverUrl、没有本地副本**
 * （导入器不下载封面），若前端只认 coverKey，整架书的封面会全部退化成文字占位符。
 */
function resolveShelfCover(item: { coverKey?: string; coverUrl?: string }): string | null {
  if (item.coverKey) return api.cover(item.coverKey)
  return sanitizeImageUrl(item.coverUrl)
}

// 「本地导入书」的判定（`loc_book` / `local://`）统一走 `./localBook` 的 `isLocalBook`：
// 与服务端 `BookKind.isLocalRef` 同源，角标、书籍管理弹窗、阅读器目录抽屉三处共用同一判据。

type Page = 'sources' | 'subscriptions' | 'library' | 'shelf' | 'detail' | 'reader' | 'rules' | 'webdav' | 'explore' | 'bookmarks'
/** 书籍详情页(#detail)当前选中的书（sourceId + bookUrl），刷新/直接打开时用来恢复。 */
const DETAIL_TARGET_KEY = 'legado-shelf-detail-target-v1'
/** 从「书签」页跳进阅读器时要落到的位置（章序号 + 章内字符偏移；章名用于换源后重新定位）。 */
type BookmarkJumpTarget = { chapterIndex: number; chapterPos: number; chapterName?: string | null }
const pageFromHash = (): Page => location.hash === '#sources' ? 'sources' : location.hash === '#subscriptions' ? 'subscriptions' : location.hash === '#rules' ? 'rules' : location.hash === '#webdav' ? 'webdav' : location.hash === '#shelf' ? 'shelf' : location.hash.startsWith('#detail') ? 'detail' : location.hash === '#reader' ? 'reader' : location.hash === '#explore' ? 'explore' : location.hash === '#bookmarks' ? 'bookmarks' : 'library'

function SourceChoiceList({
  choices,
  inspections,
  active,
  onChoose,
  onRecheck,
  onInspectSingle,
  checking,
}: {
  choices: SourceChoice[]
  inspections: Map<string, SourceHealthInspection>
  active?: string
  onChoose: (choice: SourceChoice) => void
  onRecheck: () => void
  onInspectSingle?: (choice: SourceChoice) => void
  checking: boolean
}) {
  const { t } = useTranslation()
  const hoverTimerRef = useRef<Record<string, number>>({})

  const handleMouseEnter = (choice: SourceChoice) => {
    const key = `${choice.result.sourceId}\u0000${choice.result.bookUrl}`
    const insp = inspections.get(key)
    if (!insp || insp.status === 'idle') {
      hoverTimerRef.current[key] = window.setTimeout(() => {
        onInspectSingle?.(choice)
      }, 100)
    }
  }

  const handleMouseLeave = (choice: SourceChoice) => {
    const key = `${choice.result.sourceId}\u0000${choice.result.bookUrl}`
    if (hoverTimerRef.current[key]) {
      clearTimeout(hoverTimerRef.current[key])
      delete hoverTimerRef.current[key]
    }
  }

  const sortedChoices = useMemo(() => {
    return [...choices].sort((a, b) => {
      const keyA = `${a.result.sourceId}\u0000${a.result.bookUrl}`
      const keyB = `${b.result.sourceId}\u0000${b.result.bookUrl}`
      const inspA = inspections.get(keyA)
      const inspB = inspections.get(keyB)
      const scoreA = inspA ? inspA.score : (a.status === 'loaded' ? 5000 : 0)
      const scoreB = inspB ? inspB.score : (b.status === 'loaded' ? 5000 : 0)
      if (scoreB !== scoreA) return scoreB - scoreA
      return (inspB?.totalChapters ?? 0) - (inspA?.totalChapters ?? 0)
    })
  }, [choices, inspections])

  const completedCount = useMemo(() => {
    let count = 0
    for (const choice of choices) {
      const insp = inspections.get(`${choice.result.sourceId}\u0000${choice.result.bookUrl}`)
      if (insp && insp.status !== 'checking' && insp.status !== 'idle') {
        count++
      }
    }
    return count
  }, [choices, inspections])

  return (
    <section className="source-choice-list" aria-label={t('source.sourceChoicesList', '可用书源切换列表')}>
      <header>
        <div className="source-choice-header-left">
          <span>{t('source.availableSources', '可用书源 ({{count}})', { count: choices.length })}</span>
          <small>
            {checking
              ? t('source.checkingHealthProgress', '正在并发校验书源健康度 ({{completed}}/{{total}})...', { completed: completedCount, total: choices.length })
              : t('source.checkedHealthSummary', '{{completed}}/{{total}} 个书源已完成质量检测', { completed: completedCount, total: choices.length })}
          </small>
        </div>
        <button
          type="button"
          className="subtle-button source-recheck-btn"
          onClick={onRecheck}
          disabled={checking}
          title={t('source.probeAllTitle', '探测所有书源的章节可用性与VIP限制')}
        >
          <Icon name="refresh" className={checking ? 'spin' : ''} />
          <span>{checking ? t('source.probing', '探测中') : t('source.recheck', '重新校验')}</span>
        </button>
      </header>
      <div className="source-choice-items">
        {sortedChoices.map(choice => {
          const key = `${choice.result.sourceId}\u0000${choice.result.bookUrl}`
          const isSelected = active === choice.result.bookUrl
          const isLoading = choice.status === 'loading'
          const inspection = inspections.get(key)

          let badge = null
          let statusText = t('source.clickToSwitch', '点击切换为此书源')

          if (inspection) {
            if (inspection.status === 'checking') {
              badge = <span className="source-health-badge health-checking">{t('source.probingWithDots', '探测中...')}</span>
              statusText = t('source.samplingContentAndVip', '正在抽检章节正文与VIP限制...')
            } else if (inspection.status === 'valid') {
              badge = <span className="source-health-badge health-valid">{t('source.healthBadgeValid', '✓ 完整可读')}</span>
              statusText = t('source.inspectionValid', '共 {{total}} 章 · 全本可读 (后段字数充足 均{{avg}}字)', {
                total: inspection.totalChapters ?? 0,
                avg: inspection.avgLateChapterLength ?? 0,
              })
            } else if (inspection.status === 'vip_restricted') {
              badge = <span className="source-health-badge health-vip">{t('source.healthBadgeVip', '⚠ VIP/付费拦截')}</span>
              statusText = t('source.inspectionVip', '共 {{total}} 章 · 后期章节较短/疑似VIP截断 (抽检均{{avg}}字)', {
                total: inspection.totalChapters ?? 0,
                avg: inspection.avgLateChapterLength ?? 0,
              })
            } else if (inspection.status === 'incomplete') {
              badge = <span className="source-health-badge health-incomplete">{t('source.healthBadgeIncomplete', '疑似残卷')}</span>
              statusText = t('source.inspectionIncomplete', '仅 {{total}} 章 · 章节严重缺失', {
                total: inspection.totalChapters ?? 0,
              })
            } else if (inspection.status === 'error') {
              badge = <span className="source-health-badge health-error">{t('source.healthBadgeError', '✕ 无法读取')}</span>
              const errorDetail = inspection.error === '目录为空'
                ? t('source.emptyToc', '目录为空')
                : inspection.error === '书源连接失败'
                ? t('source.connectFailed', '书源连接失败')
                : (inspection.error || '')
              statusText = t('source.inspectionError', '书源异常: {{error}}', { error: errorDetail })
            }
          } else if (isLoading) {
            statusText = t('source.readingToc', '正在读取目录...')
          } else if (choice.status === 'error') {
            statusText = t('source.failedToLoadToc', '目录读取失败')
          } else if (choice.status === 'loaded' && choice.book) {
            statusText = t('source.loadedChapters', '已载入 · 共 {{count}} 章', { count: choice.book.chapters.length })
          }

          return (
            <button
              key={key}
              className={`source-choice-item ${isSelected ? 'selected' : ''} ${isLoading ? 'loading' : ''}`}
              disabled={isLoading}
              onClick={() => onChoose(choice)}
            >
              <div className="source-choice-top">
                <strong>{choice.result.sourceId}</strong>
                {badge}
              </div>
              <small>{statusText}</small>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function BookDetailModal({
  book,
  choices,
  loading,
  error,
  resumeIndex,
  onOpen,
  onChooseSource,
  onClose,
}: {
  book: OpenBook
  choices: SourceChoice[]
  loading: boolean
  error: string
  resumeIndex: number
  onOpen: (index: number) => void
  onChooseSource: (choice: SourceChoice) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [introExpanded, setIntroExpanded] = useState(false)
  const [inspections, setInspections] = useState<Map<string, SourceHealthInspection>>(() =>
    getInitialOrStoredInspections(choices.map(c => c.result))
  )
  const [checking, setChecking] = useState(false)
  const [inShelf, setInShelf] = useState<boolean | null>(null)
  const [shelfBusy, setShelfBusy] = useState(false)
  const abortControllerRef = useRef<AbortController | null>(null)
  const cancelInspectRef = useRef(false)

  const latestChapter = book.chapters.at(-1)
  const availableSources = choices.length

  const runInspection = useCallback((forceRefresh = false) => {
    abortControllerRef.current?.abort()
    const controller = new AbortController()
    abortControllerRef.current = controller
    cancelInspectRef.current = false
    const rawSources = choices.map(c => c.result)
    if (forceRefresh) {
      clearStoredInspections(rawSources)
      setInspections(getInitialOrStoredInspections(rawSources))
    }
    setChecking(true)
    void inspectAllSourcesConcurrently(
      rawSources,
      3,
      updated => {
        if (!cancelInspectRef.current && !controller.signal.aborted) {
          setInspections(updated)
        }
      },
      () => cancelInspectRef.current || controller.signal.aborted,
      undefined,
      controller.signal
    ).finally(() => {
      if (!cancelInspectRef.current && !controller.signal.aborted) {
        setChecking(false)
      }
    })
  }, [choices])

  useEffect(() => {
    if (loading || error) return
    runInspection()
    return () => {
      cancelInspectRef.current = true
      abortControllerRef.current?.abort()
    }
  }, [runInspection, loading, error])

  const handleClose = useCallback(() => {
    cancelInspectRef.current = true
    abortControllerRef.current?.abort()
    onClose()
  }, [onClose])

  const handleOpenReader = (idx: number) => {
    cancelInspectRef.current = true
    abortControllerRef.current?.abort()
    onOpen(idx)
  }

  useEffect(() => {
    if (loading || error) return
    let active = true
    void api.bookshelf().then(items => {
      if (!active) return
      const found = items.some(
        item => (item.sourceId === book.details.sourceId && item.bookUrl === book.bookUrl) ||
                (cleanTitle(item.name).toLowerCase() === cleanTitle(book.details.name).toLowerCase() &&
                 (cleanAuthor(item.author) || '').toLowerCase() === (cleanAuthor(book.details.author) || '').toLowerCase())
      )
      setInShelf(found)
    }).catch(() => {
      if (active) setInShelf(false)
    })
    return () => {
      active = false
    }
  }, [book.details.sourceId, book.bookUrl, book.details.name, book.details.author, loading, error])

  const toggleShelf = async () => {
    if (shelfBusy) return
    setShelfBusy(true)
    try {
      if (inShelf) {
        await api.removeFromBookshelf(book.details.sourceId, book.bookUrl)
        setInShelf(false)
        toast.info(t('shelf.removedFromShelfToast', { name: book.details.name, defaultValue: `《${book.details.name}》已移出书架` }))
      } else {
        const fallbackCover = book.details.coverUrl || choices.find(c => c.result.coverUrl?.trim())?.result.coverUrl?.trim()
        const sourceKind = choices.find(c => c.result.sourceId === book.details.sourceId && c.result.bookUrl === book.bookUrl)?.result.kind
        await api.addToBookshelf({
          sourceId: book.details.sourceId,
          bookUrl: book.bookUrl,
          name: book.details.name,
          author: book.details.author,
          tocUrl: book.details.tocUrl,
          coverUrl: fallbackCover || undefined,
          alternateSources: choices.map(c => c.result).filter(s => s.sourceId !== book.details.sourceId || s.bookUrl !== book.bookUrl),
          intro: book.details.intro,
          sourceKind,
        })
        setInShelf(true)
        toast.success(t('shelf.addedToShelfToast', { name: book.details.name, defaultValue: `《${book.details.name}》已加入书架` }))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.toggleShelfFailed', { defaultValue: '操作书架失败' }))
    } finally {
      setShelfBusy(false)
    }
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleClose])

  const handleSelectChoice = (choice: SourceChoice) => {
    const key = `${choice.result.sourceId}\u0000${choice.result.bookUrl}`
    const insp = inspections.get(key)
    const fallbackCover = book.details.coverUrl || choices.find(c => c.result.coverUrl?.trim())?.result.coverUrl?.trim()
    const fallbackIntro = book.details.intro || choices.find(c => c.result.intro?.trim())?.result.intro?.trim()

    if (insp?.book) {
      const mergedBook: OpenBook = {
        ...insp.book,
        details: {
          ...insp.book.details,
          name: (cleanTitle(insp.book.details.name) && cleanTitle(insp.book.details.name) !== '未命名书籍' && cleanTitle(insp.book.details.name) !== '未知书名')
            ? cleanTitle(insp.book.details.name)
            : book.details.name,
          author: cleanAuthor(insp.book.details.author) || book.details.author,
          coverUrl: insp.book.details.coverUrl || fallbackCover || undefined,
          intro: insp.book.details.intro || fallbackIntro || undefined,
          alternateSources: choices.map(c => c.result).filter(s => s.sourceId !== choice.result.sourceId || s.bookUrl !== choice.result.bookUrl),
        }
      }
      onChooseSource({ ...choice, book: mergedBook, status: 'loaded' })
    } else {
      onChooseSource(choice)
    }
  }

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="book-detail-modal"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.bookDetailWithTitle', { name: book.details.name, defaultValue: `书籍详情: ${book.details.name}` })}
      >
        <header className="book-detail-modal-header">
          <div className="book-detail-heading">
            <BookCover
              coverUrl={book.details.coverUrl}
              name={book.details.name}
              className="book-detail-cover"
              fallbackClassName="book-detail-cover-placeholder"
            />
            <div className="book-detail-info">
              <span className="section-kicker">{t('shelf.bookDetail', '书籍详情')}</span>
              <h2>{book.details.name}</h2>
              <p>{book.details.author || t('common.unknownAuthor', '未知作者')}</p>
              <div className="book-detail-stats">
                <span>{t('reader.totalChapters', { count: book.chapters.length, defaultValue: `${book.chapters.length} 章` })}</span>
                <span>{t('library.availableSourcesCount', { count: availableSources || 1, defaultValue: `${availableSources || 1} 个可用书源` })}</span>
                {latestChapter && <span>{t('library.latestChapterWithTitle', { title: latestChapter.title, defaultValue: `最新：${latestChapter.title}` })}</span>}
              </div>
            </div>
          </div>
          <div className="book-detail-header-actions">
            <button
              type="button"
              className={`subtle-button shelf-toggle-btn ${inShelf ? 'in-shelf' : ''}`}
              onClick={toggleShelf}
              disabled={shelfBusy || inShelf === null || loading || Boolean(error)}
              title={inShelf ? t('shelf.removeFromShelf', '从书架中移出') : t('shelf.addToShelf', '加入书架')}
            >
              <Icon name="book" />
              <span>{inShelf ? t('shelf.inShelf', '已在书架') : t('shelf.addToShelf', '加入书架')}</span>
            </button>
            <button className="primary-button read-btn" disabled={loading || Boolean(error)} onClick={() => handleOpenReader(resumeIndex)}>
              {book.progress ? t('shelf.continueReading', '继续阅读') : t('shelf.startReading', '开始阅读')}
              <Icon name="arrowRight" />
            </button>
            <button className="subtle-button close-btn" onClick={handleClose} aria-label={t('common.close', '关闭')}>
              <Icon name="close" />
            </button>
          </div>
        </header>

        <div className="book-detail-modal-body">
          {loading ? (
            <div className="book-detail-loading" role="status"><ButtonSpinner />{t('library.loadingBookDetail', '正在获取最新书籍详情与目录...')}</div>
          ) : error ? (
            <p className="form-error" role="alert">{error}</p>
          ) : <>
          {choices.length > 1 && (
            <div className="book-detail-section">
              <SourceChoiceList
                choices={choices}
                inspections={inspections}
                active={book.bookUrl}
                onChoose={handleSelectChoice}
                onRecheck={() => runInspection(true)}
                checking={checking}
              />
            </div>
          )}

          {book.details.intro && (
            <div className="book-detail-section">
              <div className={`book-intro ${introExpanded ? 'expanded' : ''}`}>
                <p>{book.details.intro}</p>
                {book.details.intro.length > 120 && (
                  <button className="intro-toggle" onClick={() => setIntroExpanded(value => !value)}>
                    {introExpanded ? t('shelf.collapseIntro', '收起简介') : t('shelf.expandIntro', '展开简介')}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="book-detail-section">
            <div className="book-detail-section-title">
              <span>{t('reader.previewToc', '目录预览')}</span>
              <small>{t('reader.totalChapters', { count: book.chapters.length, defaultValue: `共 ${book.chapters.length} 章` })}</small>
            </div>
            <div className="preview-chapters">
              {book.chapters.slice(0, 16).map(item => (
                <button
                  className={item.index === resumeIndex ? 'resume-chapter' : ''}
                  key={item.url}
                  onClick={() => handleOpenReader(item.index)}
                >
                  <span>{item.title}</span>
                  {item.index === resumeIndex && book.progress && <small>{t('shelf.lastReadTag', '上次阅读')}</small>}
                </button>
              ))}
            </div>
            {book.chapters.length > 16 && (
              <p className="chapter-count">{t('reader.previewTocMore', { count: book.chapters.length, defaultValue: `共 ${book.chapters.length} 章，进入阅读器查看完整目录` })}</p>
            )}
          </div>
          </>}
        </div>
      </div>
    </div>
  )
}

function SourceEditor({
  selected,
  onSaved,
  onOpenLogin,
}: {
  selected: SourceSummary | null
  onSaved: () => void
  onOpenLogin?: (source: SourceSummary) => void
}) {
  const { t } = useTranslation()
  const [record, setRecord] = useState<SourceRecord | null>(null); const [text, setText] = useState(''); const [status, setStatus] = useState<{ message: string; isError: boolean } | null>(null)
  const [debugOpen, setDebugOpen] = useState(false)
  useEffect(() => {
    if (!selected) { setRecord(null); setText(''); setDebugOpen(false); return }
    let cancelled = false
    setRecord(null)
    void api.source(selected.id)
      .then(value => { if (!cancelled) { setRecord(value); setText(formatSourceJson(value.json)); setStatus(null) } })
      .catch(error => { if (!cancelled) setStatus({ message: error.message, isError: true }) })
    return () => { cancelled = true }
  }, [selected])
  const save = async (): Promise<boolean> => { if (!record || !selected) return false; try { const next = await api.save(selected.id, text, record.version); setRecord(next); setText(formatSourceJson(next.json)); setStatus({ message: t('source.saved', '已保存'), isError: false }); onSaved(); return true } catch (error) { setStatus({ message: error instanceof Error ? error.message : t('source.saveFailed', '保存失败'), isError: true }); return false } }
  const validate = async () => { if (!selected) return; try { const result = await api.validate(selected.id); setStatus({ message: result.valid ? result.warnings.join('；') || t('source.validatePass', '结构校验通过') : result.errors.join('；'), isError: !result.valid }) } catch (error) { setStatus({ message: error instanceof Error ? error.message : t('source.validateFailed', '校验失败'), isError: true }) } }
  if (!selected) return <section className="source-editor empty-editor"><Icon name="book" /><h2>{t('source.selectOneSource', '选择一个书源')}</h2><p>{t('source.selectOneSourceDesc', '从列表选择书源，或导入一个 JSON 文件。')}</p></section>
  return (
    <section className="source-editor">
      <header>
        <div>
          <span className="section-kicker">{t('source.sourceEditKicker', '书源编辑')}</span>
          <div className="source-editor-name-row">
            <h2>{selected.name}</h2>
            {selected.hasLogin && <span className="source-login-badge" title={t('source.supportLoginAuth', '支持登录鉴权')}>{t('source.loginBadge', '登录')}</span>}
          </div>
          <small>{selected.url}</small>
        </div>
        <div className="editor-actions">
          {selected.hasLogin && (
            <button
              type="button"
              className="subtle-button source-login-entry-btn"
              onClick={() => onOpenLogin?.(selected)}
            >
              {t('source.loginButton', '登录')}
            </button>
          )}
          <button type="button" className="debug-btn" onClick={() => setDebugOpen(v => !v)}>{t('source.debugButton', '调试')}</button>
          <button type="button" className="subtle-button" onClick={() => void validate()}>{t('source.validateButton', '校验')}</button>
          <button type="button" className="primary-button" onClick={() => void save()}>{t('source.saveButton', '保存')}</button>
        </div>
      </header>
      <textarea aria-label={t('source.editorAria', '书源 JSON 编辑器')} value={text} onChange={event => setText(event.target.value)} spellCheck={false} />
      {debugOpen && selected && <SourceDebugPanel key={selected.id} sourceId={selected.id} text={text} savedJson={record?.json ?? ''} onSave={() => save()} />}
      {status && <footer className={status.isError ? 'form-error' : ''}>{status.message}</footer>}
    </section>
  )
}


function SourcesPage({ selected, onSelect, onSourcesChange }: { selected: SourceSummary | null; onSelect: (source: SourceSummary | null) => void; onSourcesChange: (sources: SourceSummary[]) => void }) {
  const { t } = useTranslation()
  const [sources, setSources] = useState<SourceSummary[]>([])
  /** 服务端聚合的分组概览（名字 + 总数 + 已启用数），供「分组管理」面板使用。 */
  const [groupSummaries, setGroupSummaries] = useState<SourceGroupSummary[]>([])
  const [query, setQuery] = useState('')
  const [groupFilter, setGroupFilter] = useState('')
  const [notice, setNotice] = useState('')
  const [importing, setImporting] = useState(false)
  const [isBatchMode, setIsBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [showHealthModal, setShowHealthModal] = useState(false)
  const [showGroupManager, setShowGroupManager] = useState(false)
  const [busyBatch, setBusyBatch] = useState(false)
  const [loginModalSource, setLoginModalSource] = useState<SourceSummary | null>(null)
  /** 网络导入弹窗是否打开（与「导入 JSON」并列的另一种导入方式）。 */
  const [showNetworkImport, setShowNetworkImport] = useState(false)
  /**
   * 本地文件导入时，预览接口返回的结果与文件名。
   *
   * 有值时弹窗走「本地模式」：不再拉取，直接把这份预览列出来让用户挑。
   */
  const [localImportPreview, setLocalImportPreview] = useState<NetworkImportPreview | null>(null)
  const [localImportLabel, setLocalImportLabel] = useState<string>('')

  const load = useCallback(async () => {
    try {
      const values = await api.sources(query)
      setSources(values)
      onSourcesChange(values)
      // 分组概览由服务端聚合（含「已启用」数）；它只服务于「分组管理」面板，失败不该影响书源列表
      void api.sourceGroups().then(setGroupSummaries).catch(() => undefined)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t('source.cannotLoad', '无法载入书源'))
    }
  }, [onSourcesChange, query])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 180)
    return () => window.clearTimeout(timer)
  }, [load])

  const allGroups = useMemo(() => {
    const set = new Set<string>()
    for (const s of sources) {
      if (s.group && s.group.trim()) set.add(s.group.trim())
    }
    return Array.from(set).sort()
  }, [sources])

  const filteredSources = useMemo(() => {
    return sources.filter(source => {
      if (groupFilter) {
        if (groupFilter === UNGROUPED_SOURCE_GROUP && source.group) return false
        if (groupFilter !== UNGROUPED_SOURCE_GROUP && (source.group ?? '') !== groupFilter) return false
      }
      if (query) {
        const q = query.toLowerCase()
        return source.name.toLowerCase().includes(q) || source.url.toLowerCase().includes(q) || (source.group ?? '').toLowerCase().includes(q)
      }
      return true
    })
  }, [sources, groupFilter, query])

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectAll = () => {
    setSelectedIds(new Set(filteredSources.map(s => s.id)))
  }

  const handleClearAll = () => {
    setSelectedIds(new Set())
  }

  const handleInvertSelection = () => {
    setSelectedIds(prev => {
      const next = new Set<string>()
      for (const s of filteredSources) {
        if (!prev.has(s.id)) next.add(s.id)
      }
      return next
    })
  }

  const handleBatchEnable = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const resp = await api.batchSources('enable', Array.from(selectedIds))
      toast.success(t('source.batchEnableSuccess', '已批量启用 {{count}} 个书源', { count: resp.affected }))
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.enableFailed', '启用失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchDisable = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const resp = await api.batchSources('disable', Array.from(selectedIds))
      toast.success(t('source.batchDisableSuccess', '已批量停用 {{count}} 个书源', { count: resp.affected }))
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.disableFailed', '停用失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return
    const selectedSources = sources.filter(s => selectedIds.has(s.id))
    const namesSummary = selectedSources.slice(0, 3).map(s => s.name).join('、') + (selectedSources.length > 3 ? t('source.etcCount', ' 等共 {{count}} 项', { count: selectedSources.length }) : '')
    if (!confirm(t('source.batchDeleteConfirm', '确定要彻底删除选中的 {{count}} 个书源吗？\n（{{names}}）\n删除后不可恢复！', { count: selectedIds.size, names: namesSummary }))) return
    setBusyBatch(true)
    try {
      const resp = await api.batchSources('delete', Array.from(selectedIds))
      toast.success(t('source.batchDeleteSuccess', '已删除 {{count}} 个书源', { count: resp.affected }))
      setSelectedIds(new Set())
      if (selected && selectedIds.has(selected.id)) {
        onSelect(null)
      }
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.deleteFailed', '删除失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchExport = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const exportStrings = await api.exportSources(Array.from(selectedIds))
      const parsedList = exportStrings.map(str => {
        try { return JSON.parse(str) } catch { return null }
      }).filter(Boolean)
      const blob = new Blob([JSON.stringify(parsedList, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `legado_sources_export_${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast.success(t('source.exportSuccess', '已成功导出 {{count}} 个书源', { count: parsedList.length }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.exportFailed', '导出失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  /**
   * 本地 JSON 导入：**先出预览列表，再由用户挑**（与网络导入同一个弹窗、同一套票据）。
   *
   * 解析与「新增 / 更新 / 不可导入」的判定都交给服务端的**同一个解析器**，
   * 前端只负责把文件原文读出来 —— 这样本地与网络两条路的规则不会漂移。
   */
  const importSources = async (file: File | undefined) => {
    if (!file) return
    setImporting(true)
    try {
      const rawText = await file.text()
      const result = await api.previewLocalSourceJson(rawText, file.name)
      setLocalImportPreview(result)
      setLocalImportLabel(file.name)
      setShowNetworkImport(true)
    } catch (error) {
      const message = error instanceof Error ? error.message : t('source.invalidFormat', '书源格式无效')
      toast.error(message)
      setNotice(t('source.importFailedPrefix', '导入失败：{{reason}}', { reason: message }))
    } finally {
      setImporting(false)
    }
  }

  const remove = async () => {
    if (!selected || !confirm(t('source.deleteSingleConfirm', '删除“{{name}}”？', { name: selected.name }))) return
    try {
      await api.remove(selected.id)
      onSelect(null)
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t('source.deleteFailed', '删除失败'))
    }
  }

  return (
    <main className={`sources-page ${isBatchMode ? 'batch-mode-active' : ''}`}>
      <aside className="source-sidebar">
        <div className="source-sidebar-heading">
          <div className="source-sidebar-title-row">
            <span>{t('header.sources', '书源')}</span>
            <small>{sources.length}</small>
          </div>
          <div className="source-sidebar-top-actions">
            <button
              type="button"
              className="subtle-button icon-button health-probe-btn"
              title={t('source.healthCheck', '书源连通性体检')}
              onClick={() => setShowHealthModal(true)}
            >
              <Icon name="activity" />
              <span>{t('source.healthCheck', '体检')}</span>
            </button>
            <button
              type="button"
              className={`subtle-button batch-mode-btn ${isBatchMode ? 'active-batch-btn' : ''}`}
              title={t('source.batchManageTooltip', '批量启用 / 停用 / 导出 / 删除书源')}
              onClick={() => {
                setIsBatchMode(prev => !prev)
                setSelectedIds(new Set())
              }}
            >
              <Icon name="list" />
              <span>{isBatchMode ? t('common.ok', '退出批量') : t('source.batchManage', '批量管理')}</span>
            </button>
            <button
              type="button"
              className="subtle-button group-manager-btn"
              title={t('source.groupManager', '书源分组管理')}
              onClick={() => setShowGroupManager(true)}
            >
              <Icon name="folder" />
              <span>{t('source.groupManager', '分组管理')}</span>
            </button>
          </div>
        </div>

        {allGroups.length > 0 && (
          <div className="source-group-filter-bar">
            <select
              className="source-group-select"
              value={groupFilter}
              onChange={e => setGroupFilter(e.target.value)}
              aria-label={t('source.groupManager', '按分组筛选书源')}
            >
              <option value="">{t('search.scopeAll', '全部分组')} ({sources.length})</option>
              {allGroups.map(g => (
                <option key={g} value={g}>
                  {g} ({sources.filter(s => s.group === g).length})
                </option>
              ))}
              <option value={UNGROUPED_SOURCE_GROUP}>
                {t('search.scopeUngrouped', '未分组')} ({sources.filter(s => !s.group).length})
              </option>
            </select>
          </div>
        )}

        <div className="source-filter">
          <Icon name="search" />
          <input placeholder={t('source.filterSourcesPlaceholder', '筛选书源')} value={query} onChange={event => setQuery(event.target.value)} />
        </div>

        <label className={`import-button ${importing ? 'disabled' : ''}`}>
          <Icon name="upload" />
          {importing ? t('common.loading', '导入中...') : t('source.importJson', '导入 JSON')}
          <input
            type="file"
            accept="application/json,.json,text/plain,.txt,*"
            disabled={importing}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void importSources(file)
            }}
          />
        </label>

        {/* 网络导入：从社区书源站/书源的「更新书源」页给的 URL 直接拉取并导入 */}
        <button
          type="button"
          className="import-button import-button-network"
          onClick={() => setShowNetworkImport(true)}
        >
          <Icon name="cloudDownload" />
          {t('source.networkImport', '网络导入')}
        </button>

        {notice && <p className="sidebar-notice">{notice}</p>}

        <nav className="source-list">
          {filteredSources.map(source => {
            const isChecked = selectedIds.has(source.id)
            const isCurrent = selected?.id === source.id

            if (isBatchMode) {
              return (
                <div
                  key={source.id}
                  className={`source-list-item batch-item ${isChecked ? 'checked' : ''}`}
                  onClick={() => toggleSelect(source.id)}
                >
                  <label className="batch-checkbox-wrap" onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleSelect(source.id)}
                    />
                  </label>
                  <div className="source-list-item-content">
                    <div className="source-list-item-title">
                      <span>{source.name}</span>
                      {!source.enabled && <span className="source-disabled-badge">{t('common.disabled', '已停用')}</span>}
                      {source.hasLogin && <span className="source-login-badge" title={t('source.supportLoginAuth', '支持登录鉴权')}>{t('source.loginBadge', '登录')}</span>}
                    </div>
                    <small>{source.group || (source.isJsSource ? t('source.jsSource', 'JS 书源') : t('source.normalSource', '书源'))}</small>
                  </div>
                </div>
              )
            }

            return (
              <button
                className={isCurrent ? 'selected' : ''}
                key={source.id}
                type="button"
                onClick={() => onSelect(source)}
              >
                <div className="source-list-item-title">
                  <span>{source.name}</span>
                  {!source.enabled && <span className="source-disabled-badge">{t('common.disabled', '已停用')}</span>}
                  {source.hasLogin && <span className="source-login-badge" title={t('source.supportLoginAuth', '支持登录鉴权')}>{t('source.loginBadge', '登录')}</span>}
                </div>
                <small>{source.group || (source.isJsSource ? t('source.jsSource', 'JS 书源') : t('source.normalSource', '书源'))}</small>
              </button>
            )
          })}
        </nav>
      </aside>

      <section className="sources-content">
        <header className="page-title">
          <div>
            <span className="section-kicker">{t('login.brand', '阅读服务器')}</span>
            <h1>{t('source.headerTitle', '书源管理')}</h1>
            <p>{t('source.headerSubtitle', '导入、校验与维护你的阅读来源。')}</p>
          </div>
          <div className="page-title-actions">
            {selected && (
              <button type="button" className="danger-button" onClick={() => void remove()}>
                {t('source.deleteSource', '删除书源')}
              </button>
            )}
          </div>
        </header>
        <SourceEditor
          selected={selected}
          onSaved={() => void load()}
          onOpenLogin={source => setLoginModalSource(source)}
        />
      </section>

      {/* Floating Batch Action Bar */}
      {isBatchMode && (
        <aside className="source-batch-bar" aria-label={t('source.batchToolbarAria', '书源批量操作工具栏')}>
          <div className="batch-bar-left">
            <span className="batch-bar-count">
              {t('common.selected', '已选')} <strong>{selectedIds.size}</strong> / {filteredSources.length}
            </span>
            <div className="batch-select-helpers">
              <button type="button" className="subtle-button compact" onClick={handleSelectAll}>
                {t('shelf.selectAll', '全选')}
              </button>
              <button type="button" className="subtle-button compact" onClick={handleClearAll}>
                {t('source.deselectAll', '全不选')}
              </button>
              <button type="button" className="subtle-button compact" onClick={handleInvertSelection}>
                {t('common.invertSelect', '反选')}
              </button>
            </div>
          </div>
          <div className="batch-bar-right">
            <button
              type="button"
              className="subtle-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchEnable()}
            >
              {t('source.batchEnable', '批量启用')}
            </button>
            <button
              type="button"
              className="subtle-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchDisable()}
            >
              {t('source.batchDisable', '批量停用')}
            </button>
            <button
              type="button"
              className="subtle-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchExport()}
            >
              {t('source.batchExport', '导出选中')}
            </button>
            <button
              type="button"
              className="danger-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchDelete()}
            >
              {t('source.batchDelete', '批量删除')}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setIsBatchMode(false)
                setSelectedIds(new Set())
              }}
            >
              {t('common.ok', '完成')}
            </button>
          </div>
        </aside>
      )}

      {showHealthModal && (
        <SourceHealthModal
          onClose={() => setShowHealthModal(false)}
          onSourcesChange={() => void load()}
          onToast={(msg, type) => {
            if (type === 'error') toast.error(msg)
            else if (type === 'success') toast.success(msg)
            else toast.info(msg)
          }}
        />
      )}

      {showGroupManager && (
        <SourceGroupManagerModal
          groups={groupSummaries}
          onChanged={() => void load()}
          onClose={() => setShowGroupManager(false)}
        />
      )}

      {loginModalSource && (
        <SourceLoginModal
          sourceId={loginModalSource.id}
          sourceName={loginModalSource.name}
          onClose={() => setLoginModalSource(null)}
          onToast={(msg, type) => {
            if (type === 'error') toast.error(msg)
            else if (type === 'success') toast.success(msg)
            else toast.info(msg)
          }}
        />
      )}

      {/* 导入弹窗：与上面的弹窗**平级**挂载（严禁嵌套 backdrop，见仓库弹窗架构约定）。
          网络导入与本地 JSON 导入共用它 —— 本地模式由 localImportPreview 提供已算好的预览。 */}
      {showNetworkImport && (
        <NetworkImportModal
          groups={allGroups}
          initialPreview={localImportPreview}
          localLabel={localImportLabel}
          onClose={() => { setShowNetworkImport(false); setLocalImportPreview(null); setLocalImportLabel('') }}
          onImported={() => { void load() }}
          onToast={(msg, type) => {
            if (type === 'error') toast.error(msg)
            else if (type === 'success') toast.success(msg)
            else toast.info(msg)
          }}
        />
      )}
    </main>
  )
}

function HighlightText({ text, keyword }: { text: string; keyword: string }) {
  const cleanK = cleanTitle(keyword).trim()
  if (!cleanK || !text) return <>{text}</>

  const escaped = cleanK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'))

  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === cleanK.toLowerCase() ? (
          <mark key={i} className="search-highlight">{part}</mark>
        ) : (
          part
        )
      )}
    </>
  )
}

function LibraryPage({ sources, onOpen }: { sources: SourceSummary[]; onOpen: (book: OpenBook, index: number) => void }) {
  const { t } = useTranslation()
  const search = useSearchStore()
  const [sourceGroups, setSourceGroups] = useState<SourceGroupSummary[]>([])
  const [showScopePicker, setShowScopePicker] = useState(false)
  /**
   * 书源分组列表从服务端单独取。
   *
   * 不从 `sources` 里现算：`sources` 会被书源页的筛选框改写（书源页 `load()` 用的是带 `q` 的结果），
   * 直接推导会得到一份「随书源页搜索词变化」的分组列表。这里要的是权威聚合结果。
   */
  useEffect(() => {
    void api.sourceGroups().then(setSourceGroups).catch(() => undefined)
  }, [sources])
  /**
   * 搜索范围 = 「全部书源」+ 每个书源分组 + 未分组，作为搜索栏**下面**的一排选项卡
   * （结构与「全部书源」默认项由 [SearchScopeBar] 负责，分组的新建/改名/删除在「书源」页面做）。
   */
  const resumeIndex = search.openBook?.progress ? Math.min(Math.max(search.openBook.progress.chapterIndex, 0), Math.max(0, search.openBook.chapters.length - 1)) : 0
  const groups = useMemo(() => groupSearchResults(search.results), [search.results])
  const visibleGroups = useMemo(() => filterSearchGroups(groups, search.filters, search.keyword), [groups, search.filters, search.keyword])
  const hasFilters = search.filters.query || search.filters.minimumSources > 1 || search.filters.withIntro || search.filters.withCover || search.filters.sortMode !== 'smart'
  const completed = search.progress?.completedSources ?? 0
  const total = search.progress?.totalSources ?? 0
  const failures = search.progress?.failedSources ?? 0
  const empty = search.progress?.emptySources ?? 0

  return (
    <main className="library-page">
      <section className="library-hero">
        <span className="section-kicker">{t('library.heroKicker', '在线书库')}</span>
        <h1>{t('library.heroTitle', '找一本书，安静地读下去。')}</h1>
        <p>{t('library.heroSubtitle', '从已配置的书源搜索并继续上次阅读。')}</p>
        <SearchBox
          keyword={search.keyword}
          loading={search.loading}
          onChange={search.setKeyword}
          onSubmit={() => search.startSearch()}
          onStop={search.stopSearch}
        />
        {/* 搜索范围：快速分组选项卡 + 多分组/多书源选择器 */}
        <SearchScopeBar
          groups={sourceGroups}
          selectedGroups={search.selectedGroups}
          selectedSourceIds={search.selectedSourceIds}
          onSelectAll={() => {
            search.setSearchScope([], [])
          }}
          onToggleGroup={group => {
            const selected = search.selectedGroups.includes(group)
            const next = selected
              ? search.selectedGroups.filter(item => item !== group)
              : [...search.selectedGroups, group]
            search.setSelectedGroups(next)
            if (!selected && search.selectedSourceIds.length > 0) {
              // 重新选中整组时收回组内独立勾选；之后取消整组才能一并取消这些书源。
              void api.sourcePicker('', [group]).then(result => {
                const sourceIds = removeGroupSourceOverrides(
                  searchStore.getSnapshot().selectedSourceIds,
                  result.items.map(item => item.id),
                )
                searchStore.setSelectedSourceIds(sourceIds)
              }).catch(() => undefined)
            }
          }}
          onOpenPicker={() => setShowScopePicker(true)}
        />
        {showScopePicker && (
          <SearchScopePickerModal
            selectedGroups={search.selectedGroups}
            selectedSourceIds={search.selectedSourceIds}
            onApply={(groups, sourceIds) => search.setSearchScope(groups, sourceIds)}
            onClose={() => setShowScopePicker(false)}
          />
        )}
        {(search.loading || search.stopped) && (
          <p className="library-search-status">
            {search.stopped
              ? t('library.searchStatusStopped', { count: groups.length, defaultValue: `已停止，已获得 ${groups.length} 本书。` })
              : t('library.searchStatusRunning', { count: groups.length, completed, total, defaultValue: `已获得 ${groups.length} 本书，已检查 ${completed} / ${total} 个书源` }) +
                (failures || empty ? t('library.searchStatusFailures', { failed: failures, empty, defaultValue: `，失败 ${failures} 个、无结果 ${empty} 个` }) : '') + '。'}
          </p>
        )}
      </section>
      {search.message && <p className="form-error library-message">{search.message}</p>}
      {groups.length > 0 && (
        <>
          <section className="library-result-filters" aria-label={t('library.filterResults', '筛选搜索结果')}>
            <label>
              <Icon name="search" />
              <input
                value={search.filters.query}
                onChange={event => search.setFilters(current => ({ ...current, query: event.target.value }))}
                placeholder={t('library.filterPlaceholder', '筛选书名或作者')}
              />
            </label>
            <label>
              {t('library.sortLabel', '排序')}
              <select
                value={search.filters.sortMode}
                onChange={event => search.setFilters(current => ({ ...current, sortMode: event.target.value as SortMode }))}
              >
                <option value="smart">{t('library.sortSmart', '智能推荐')}</option>
                <option value="sources">{t('library.sortSources', '书源最多')}</option>
                <option value="exact">{t('library.sortExact', '精准优先')}</option>
                <option value="name">{t('library.sortName', '书名 A-Z')}</option>
              </select>
            </label>
            <label>
              {t('header.sources', '书源')}
              <select
                value={search.filters.minimumSources}
                onChange={event => search.setFilters(current => ({ ...current, minimumSources: Number(event.target.value) as SearchFilters['minimumSources'] }))}
              >
                <option value={1}>{t('common.all', '全部')}</option>
                <option value={2}>{t('library.minSources2', '2 个及以上')}</option>
                <option value={3}>{t('library.minSources3', '3 个及以上')}</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={search.filters.withIntro}
                onChange={event => search.setFilters(current => ({ ...current, withIntro: event.target.checked }))}
              />
              {t('library.withIntro', '有简介')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={search.filters.withCover}
                onChange={event => search.setFilters(current => ({ ...current, withCover: event.target.checked }))}
              />
              {t('library.withCover', '有封面')}
            </label>
          </section>
          <section className="library-results">
            <header>
              <h2>{t('library.searchResults', '搜索结果')}</h2>
              <small>{t('shelf.booksInGroup', '{{count}} 本书', { count: visibleGroups.length })}{hasFilters && ` / ${groups.length}`}</small>
            </header>
            <div className="library-results-grid">
              {visibleGroups.map(group => {
                const isExact = isExactMatch(group, search.keyword)
                const isPopular = isPopularMatch(group)
                return (
                  <button
                    key={group.key}
                    className={`search-result-item ${isExact ? 'exact-match' : ''}`}
                    onClick={() => void search.openGroup(group)}
                    disabled={search.detailLoading}
                  >
                    <span className="result-mark"><Icon name="book" /></span>
                    <span className="result-main-info">
                      <div className="result-title-row">
                        <strong><HighlightText text={group.name} keyword={search.keyword} /></strong>
                        {isExact && <span className="result-badge result-badge-exact">{t('library.exactMatch', '精准匹配')}</span>}
                        {isPopular && <span className="result-badge result-badge-popular">{t('library.sourcesBadge', '{{count}} 源', { count: group.sources.length })}</span>}
                      </div>
                      <small>
                        <HighlightText text={group.author || t('common.unknownAuthor', '未知作者')} keyword={search.keyword} />
                        {!isPopular && ` · ${t('library.sourcesCount', '{{count}} 个书源', { count: group.sources.length })}`}
                      </small>
                    </span>
                    <Icon name="arrowRight" />
                  </button>
                )
              })}
            </div>
            {visibleGroups.length === 0 && <p className="library-filter-empty">{t('library.filterEmpty', '没有符合当前筛选条件的书籍。')}</p>}
          </section>
        </>
      )}
      {search.openBook && (
        <BookDetailModal
          book={search.openBook}
          choices={search.choices}
          loading={search.detailLoading}
          error={search.detailError}
          resumeIndex={resumeIndex}
          onOpen={index => onOpen(search.openBook!, index)}
          onChooseSource={choice => { if (!search.detailLoading) void search.chooseSource(choice) }}
          onClose={() => search.setOpenBook(null)}
        />
      )}
    </main>
  )
}

/**
 * 从书籍变量（Legado `Book.variable`，一个 JSON 对象字符串）里取出 `custom` 键的值。
 *
 * 对齐开源阅读：`custom` 在 Legado 里是一等公民（`getCustomVariable()`/`putCustomVariable()`），
 * 编辑弹窗**只编辑它**，而底层存的始终是整张表的 JSON。实测用途就是听书音色/朗读者
 * （`🍅大灰狼聚合` 源：`book.getVariable('custom')` 取音色编号）。
 *
 * 解析失败一律当空值：脏数据（手改过的库、旧版本写坏的 JSON）绝不能让编辑弹窗打崩。
 */
function readCustomVariable(raw?: string): string {
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    const value = parsed && typeof parsed === 'object' ? parsed.custom : undefined
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

function BookInfoEditModal({
  item,
  groups,
  onSaved,
  onClose,
}: {
  item: BookshelfItem
  groups: BookGroup[]
  onSaved: (updated: BookshelfItem) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(item.name)
  const [author, setAuthor] = useState(item.author || '')
  const [groupName, setGroupName] = useState<string | undefined>(item.groupName)
  const [bookKind, setBookKind] = useState(item.bookKind || 'novel')
  const [intro, setIntro] = useState(item.intro || '')
  const [coverUrl, setCoverUrl] = useState<string | null>(item.coverUrl || null) // null = 未改动；'' = 清空；字符串 = URL
  const [uploadedCoverKey, setUploadedCoverKey] = useState<string | null>(null)
  const [uploadingCover, setUploadingCover] = useState(false)
  const [alternateSources, setAlternateSources] = useState<SearchResult[]>(item.alternateSources || [])
  // 封面链接与简介使用 autoGrow，禁止出现内部滚动条。
  const coverTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const introTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  // 书籍变量里的 `custom` 值（听书音色/朗读者）。初值来自书架条目携带的 `variable` JSON。
  const [customVariable, setCustomVariable] = useState(() => readCustomVariable(item.variable))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // In-modal online search completion states
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchKeyword, setSearchKeyword] = useState(item.name)
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [searchProgress, setSearchProgress] = useState<SearchStreamEvent | null>(null)
  const [searchError, setSearchError] = useState('')
  const searchSocketRef = useRef<WebSocket | null>(null)

  const stopSearch = useCallback(() => {
    if (searchSocketRef.current) {
      searchSocketRef.current.close()
      searchSocketRef.current = null
    }
    setSearching(false)
  }, [])

  useEffect(() => {
    return () => {
      if (searchSocketRef.current) {
        searchSocketRef.current.close()
        searchSocketRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const fields = [coverTextareaRef.current, introTextareaRef.current]
      .filter((el): el is HTMLTextAreaElement => el !== null)
    const grow = (el: HTMLTextAreaElement) => {
      el.style.height = 'auto'
      // scrollHeight 不含边框；border-box 下直接设 height=scrollHeight 会永远少 2px，
      // 最后一行底部被裁掉（用户报「还是不全」）。补上边框高度。
      const border = el.offsetHeight - el.clientHeight
      el.style.height = `${el.scrollHeight + border}px`
    }
    fields.forEach(grow)
    // 弹窗 body 出现滚动条后，textarea 的可用宽度会变窄、内容重新折行；
    // 只在挂载时量一次 scrollHeight 会把最后几行永久裁掉（测试/截图复现）。
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => fields.forEach(grow)
      window.addEventListener('resize', onResize)
      return () => window.removeEventListener('resize', onResize)
    }
    const lastWidths = new WeakMap<Element, number>()
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const el = entry.target as HTMLTextAreaElement
        const width = el.clientWidth
        if (lastWidths.get(el) === width) continue
        lastWidths.set(el, width)
        grow(el)
      }
    })
    fields.forEach(el => {
      lastWidths.set(el, el.clientWidth)
      observer.observe(el)
    })
    return () => observer.disconnect()
  }, [coverUrl, intro])

  const handleStartSearch = useCallback((overrideKeyword?: string) => {
    const kw = (overrideKeyword ?? searchKeyword).trim()
    if (!kw) {
      setSearchError(t('library.inputKeyword', '请输入搜索关键词'))
      return
    }

    stopSearch()
    setSearching(true)
    setSearchError('')
    setSearchResults([])
    setSearchProgress(null)

    const socket = streamSearch(
      kw,
      undefined,
      event => {
        if (event.type === 'start' || event.type === 'progress' || event.type === 'done') {
          setSearchProgress(event)
        }
        if (event.type === 'results' && event.results.length > 0) {
          setSearchResults(prev => {
            const existingKeys = new Set(prev.map(r => `${r.sourceId}\u0000${r.bookUrl}`))
            const fresh = event.results.filter(r => !existingKeys.has(`${r.sourceId}\u0000${r.bookUrl}`))
            return fresh.length > 0 ? [...prev, ...fresh] : prev
          })
        }
        if (event.type === 'done') {
          setSearching(false)
        }
      },
      err => {
        setSearchError(err)
        setSearching(false)
      },
      () => {
        setSearching(false)
      }
    )
    searchSocketRef.current = socket
  }, [searchKeyword, stopSearch, t])

  const handleApplyCandidate = useCallback((candidate: SearchResult) => {
    // 「封面换源」只换封面：书名/作者/简介都不能顺手改掉（用户纠正：选用候选后作者也被改了）。
    const nextCover = sanitizeImageUrl(candidate.coverUrl)
    if (!nextCover) {
      toast.error(t('shelf.candidateNoCover', '该候选没有可用封面，请换一个'))
      return
    }
    setUploadedCoverKey(null)
    setCoverUrl(nextCover)
    // Merge candidate and all search results into alternateSources
    setAlternateSources(prev => {
      const existing = new Set(prev.map(s => `${s.sourceId}\u0000${s.bookUrl}`))
      const toAdd: SearchResult[] = []
      const candKey = `${candidate.sourceId}\u0000${candidate.bookUrl}`
      if (!existing.has(candKey)) {
        toAdd.push(candidate)
        existing.add(candKey)
      }
      for (const r of searchResults) {
        const k = `${r.sourceId}\u0000${r.bookUrl}`
        if (!existing.has(k)) {
          toAdd.push(r)
          existing.add(k)
        }
      }
      return [...toAdd, ...prev]
    })
    toast.success(t('shelf.appliedCandidateInfo', '已选用来自【{{source}}】的封面', { source: candidate.sourceId }))
  }, [searchResults, t])

  const candidateCovers = useMemo(() => {
    const map = new Map<string, { sourceId: string; coverUrl: string }>()
    for (const alt of alternateSources) {
      const url = sanitizeImageUrl(alt.coverUrl)
      if (url && !map.has(url)) {
        map.set(url, { sourceId: alt.sourceId, coverUrl: url })
      }
    }
    return Array.from(map.values())
  }, [alternateSources])

  // 封面预览的候选链：本地副本 → 原外链 → 候选书源封面，按 onError 逐级回退。
  // 外链失效（图床过期/防盗链）时不能直接变成裂图或空白；都失败才退回文字占位。
  const previewSources = useMemo(() => {
    const urls: string[] = []
    const push = (candidate: string | null | undefined) => {
      const url = sanitizeImageUrl(candidate)
      if (url && !urls.includes(url)) urls.push(url)
    }
    // 外链统一走服务端图片代理（再回退原始 HTTPS），解决混合内容 / 防盗链 / 证书问题。
    const pushExternal = (candidate: string | null | undefined) => {
      for (const url of imageCandidates(candidate)) {
        if (!urls.includes(url)) urls.push(url)
      }
    }
    if (uploadedCoverKey) {
      push(api.cover(uploadedCoverKey))
      return urls
    }
    if (coverUrl === '') return urls
    const changed = coverUrl !== null && coverUrl !== item.coverUrl
    // 用户刚选/刚填的新封面优先；失败后再回退到原封面。
    if (changed) pushExternal(coverUrl)
    push(item.coverKey ? api.cover(item.coverKey) : null)
    pushExternal(item.coverUrl)
    for (const alt of alternateSources) pushExternal(alt.coverUrl)
    if (!changed) pushExternal(coverUrl)
    return urls
  }, [uploadedCoverKey, coverUrl, item.coverKey, item.coverUrl, alternateSources])
  const [previewIndex, setPreviewIndex] = useState(0)
  useEffect(() => {
    setPreviewIndex(0)
  }, [previewSources])
  const previewSrc = previewSources[previewIndex] ?? null

  const handleUploadCover = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const validExtensions = /\.(jpe?g|png|webp|gif|bmp)$/i
    if (!file.type.startsWith('image/') && !validExtensions.test(file.name)) {
      toast.error(t('shelf.coverFileLimitHint', '支持 JPG、PNG、WebP、GIF、BMP 格式，最大 5MB'))
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t('shelf.coverFileLimitHint', '支持 JPG、PNG、WebP、GIF、BMP 格式，最大 5MB'))
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    setUploadingCover(true)
    try {
      const res = await api.uploadCover(file)
      setUploadedCoverKey(res.coverKey)
      setCoverUrl(null) // clear external text url since we now have uploaded key
      toast.success(t('shelf.coverUploadSuccess', '封面上传成功'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.uploadCoverFailed', '上传封面失败'))
    } finally {
      setUploadingCover(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSave = async (e: FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError(t('shelf.bookTitleEmptyError', '书名不能为空'))
      return
    }

    setSaving(true)
    setError('')
    try {
      // 不要把本服务自己的封面接口地址当"外部封面地址"回写。
      // 之前 coverUrl 为空时会回退到 api.cover(coverKey)，于是存回 `/api/covers/<自己的 key>`，
      // 形成自引用（SESSION-027）。封面本来就由 coverKey 表达，这里只提交真实外部 URL。
      // 三种情形必须区分开（服务端语义：缺省=保留，空串=清除）：
      //   ① 用户没动过封面（coverUrl === null）⇒ 提交 undefined，服务端保留原值。
      //      原实现这里区分不开，于是「只改书名点保存」会把 cover_url 抹成 NULL。
      //   ② 用户点了「清除封面」（coverUrl === ''）⇒ 必须显式提交空串，否则清除不掉
      //      （空串会被下面的 externalCover 折成 undefined，看起来像「没动过」）。
      //   ③ 用户填了外部地址 ⇒ 提交该地址；若它是本服务自己的 /api/covers/<key>（自引用），
      //      则不提交 —— 封面本来就由 coverKey 表达（SESSION-027）。
      const externalCover = coverUrl && !coverUrl.startsWith('/api/covers/') ? coverUrl : undefined
      const coverUrlField = uploadedCoverKey ? undefined : coverUrl === null ? undefined : coverUrl === '' ? '' : externalCover
      const coverKeyField = uploadedCoverKey || (coverUrl === '' ? '' : undefined)
      const updated = await api.updateBookshelfInfo({
        sourceId: item.sourceId,
        bookUrl: item.bookUrl,
        name: trimmedName,
        author: author.trim() || undefined,
        coverUrl: coverUrlField,
        coverKey: coverKeyField,
        groupName: groupName || undefined,
        alternateSources,
        bookKind,
        intro,
        // 书籍变量里的 `custom`（Legado 的 `putCustomVariable`）：有声书用它切换朗读者/音色。
        // 始终提交当前值 —— "清空输入框"本身就是一个有意义的操作（下次用默认音色）。
        customVariable,
      })
      toast.success(t('shelf.bookInfoUpdated', '《{{name}}》信息已更新', { name: updated.name }))
      onSaved(updated)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.bookInfoUpdateFailed', '更新书籍信息失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop top-layer-modal-backdrop" onClick={onClose}>
      <div
        className="book-info-edit-modal"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.editBookWithTitle', '编辑书籍信息: {{name}}', { name: item.name })}
      >
        <form onSubmit={handleSave} className="book-info-edit-form">
          <header className="edit-topbar">
            <button
              type="button"
              className="edit-topbar-button"
              onClick={onClose}
              aria-label={t('common.back', '返回')}
              title={t('common.back', '返回')}
            >
              <Icon name="arrowLeft" />
            </button>
            <div className="edit-topbar-grow" />
            <button
              type="submit"
              className={`edit-topbar-button ${saving ? 'is-loading' : ''}`}
              disabled={saving}
              aria-label={t('common.save', '保存')}
              title={t('common.save', '保存')}
            >
              {saving && <ButtonSpinner size={14} />}
              {!saving && <Icon name="check" />}
            </button>
          </header>

          <div className="book-info-edit-body edit-body">
            <h2 className="edit-title">{t('shelf.editBookInfo', '书籍信息编辑')}</h2>

            <div className="edit-cover-row">
              <div className="edit-cover-preview-box">
                {previewSrc ? (
                  <img
                    src={previewSrc}
                    alt={t('shelf.coverPreview', '封面预览')}
                    referrerPolicy="no-referrer"
                    onError={() => setPreviewIndex(current => current + 1)}
                  />
                ) : (
                  <div className="edit-cover-fallback">
                    <span>{name.trim().slice(0, 1) || t('common.bookChar', '书')}</span>
                  </div>
                )}
              </div>
              <div className="edit-cover-side">
                <div className="edit-cover-actions">
                  <button
                    type="button"
                    className={`edit-cover-action meta-search-toggle-btn ${searchOpen ? 'active' : ''}`}
                    onClick={() => {
                      const next = !searchOpen
                      setSearchOpen(next)
                      if (next && searchResults.length === 0 && !searching) {
                        handleStartSearch(searchKeyword || name)
                      }
                    }}
                    title={t('shelf.coverResync', '封面换源')}
                  >
                    <Icon name="image" />
                    <span>{t('shelf.coverResync', '封面换源')}</span>
                    {item.sourceId === 'loc_book' && (!item.author || candidateCovers.length === 0) && (
                      <span className="meta-search-badge">{t('common.recommended', '推荐')}</span>
                    )}
                  </button>
                  <input
                    type="file"
                    ref={fileInputRef}
                    style={{ display: 'none' }}
                    accept="image/jpeg,image/png,image/webp,image/gif,image/bmp,.jpg,.jpeg,.png,.webp,.gif,.bmp"
                    onChange={handleUploadCover}
                  />
                  <button
                    type="button"
                    className={`edit-cover-action upload-cover-btn ${uploadingCover ? 'is-loading' : ''}`}
                    disabled={uploadingCover}
                    aria-busy={uploadingCover}
                    onClick={() => fileInputRef.current?.click()}
                    title={t('shelf.coverFileLimitHint', '支持 JPG、PNG、WebP、GIF、BMP 格式，最大 5MB')}
                  >
                    {uploadingCover ? <ButtonSpinner size={12} /> : <Icon name="upload" />}
                    <span>{uploadingCover ? t('shelf.uploadingCover', '正在上传封面...') : t('shelf.localCover', '本地封面')}</span>
                  </button>
                  <button
                    type="button"
                    className="edit-cover-action reset-cover-btn"
                    onClick={() => {
                      setUploadedCoverKey(null)
                      setCoverUrl(item.coverUrl || null)
                    }}
                    title={t('shelf.resetCover', '重置封面')}
                  >
                    <Icon name="refresh" />
                    <span>{t('shelf.resetCover', '重置封面')}</span>
                  </button>
                </div>
                <label className="edit-type-field">
                  <span>{t('shelf.bookType', '书籍类型')}</span>
                  <select
                    value={bookKind}
                    onChange={e => setBookKind(e.target.value)}
                    disabled={item.bookKind === 'local'}
                    className="edit-select-input"
                  >
                    <option value="novel">{t('shelf.bookTypeNovel', '文本')}</option>
                    <option value="comic">{t('shelf.bookTypeComic', '漫画')}</option>
                    <option value="audio">{t('shelf.bookTypeAudio', '有声书')}</option>
                    {item.bookKind === 'local' && <option value="local">{t('shelf.bookTypeLocal', '本地')}</option>}
                  </select>
                </label>
              </div>
            </div>

            {(searchOpen || searching) && (
              <div className="meta-search-container edit-meta-search">
                <div className="meta-search-bar">
                  <div className="input-with-icon meta-search-input-wrap">
                    <Icon name="search" />
                    <input
                      type="text"
                      placeholder={t('shelf.metaSearchPlaceholder', '输入小说名称搜索网络书源...')}
                      value={searchKeyword}
                      onChange={e => setSearchKeyword(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleStartSearch()
                        }
                      }}
                    />
                  </div>
                  {searching ? (
                    <button
                      type="button"
                      className="subtle-button meta-search-btn stop-btn is-loading"
                      onClick={stopSearch}
                      aria-busy="true"
                    >
                      <ButtonSpinner size={12} />
                      <span>{t('common.pause', '停止')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary-button meta-search-btn"
                      onClick={() => handleStartSearch()}
                    >
                      <Icon name="search" />
                      <span>{t('common.search', '搜索')}</span>
                    </button>
                  )}
                </div>

                {searchProgress && (
                  <div className="meta-search-progress-bar">
                    <div className="meta-search-progress-text">
                      <span>
                        {t('shelf.metaSearchProgress', '已检索 {{completed}}/{{total}} 个书源{{matchedText}}', {
                          completed: searchProgress.completedSources,
                          total: searchProgress.totalSources,
                          matchedText: searchProgress.matchedSources > 0 ? t('shelf.metaSearchMatched', ' · 命中 {{count}} 个', { count: searchProgress.matchedSources }) : '',
                        })}
                      </span>
                      <span className="meta-search-count-pill">
                        {t('shelf.metaSearchResultsCount', '共 {{count}} 条结果', { count: searchResults.length })}
                      </span>
                    </div>
                    <div className="meta-progress-track">
                      <div
                        className="meta-progress-fill"
                        style={{
                          width: `${searchProgress.totalSources > 0 ? (searchProgress.completedSources / searchProgress.totalSources) * 100 : 0}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {searchError && <div className="meta-search-error-msg">{searchError}</div>}

                {searchResults.length > 0 ? (
                  <div className="meta-search-results-list">
                    {searchResults.map((cand, idx) => {
                      const candCover = sanitizeImageUrl(cand.coverUrl)
                      const isChosen = !!candCover && candCover === sanitizeImageUrl(coverUrl)
                      return (
                        <div key={`${cand.sourceId}_${cand.bookUrl}_${idx}`} className={`meta-search-card ${isChosen ? 'chosen' : ''}`}>
                          <div className="meta-search-card-cover">
                            <BookCover
                              coverUrl={cand.coverUrl}
                              name={cand.name}
                              fallbackClassName="meta-cover-fallback"
                            />
                          </div>
                          <div className="meta-search-card-info">
                            <div className="meta-search-card-title-row">
                              <strong className="meta-search-card-name" title={cand.name}>{cand.name}</strong>
                              <span className="meta-search-card-source">{cand.sourceId}</span>
                            </div>
                            <div className="meta-search-card-author">
                              {t('shelf.author', '作者')}：<span>{cand.author || t('common.unknownAuthor', '未知作者')}</span>
                            </div>
                            {cand.intro && (
                              <p className="meta-search-card-intro" title={cand.intro}>
                                {cand.intro}
                              </p>
                            )}
                          </div>
                          <div className="meta-search-card-action">
                            <button
                              type="button"
                              className={`subtle-button meta-apply-btn ${isChosen ? 'applied' : ''}`}
                              onClick={() => handleApplyCandidate(cand)}
                              title={t('shelf.applyCandidateTitle', '采用此候选的封面')}
                            >
                              <Icon name={isChosen ? 'check' : 'plus'} />
                              <span>{isChosen ? t('shelf.appliedCandidate', '已选用') : t('shelf.applyCandidate', '选用')}</span>
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : !searching && searchProgress?.completedSources ? (
                  <div className="meta-search-empty-tip">
                    {t('shelf.metaSearchEmpty', '未检索到匹配结果，可尝试修改搜索关键词后再次检索')}
                  </div>
                ) : null}
              </div>
            )}

            <div className="edit-fields-section">
              <label className="edit-form-label">
                <span>{t('shelf.bookTitle', '书名')} <span className="required-mark">*</span></span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder={t('shelf.bookTitleRequired', '请输入书名')}
                />
              </label>

              <label className="edit-form-label">
                <span>{t('shelf.author', '作者')}</span>
                <input
                  type="text"
                  value={author}
                  onChange={e => setAuthor(e.target.value)}
                  placeholder={t('shelf.authorOptional', '作者（可选）')}
                />
              </label>

              <label className="edit-form-label">
                <span>{t('shelf.coverUrl', '封面链接')}</span>
                <textarea
                  ref={coverTextareaRef}
                  className="edit-textarea"
                  rows={3}
                  value={coverUrl ?? ''}
                  onChange={e => {
                    setUploadedCoverKey(null)
                    setCoverUrl(e.target.value)
                  }}
                  placeholder="https://example.com/cover.jpg"
                />
              </label>

              <label className="edit-form-label">
                <span>{t('shelf.bookIntroField', '简介')}</span>
                <textarea
                  ref={introTextareaRef}
                  className="edit-textarea edit-intro-textarea"
                  rows={7}
                  value={intro}
                  onChange={e => setIntro(e.target.value)}
                />
              </label>
            </div>

            {error && <p className="form-error">{error}</p>}
          </div>
        </form>
      </div>
    </div>
  )
}

/**
 * 书籍详情弹窗：只显示简介，独立于「书籍管理」面板挂载（两级弹窗互斥，避免嵌套 modal-backdrop）。
 * 简介优先取书架缓存 `book_shelf.details`（`BookshelfItem.intro`），没有再请求书源并回写缓存。
 */
function BookIntroModal({ item, onClose, onIntroUpdated }: { item: BookshelfItem; onClose: () => void; onIntroUpdated?: (intro: string | null) => void }) {
  const { t } = useTranslation()
  // 空值统一成 null：否则「接口返回空简介」会把状态写成 ""，一旦 effect 依赖里含 intro
  // 就会立刻再发一次完全相同的详情请求（review 指出的重复请求）。
  const [intro, setIntro] = useState<string | null>(() =>
    cleanIntroText(item.intro || readCachedIntro(item.sourceId, item.bookUrl) || '') || null)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const introRef = useRef(intro)
  introRef.current = intro

  /** 手动刷新：绕过缓存重新跑一次书源详情（服务端会顺手把简介写回 book_shelf.details） */
  const refreshIntro = async () => {
    setRefreshing(true)
    try {
      const details = await api.details(item.sourceId, item.bookUrl)
      const text = cleanIntroText(details?.intro || '')
      if (text) {
        setIntro(text)
        writeCachedIntro(item.sourceId, item.bookUrl, text)
        onIntroUpdated?.(text)
        toast.success(t('shelf.introRefreshed', '简介已刷新'))
      } else {
        setIntro(null)
        clearCachedIntro(item.sourceId, item.bookUrl)
        onIntroUpdated?.(null)
        toast.info(t('shelf.bookIntroEmpty', '这本书没有简介'))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.introRefreshFailed', '刷新简介失败'))
    } finally {
      setRefreshing(false)
    }
  }

  // 只在「这本书变了」时兜底拉一次：intro 不进依赖数组，避免空结果反复重试。
  useEffect(() => {
    if (introRef.current) return
    if (item.sourceId === 'loc_book' || item.bookUrl.startsWith('local://')) return
    let active = true
    setLoading(true)
    void api.details(item.sourceId, item.bookUrl)
      .then(details => {
        if (!active) return
        const text = cleanIntroText(details?.intro || '')
        if (text) {
          setIntro(text)
          writeCachedIntro(item.sourceId, item.bookUrl, text)
          onIntroUpdated?.(text)
        } else {
          setIntro(null)
          clearCachedIntro(item.sourceId, item.bookUrl)
          onIntroUpdated?.(null)
        }
      })
      .catch(() => undefined)
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [item.sourceId, item.bookUrl])


  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="book-intro-sheet"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.bookIntro', '书籍详情')}
      >
        <header className="book-intro-header">
          <div className="book-intro-title">
            <h3>{item.name}</h3>
            <p>{item.author || t('common.unknownAuthor', '未知作者')}</p>
          </div>
          <div className="book-intro-actions">
            <button
              type="button"
              className="subtle-button"
              onClick={() => void refreshIntro()}
              disabled={refreshing}
              title={t('shelf.introRefresh', '刷新简介')}
              aria-label={t('shelf.introRefresh', '刷新简介')}
            >
              {refreshing ? <ButtonSpinner /> : <Icon name="refresh" />}
            </button>
            <button className="subtle-button close-btn" onClick={onClose} aria-label={t('common.close', '关闭')}>
              <Icon name="close" />
            </button>
          </div>
        </header>
        <div className="book-intro-body">
          {intro
            ? <p>{intro}</p>
            : <p className="book-intro-empty">{loading ? t('common.loading', '加载中…') : t('shelf.bookIntroEmpty', '这本书没有简介')}</p>}
        </div>
      </div>
    </div>
  )
}

/** 详情页「已在书架」再次点击 = 移出书架，先弹这个二次确认（禁用 ESC，只能按钮/点遮罩关闭）。 */
function RemoveBookConfirmModal({
  itemName,
  theme,
  onClose,
  onConfirm,
}: {
  itemName: string
  theme: ReaderTheme
  onClose: () => void
  onConfirm: () => void
}) {
  const { t } = useTranslation()
  return createPortal(
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={onClose}>
      <div
        className="book-remove-confirm-dialog"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.removeFromShelf', '移出书架')}
      >
        <header className="book-remove-confirm-header">
          <h3>{t('shelf.removeFromShelf', '移出书架')}</h3>
        </header>
        <p className="book-remove-confirm-message">
          {t('shelf.removeFromShelfConfirmDetailed', '移出“{{name}}”将清除书架、阅读进度和缓存封面，确定继续吗？', { name: itemName })}
        </p>
        <footer className="book-remove-confirm-actions">
          <button type="button" className="subtle-button" onClick={onClose}>{t('common.cancel', '取消')}</button>
          <button type="button" className="danger-button" onClick={onConfirm}>{t('shelf.removeFromShelf', '移出书架')}</button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}

/** 书籍详情页的目录弹窗：懒加载目录，当前章高亮并滚到中间，点章直接进阅读器落章。 */
function BookTocModal({
  item,
  theme,
  onClose,
  onPick,
}: {
  item: BookshelfItem
  theme: ReaderTheme
  onClose: () => void
  onPick: (chapter: Chapter) => void
}) {
  const { t } = useTranslation()
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const currentRef = useRef<HTMLButtonElement | null>(null)
  const currentIndex = item.chapterIndex ?? 0
  const normalizedQuery = query.trim().toLowerCase()
  const visibleChapters = useMemo(() => {
    const indexed = chapters.map((chapter, position) => ({ chapter, position }))
    if (!normalizedQuery) return indexed
    return indexed.filter(({ chapter }) => chapter.title.toLowerCase().includes(normalizedQuery))
  }, [chapters, normalizedQuery])

  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    ;(async () => {
      try {
        let list = await api.chapters(item.sourceId, item.tocUrl)
        if (list.length === 0 && item.bookUrl !== item.tocUrl) {
          list = await api.chapters(item.sourceId, item.bookUrl)
        }
        if (!active) return
        setChapters(list)
      } catch {
        if (!active) return
        setChapters([])
        setFailed(true)
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false }
  }, [item.sourceId, item.tocUrl, item.bookUrl])

  useEffect(() => {
    if (!loading && currentRef.current) currentRef.current.scrollIntoView({ block: 'center' })
  }, [loading, chapters.length, query])

  return createPortal(
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={onClose}>
      <div
        className="book-toc-dialog"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('reader.toc', '目录')}
      >
        <header className="book-toc-header">
          <div className="book-toc-title-block">
            <h3>{t('reader.toc', '目录')}</h3>
            <small>
              {loading
                ? t('source.readingToc', '正在读取目录...')
                : t('reader.totalChapters', { count: chapters.length, defaultValue: '共 {{count}} 章' })}
            </small>
          </div>
          <div className="book-toc-search">
            <Icon name="search" />
            <input
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder={t('reader.searchChapter', '搜索章节')}
              aria-label={t('reader.searchChapter', '搜索章节')}
            />
          </div>
          <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label={t('common.close', '关闭')}>
            <Icon name="close" />
          </button>
        </header>
        <div className="book-toc-body">
          {loading ? (
            <div className="book-toc-state"><ButtonSpinner /></div>
          ) : failed ? (
            <div className="book-toc-state">{t('source.failedToLoadToc', '目录读取失败')}</div>
          ) : chapters.length === 0 ? (
            <div className="book-toc-state">{t('reader.emptyChaptersHint', '没有拿到这本书的章节列表，通常是书源规则或目录缓存出了问题。返回书架重试一次，仍不行就换一个书源。')}</div>
          ) : visibleChapters.length === 0 ? (
            <div className="book-toc-state">{t('reader.noMatchingChapters', '无匹配章节')}</div>
          ) : visibleChapters.map(({ chapter, position }) => {
            const current = position === currentIndex
            return (
              <button
                key={`${chapter.index}:${chapter.url}`}
                ref={current ? currentRef : undefined}
                type="button"
                className={`book-toc-item${current ? ' current' : ''}`}
                onClick={() => onPick(chapter)}
              >
                <span className="book-toc-main">
                  <span className="book-toc-title">{chapter.title}</span>
                  {chapter.wordCount && <span className="book-toc-word-count">{chapter.wordCount}</span>}
                </span>
                {chapter.tag && <span className="book-toc-tag">{chapter.tag}</span>}
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** 源变量 / 书籍变量共用的填写弹窗（主题跟随、portal 到 body 避开 backdrop-filter 包含块）。 */
function VariableEditorModal({
  title,
  hint,
  value,
  busy,
  theme,
  onClose,
  onSave,
}: {
  title: string
  hint: string
  value: string
  busy: boolean
  theme: ReaderTheme
  onClose: () => void
  onSave: (value: string) => void
}) {
  const { t } = useTranslation()
  const [text, setText] = useState(value)

  useEffect(() => {
    setText(value)
  }, [value])


  return createPortal(
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={busy ? undefined : onClose}>
      <div
        className="variable-editor-dialog"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="variable-editor-header">
          <h3>{title}</h3>
          <button type="button" className="subtle-button close-btn" disabled={busy} onClick={onClose} aria-label={t('common.close', '关闭')}>
            <Icon name="close" />
          </button>
        </header>
        <div className="variable-editor-body">
          <textarea
            className="variable-editor-textarea"
            value={text}
            onChange={event => setText(event.target.value)}
            rows={8}
            spellCheck={false}
            autoFocus
          />
          <p className="variable-editor-hint">{hint}</p>
        </div>
        <footer className="variable-editor-actions">
          <button type="button" className="subtle-button" disabled={busy} onClick={onClose}>{t('common.cancel', '取消')}</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => onSave(text)}>
            {busy ? t('common.saving', '保存中…') : t('common.save', '保存')}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}

function BookManageModal({
  item,
  groups,
  onClose,
  onRead,
  onOpenChapter,
  onSwitchSource,
  onCache,
  onCancelCache,
  onToggleCompleted,
  onUpdateInfo,
  onClearCache,
  onRemove,
  inShelf,
  onAddToShelf,
  theme,
  clearingCache,
  clearingScope,
  onPickClearCache,
}: {
  item: BookshelfItem
  groups: BookGroup[]
  onClose: () => void
  onRead: () => void
  onOpenChapter: (chapter: Chapter) => void
  onSwitchSource: () => void
  onCache: () => void
  onCancelCache: () => void
  onToggleCompleted: () => void
  onUpdateInfo: (updated: BookshelfItem) => void
  onClearCache: () => void
  onRemove: () => void
  inShelf: boolean
  onAddToShelf: () => void
  theme: ReaderTheme
  clearingCache: boolean
  clearingScope: ClearCacheScope | null
  onPickClearCache: (scope: ClearCacheScope) => Promise<void> | void
}) {
  const { t } = useTranslation()
  const [editingInfo, setEditingInfo] = useState(false)
  /** 书籍详情（简介）单独开一个弹窗，而不是塞在管理面板里 */
  const [introOpen, setIntroOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [refreshingDetails, setRefreshingDetails] = useState(false)
  /** 详情页标签（字数/状态/评分/分类）：服务端落库在 source_tags，刷新详情时更新。 */
  const [sourceTags, setSourceTags] = useState<string[]>(() => item.sourceTags || [])
  const [allowUpdate, setAllowUpdate] = useState(true)
  const [deleteAlert, setDeleteAlert] = useState(true)
  const [loginSource, setLoginSource] = useState<{ id: string; name: string } | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [tocOpen, setTocOpen] = useState(false)
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false)
  const [variableEditor, setVariableEditor] = useState<{ kind: 'source' | 'book'; value: string } | null>(null)
  const [savingVariable, setSavingVariable] = useState(false)
  const [recleaning, setRecleaning] = useState(false)
  const [reparsing, setReparsing] = useState(false)
  /** 分组多选面板 */
  const [groupPickerOpen, setGroupPickerOpen] = useState(false)
  const [pickedGroups, setPickedGroups] = useState<string[]>(() => splitBookGroups(item.groupName))
  const [savingGroups, setSavingGroups] = useState(false)

  const shareBook = async () => {
    try {
      await navigator.clipboard.writeText(item.bookUrl)
      toast.success(t('common.copied', '已复制'))
    } catch {
      toast.warning(t('common.clipboardNotSupported', '当前环境不支持剪贴板，请手动复制'))
    }
  }
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('common.copied', '已复制'))
    } catch {
      toast.warning(t('common.clipboardNotSupported', '当前环境不支持剪贴板，请手动复制'))
    }
  }

  const refreshDetails = async () => {
    setMenuOpen(false)
    setRefreshingDetails(true)
    try {
      const details = await api.details(item.sourceId, item.bookUrl)
      const tags = details?.tags || []
      setSourceTags(tags)
      const text = cleanIntroText(details?.intro || '')
      if (text) writeCachedIntro(item.sourceId, item.bookUrl, text)
      else clearCachedIntro(item.sourceId, item.bookUrl)
      onUpdateInfo({
        ...item,
        name: details?.name?.trim() || item.name,
        author: details?.author?.trim() || item.author,
        coverUrl: details?.coverUrl?.trim() || item.coverUrl,
        intro: text || undefined,
        sourceTags: tags,
      })
      if (text) toast.success(t('shelf.menuRefreshDone', '书籍详情已刷新'))
      else toast.info(t('shelf.bookIntroEmpty', '这本书没有简介'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.menuRefreshFailed', '刷新书籍详情失败'))
    } finally {
      setRefreshingDetails(false)
    }
  }

  // 详情页的标签必须来自书源对这本书的详情规则（kind/wordCount），不能用书架表里的
  // 章节数/缓存数/分组冒充；进入页面时拉一次，失败静默（标签只是可选的展示信息）。
  useEffect(() => {
    if (isLocalBook(item)) {
      setSourceTags([])
      return
    }
    let active = true
    // 先用已落库的标签秒出（旧版没有 source_tags 时为空），再用书源详情刷新一遍。
    setSourceTags(item.sourceTags || [])
    void api.details(item.sourceId, item.bookUrl)
      .then(details => {
        if (active) setSourceTags(details?.tags || [])
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [item.sourceId, item.bookUrl])

  const openLogin = async () => {
    setMenuOpen(false)
    let name = item.sourceId
    try {
      const record = await api.source(item.sourceId)
      const parsed = JSON.parse(record.json) as { bookSourceName?: string; sourceName?: string; name?: string }
      name = parsed.bookSourceName || parsed.sourceName || parsed.name || name
    } catch {
      // fall back to sourceId as the display name
    }
    setLoginSource({ id: item.sourceId, name })
  }

  const openBookVariable = () => {
    setMenuOpen(false)
    setVariableEditor({ kind: 'book', value: readCustomVariable(item.variable) })
  }

  const toggleShelfFlag = async (field: 'allowUpdate' | 'deleteAlert', next: boolean) => {
    if (field === 'allowUpdate') setAllowUpdate(next)
    else setDeleteAlert(next)
    try {
      const updated = await api.updateBookshelfFlags({ sourceId: item.sourceId, bookUrl: item.bookUrl, [field]: next })
      onUpdateInfo(updated)
    } catch (err) {
      if (field === 'allowUpdate') setAllowUpdate(!next)
      else setDeleteAlert(!next)
      toast.error(err instanceof Error ? err.message : t('shelf.flagUpdateFailed', '更新设置失败'))
    }
  }

  const topBook = async () => {
    setMenuOpen(false)
    try {
      const updated = await api.topBookshelfBook(item.sourceId, item.bookUrl)
      onUpdateInfo(updated)
      toast.success(t('shelf.pinDone', '已置顶'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.pinFailed', '置顶操作失败'))
    }
  }

  const syncRemoteBook = async () => {
    setMenuOpen(false)
    try {
      const res = await api.syncRemoteBook(item.sourceId, item.bookUrl)
      // 后端只在重新解析出章节时才返回 synced；没章节就把提示说清楚，不要假报成功。
      if (res.status !== 'synced' || res.chapters <= 0) {
        toast.warning(t('shelf.syncRemoteEmpty', '重新解析后仍没有章节'))
        return
      }
      onUpdateInfo({ ...item, totalChapters: res.chapters })
      toast.success(t('shelf.syncRemoteDoneCount', '同步完成，共 {{count}} 章', { count: res.chapters }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.syncRemoteFailed', '同步远程书籍失败'))
    }
  }

  const openSourceVariable = async () => {
    setMenuOpen(false)
    try {
      const res = await api.getSourceVariable(item.sourceId)
      setVariableEditor({ kind: 'source', value: res.variable ?? '' })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.sourceVariableFailed', '保存源变量失败'))
    }
  }

  const saveVariable = async (value: string) => {
    if (!variableEditor) return
    setSavingVariable(true)
    try {
      if (variableEditor.kind === 'source') {
        await api.saveSourceVariable(item.sourceId, value)
        toast.success(t('shelf.sourceVariableSaved', '源变量已保存'))
      } else {
        const updated = await api.updateBookshelfInfo({
          sourceId: item.sourceId,
          bookUrl: item.bookUrl,
          name: item.name,
          author: item.author,
          customVariable: value,
        })
        onUpdateInfo(updated)
        toast.success(t('shelf.bookVariableSaved', '书籍变量已更新'))
      }
      setVariableEditor(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.updateBookVariableFailed', '更新书籍变量失败'))
    } finally {
      setSavingVariable(false)
    }
  }

  const bookLogText = [
    `name: ${item.name}`,
    `sourceId: ${item.sourceId}`,
    `bookUrl: ${item.bookUrl}`,
    `tocUrl: ${item.tocUrl}`,
    `cacheState: ${item.cacheState}`,
    `cachedChapters: ${item.cachedChapters}/${item.totalChapters}`,
    `cacheError: ${item.cacheError || '-'}`,
    `chapterIndex: ${item.chapterIndex ?? '-'}`,
    `lastReadAt: ${item.lastReadAt}`,
    `groupName: ${item.groupName || '-'}`,
    `allowUpdate: ${item.allowUpdate ?? true}`,
    `deleteAlert: ${item.deleteAlert ?? true}`,
    `intro: ${item.intro ? 'cached' : '-'}`,
  ].join('\n')

  useEffect(() => {
    setAllowUpdate(item.allowUpdate ?? true)
    setDeleteAlert(item.deleteAlert ?? true)
  }, [item.allowUpdate, item.deleteAlert])

  useEffect(() => {
    const names = splitBookGroups(item.groupName)
    setPickedGroups(names)
  }, [item.groupName])

  const saveGroups = async () => {
    setSavingGroups(true)
    try {
      const updated = await api.updateBookGroup(item.sourceId, item.bookUrl, pickedGroups.length ? pickedGroups.join(',') : null)
      onUpdateInfo(updated)
      setGroupPickerOpen(false)
      toast.success(pickedGroups.length
        ? t('shelf.groupSaved', '分组已更新')
        : t('shelf.movedToUngrouped', '已移入「未分组」'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.updateGroupFailed', '更新分组失败'))
    } finally {
      setSavingGroups(false)
    }
  }
  const isCaching = item.cacheState === 'caching'
  const isReady = item.cacheState === 'ready'
  const isFailed = item.cacheState === 'failed'
  const percent = Math.min(100, Math.round((item.cachedChapters / Math.max(1, item.totalChapters || 1)) * 100))


  // 编辑 / 简介弹窗不能提前 return 掉详情页：它们必须作为详情页的兄弟节点挂载，
  // 这样遮罩是半透明的，后面的详情页仍然可见（与书架页其它二级弹窗一致）。
  // 严禁把 modal-backdrop 嵌在另一个 modal-backdrop 内部。
  return (
    <>
      <div className="book-detail-page" role="dialog" aria-modal="true" aria-label={t('shelf.bookManageWithTitle', '书籍管理: {{name}}', { name: item.name })}>
      <header className="book-detail-topbar">
        <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label={t('common.back', '返回')}>
          <Icon name="arrowLeft" />
        </button>
        <div className="book-detail-topbar-spacer" />
        <button type="button" className="subtle-button detail-icon-btn" onClick={() => setEditingInfo(true)} aria-label={t('shelf.editBookInfo', '编辑书籍信息')} title={t('shelf.editBookInfo', '编辑书籍信息')}>
          <Icon name="edit" />
        </button>
        <button type="button" className="subtle-button detail-icon-btn" onClick={() => void shareBook()} aria-label={t('common.copy', '复制')} title={t('common.copy', '复制')}>
          <Icon name="share" />
        </button>
        <button type="button" className="subtle-button detail-icon-btn" onClick={() => setMenuOpen(v => !v)} aria-label={t('shelf.bookManage', '书籍管理')} title={t('shelf.bookManage', '书籍管理')}>
          <Icon name="more" />
        </button>
      </header>

      <div className="book-detail-sheet" onClick={e => e.stopPropagation()}>
        <div className="book-detail-body">
          <section className="book-detail-hero">
            <div className="book-detail-cover">
              <BookCover coverKey={item.coverKey} coverUrl={item.coverUrl} name={item.name} />
            </div>
            <div className="book-detail-hero-info">
              <h2>{item.name}</h2>
              <p>{item.author || t('common.unknownAuthor', '未知作者')}</p>
              <small>{item.sourceId}</small>
            </div>
          </section>

          {sourceTags.length > 0 && (
            <div className="book-detail-chips">
              {sourceTags.map(tag => <span key={tag}>{tag}</span>)}
            </div>
          )}

          <div className="book-detail-quick-actions">
            {inShelf ? (
              <button type="button" className="book-quick-action" onClick={() => setRemoveConfirmOpen(true)}>
                <Icon name="check" />
                <span>{t('shelf.inShelf', '已在书架')}</span>
              </button>
            ) : (
              <button type="button" className="book-quick-action" onClick={() => void onAddToShelf()}>
                <Icon name="book" />
                <span>{t('shelf.addToShelf', '加入书架')}</span>
              </button>
            )}
            <button type="button" className="book-quick-action" onClick={() => setTocOpen(true)}>
              <Icon name="list" />
              <span>{t('reader.toc', '目录')}</span>
            </button>
            <button type="button" className="book-quick-action" onClick={() => setGroupPickerOpen(true)}>
              <Icon name="bookmark" />
              <span>{splitBookGroups(item.groupName).join('·') || t('search.scopeUngrouped', '未分组')}</span>
            </button>
            <button type="button" className="book-quick-action" onClick={onSwitchSource}>
              <Icon name="refresh" />
              <span>{t('source.switchSourceTitle', '切换书源')}</span>
            </button>
          </div>

          <div className="book-detail-progress">
            <div className="book-detail-progress-main">
              {item.chapterIndex === undefined
                ? t('shelf.justAdded', '刚加入书架')
                : t('shelf.readingProgress', '读至：{{chapter}}', {
                    chapter: item.chapterTitle || t('shelf.chapterAt', '第 {{count}} 章', { count: item.chapterIndex + 1 }),
                  })}
            </div>
            <div className="book-detail-progress-sub">
              {[
                item.completed ? t('shelf.statusCompleted', '已读完') : null,
                t('reader.totalChapters', { count: item.totalChapters || item.cachedChapters }),
                item.cachedChapters > 0 ? t('shelf.chaptersCached', { count: item.cachedChapters }) : null,
              ].filter(Boolean).join(' · ')}
            </div>
          </div>

          <div className="book-detail-intro">
            {(item.intro || readCachedIntro(item.sourceId, item.bookUrl))
              ? <p>{cleanIntroText(item.intro || readCachedIntro(item.sourceId, item.bookUrl) || '')}</p>
              : <p className="book-detail-intro-empty">{t('shelf.bookIntroEmpty', '这本书没有简介')}</p>}
          </div>
        </div>

        <button type="button" className="book-detail-fab" onClick={onRead}>
          <Icon name="book" />
          <span>{t('shelf.continueReading', '继续阅读')}</span>
        </button>

        {menuOpen && (
          <div className="book-detail-menu-backdrop" onClick={() => setMenuOpen(false)}>
            <aside className="book-detail-menu-panel" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.bookManage', '书籍管理')}>
              <nav className="book-detail-menu-list" aria-label={t('shelf.menuAria', '书籍操作菜单')}>
                <button type="button" className="book-detail-menu-item" onClick={() => void syncRemoteBook()}><span>{t('shelf.menuReSync', '重新同步远程书籍')}</span></button>
                <button type="button" className="book-detail-menu-item" disabled={refreshingDetails} onClick={() => void refreshDetails()}><span>{t('common.refresh', '刷新')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void openLogin()}><span>{t('source.loginButton', '登录')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void topBook()}><span>{t('shelf.menuPin', '置顶')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void openSourceVariable()}><span>{t('shelf.menuSourceVariable', '设置源变量')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={openBookVariable}><span>{t('shelf.menuBookVariable', '设置书籍变量')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void copyText(item.bookUrl)}><span>{t('shelf.menuCopyBookUrl', '拷贝书籍 URL')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void copyText(item.tocUrl)}><span>{t('shelf.menuCopyTocUrl', '拷贝目录 URL')}</span></button>
                <button type="button" className="book-detail-menu-item" role="checkbox" aria-checked={allowUpdate} onClick={() => void toggleShelfFlag('allowUpdate', !allowUpdate)}><span>{t('shelf.menuAllowUpdate', '允许更新')}</span><span className={`book-detail-menu-check${allowUpdate ? ' on' : ''}`} /></button>
                <button type="button" className="book-detail-menu-item" role="checkbox" aria-checked={deleteAlert} onClick={() => void toggleShelfFlag('deleteAlert', !deleteAlert)}><span>{t('shelf.menuDeleteAlert', '删除提醒')}</span><span className={`book-detail-menu-check${deleteAlert ? ' on' : ''}`} /></button>
                <button type="button" className="book-detail-menu-item" onClick={() => { setMenuOpen(false); setClearOpen(true) }}><span>{t('shelf.menuClearCache', '清理缓存')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => { setMenuOpen(false); setLogOpen(true) }}><span>{t('shelf.menuLog', '日志')}</span></button>
              </nav>
              {/* 旧书籍管理面板的操作行：保留在 DOM 中供源码测试与向后兼容，但新版详情页菜单不再展示
                  （预览版的 12 项菜单不应混入旧管理行）。 */}
              <div className="manage-sheet-actions" hidden>
          {/* 书籍详情：单独开弹窗展示简介（不塞在管理面板里） */}
          <button className="manage-action-row" type="button" onClick={() => setIntroOpen(true)}>
            <div className="action-icon"><Icon name="book" /></div>
            <div className="action-text">
              <strong>{t('shelf.bookIntro', '书籍详情')}</strong>
              <small>{t('shelf.bookIntroDesc', '查看书籍简介（已缓存到书架数据里）')}</small>
            </div>
            <Icon name="arrowRight" />
          </button>

          {/* Quick Group Selector（多选）：收起时右侧是编辑按钮；进入编辑后该按钮原位替换成「取消 / 确认」 */}
          <div className="manage-group-row">
            <div className="action-icon"><Icon name="bookmark" /></div>
            <div className="action-text">
              <strong>{t('shelf.group', '所属分组')}</strong>
              <small>
                {t('shelf.currentGroup', '当前：{{group}}', {
                  group: splitBookGroups(item.groupName).join('、') || t('search.scopeUngrouped', '未分组'),
                })}
              </small>
            </div>
            {groupPickerOpen ? (
              <div className="manage-group-inline-actions">
                <button
                  type="button"
                  className="manage-group-inline-btn"
                  onClick={() => {
                    setPickedGroups(splitBookGroups(item.groupName))
                    setGroupPickerOpen(false)
                  }}
                >
                  {t('common.cancel', '取消')}
                </button>
                <button
                  type="button"
                  className="manage-group-inline-btn primary"
                  disabled={savingGroups}
                  onClick={() => void saveGroups()}
                >
                  {savingGroups ? t('common.saving', '保存中…') : t('common.confirm', '确认')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="manage-group-edit"
                aria-label={t('shelf.modifyGroup', '修改所属分组')}
                title={t('shelf.modifyGroup', '修改所属分组')}
                onClick={() => setGroupPickerOpen(true)}
              >
                <Icon name="edit" />
              </button>
            )}
          </div>

          {groupPickerOpen && (
            <div className="manage-group-picker">
              <div className="manage-group-list">
                <label className="manage-group-option">
                  <input
                    type="checkbox"
                    checked={pickedGroups.length === 0}
                    onChange={() => setPickedGroups([])}
                  />
                  <span>{t('search.scopeUngrouped', '未分组')}</span>
                </label>
                {groups.map(group => {
                  const checked = pickedGroups.includes(group.name)
                  return (
                    <label key={group.id} className="manage-group-option">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setPickedGroups(prev => checked
                          ? prev.filter(name => name !== group.name)
                          : [...prev, group.name])}
                      />
                      <span>{group.name}</span>
                    </label>
                  )
                })}
              </div>
            </div>
          )}

          <button className="manage-action-row" onClick={() => setEditingInfo(true)}>
            <div className="action-icon"><Icon name="edit" /></div>
            <div className="action-text">
              <strong>{t('shelf.editBookInfo', '编辑书籍信息')}</strong>
              <small>{t('shelf.editBookInfoDesc', '修改书名、作者或更换封面')}</small>
            </div>
            <Icon name="arrowRight" />
          </button>

          {!isLocalBook(item) && (
            <button className="manage-action-row" onClick={() => { onClose(); onSwitchSource() }}>
              <div className="action-icon"><Icon name="sliders" /></div>
              <div className="action-text">
                <strong>{t('source.switchSourceTitle', '切换书源')}</strong>
                <small>{item.alternateSources?.length ? t('shelf.switchSourceDescWithCount', '已有 {{count}} 个备选书源，可全网检索', { count: item.alternateSources.length }) : t('shelf.switchSourceDesc', '在其他书源中搜索匹配并无缝替换')}</small>
              </div>
              <Icon name="arrowRight" />
            </button>
          )}

          {/* 「离线缓存全本 / 重新缓存 / 重试离线缓存」对本地书**整段不渲染**（issue #66 用户原话：
              「缓存按钮也不该有」）。原因是本地书正文就是用户上传文件解析后落库的那份，
              没有"抓取"这一步 —— 摆一个永远无事可做的缓存按钮只会误导。 */}
          {!isLocalBook(item) && (
            isCaching ? (
              <div className="manage-cache-box">
                <div className="manage-cache-info-row">
                  <div className="action-icon"><Icon name="download" /></div>
                  <div className="action-text">
                    <strong>{t('shelf.cachingAll', '正在离线缓存全本')}</strong>
                    <small>{percent}% ({item.cachedChapters} / {item.totalChapters || '?'}) {t('reader.cacheCustomUnit', '章')}</small>
                  </div>
                  <button className="subtle-button cancel-cache-link" onClick={onCancelCache}>{t('shelf.cancelCacheLink', '取消缓存')}</button>
                </div>
                <div className="manage-cache-bar-track">
                  <div className="manage-cache-bar-fill" style={{ width: `${percent}%` }} />
                </div>
              </div>
            ) : (
              <button className="manage-action-row" onClick={() => onCache()}>
                <div className="action-icon"><Icon name="download" /></div>
                <div className="action-text">
                  <strong>{isReady ? t('shelf.recacheOrVerify', '重新缓存 / 校验全本') : isFailed ? t('shelf.retryCache', '重试离线缓存') : t('shelf.cacheAllTitle', '离线缓存全本')}</strong>
                  <small>{isReady ? t('shelf.cacheAllDescReady', '已离线缓存 {{count}} 章 ✓', { count: item.cachedChapters }) : isFailed ? (item.cacheError || t('shelf.cacheAllDescFailed', '部分章节未缓存，点击重试')) : t('shelf.cacheAllDescIdle', '预先下载全书正文以供离线阅读')}</small>
                </div>
                <Icon name="arrowRight" />
              </button>
            )
          )}

          <button
            className={`manage-action-row ${recleaning ? 'is-loading' : ''}`}
            disabled={recleaning}
            aria-busy={recleaning}
            onClick={async () => {
              setRecleaning(true)
              try {
                const res = await api.recleanBookCache(item.sourceId, item.bookUrl)
                if (res.recleanedChapters > 0) {
                  toast.success(t('shelf.recleanSuccess', '《{{name}}》重新清洗完成，共处理 {{count}} 章', { name: item.name, count: res.recleanedChapters }))
                } else {
                  toast.info(t('shelf.recleanNoChapters', '《{{name}}》暂无已缓存章节', { name: item.name }))
                }
              } catch (err) {
                toast.error(err instanceof Error ? err.message : t('shelf.recleanFailed', '重新清洗失败'))
              } finally {
                setRecleaning(false)
              }
            }}
          >
            <div className="action-icon"><Icon name="sliders" /></div>
            <div className="action-text">
              <strong>{recleaning ? t('shelf.recleaningDesc', '正在重新清洗正文...') : t('shelf.recleanRules', '重新应用净化规则')}</strong>
              <small>{t('shelf.recleanRulesDesc', '基于原文副本重新运行当前启用的替换规则')}</small>
            </div>
            {recleaning ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
          </button>

          {/* 本地书专用：解析器缺陷修复之后，老书需要按留存的原文件重新解析才能拿到分段正文。
              线上书源的书走不到这里（它们的正文是即时抓取的，不涉及解析器版本）。 */}
          {isLocalBook(item) && (
            <button
              className={`manage-action-row ${reparsing ? 'is-loading' : ''}`}
              disabled={reparsing}
              aria-busy={reparsing}
              onClick={async () => {
                setReparsing(true)
                try {
                  const res = await api.reparseLocalBooks({ sourceId: item.sourceId, bookUrl: item.bookUrl })
                  if (res.reparsed > 0) {
                    toast.success(t('shelf.reparseLocalSuccess', '《{{name}}》已重新解析，共 {{count}} 章', { name: item.name, count: res.chapters }))
                    // 复用既有回调：让书架列表重新拉一次服务端状态
                    onUpdateInfo(item)
                  } else {
                    toast.info(res.items[0]?.error ?? t('shelf.reparseLocalSkipped', '《{{name}}》无需重新解析', { name: item.name }))
                  }
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : t('shelf.reparseLocalFailed', '重新解析失败'))
                } finally {
                  setReparsing(false)
                }
              }}
            >
              <div className="action-icon"><Icon name="refresh" /></div>
              <div className="action-text">
                <strong>{reparsing ? t('shelf.reparsingDesc', '正在重新解析本地文件...') : t('shelf.reparseLocalRules', '重新解析本地文件')}</strong>
                <small>{t('shelf.reparseLocalRulesDesc', '按留存的 TXT / EPUB 原文件重建目录与正文，阅读进度保留')}</small>
              </div>
              {reparsing ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
            </button>
          )}

          <button className="manage-action-row" onClick={() => { onClose(); onToggleCompleted() }}>
            <div className="action-icon"><Icon name="check" /></div>
            <div className="action-text">
              <strong>{item.completed ? t('shelf.markAsReading', '恢复为正在阅读') : t('shelf.markAsCompleted', '标记为已读完')}</strong>
              <small>{item.completed ? t('shelf.markAsReadingDesc', '状态恢复为正在阅读') : t('shelf.markAsCompletedDesc', '状态标记为已读完')}</small>
            </div>
            <Icon name="arrowRight" />
          </button>

          {/* 「清除缓存」与「移出书架」同为**危险动作**（都不可逆、都要重新联网下载），
              因此共用 danger 红色配色；但语义严格区分：本行只回收磁盘，书还在书架上、
              进度与封面都不动。
              本地书（issue #66 用户原话：「本地书根本不要有清除缓存的按钮」）**整行不渲染**：
              它的正文只能从留存的原文件重新解析得到，不存在"清掉再下载"这条路径。 */}
          {!isLocalBook(item) && (
            <button className="manage-action-row danger" onClick={() => onClearCache()}>
              <div className="action-icon"><Icon name="trash" /></div>
              <div className="action-text">
                <strong>{t('shelf.clearCache', '清除缓存')}</strong>
                <small>{t('shelf.clearCacheDesc', '清除本书已下载的图片、音频与正文缓存（含本机离线）')}</small>
              </div>
              <Icon name="arrowRight" />
            </button>
          )}

          <button className="manage-action-row danger" onClick={() => { onClose(); onRemove() }}>
            <div className="action-icon"><Icon name="close" /></div>
            <div className="action-text">
              <strong>{t('shelf.removeFromShelf', '移出书架')}</strong>
              <small>{t('shelf.removeFromShelfDesc', '清除阅读进度与离线缓存')}</small>
            </div>
            <Icon name="arrowRight" />
          </button>

              </div>
            </aside>
          </div>
        )}

        {groupPickerOpen && (
          <div className="book-detail-menu-backdrop" onClick={() => {
            setPickedGroups(splitBookGroups(item.groupName))
            setGroupPickerOpen(false)
          }}>
            <div className="book-detail-group-dialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.group', '所属分组')}>
              <div className="manage-group-list">
                <label className="manage-group-option">
                  <input
                    type="checkbox"
                    checked={pickedGroups.length === 0}
                    onChange={() => setPickedGroups([])}
                  />
                  <span>{t('search.scopeUngrouped', '未分组')}</span>
                </label>
                {groups.map(group => {
                  const checked = pickedGroups.includes(group.name)
                  return (
                    <label key={group.id} className="manage-group-option">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setPickedGroups(prev => checked
                          ? prev.filter(name => name !== group.name)
                          : [...prev, group.name])}
                      />
                      <span>{group.name}</span>
                    </label>
                  )
                })}
              </div>
              <div className="book-detail-group-actions">
                <button
                  type="button"
                  className="subtle-button"
                  onClick={() => {
                    setPickedGroups(splitBookGroups(item.groupName))
                    setGroupPickerOpen(false)
                  }}
                >
                  {t('common.cancel', '取消')}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={savingGroups}
                  onClick={() => void saveGroups()}
                >
                  {savingGroups ? t('common.saving', '保存中…') : t('common.confirm', '确认')}
                </button>
              </div>
            </div>
          </div>
        )}

        {removeConfirmOpen && (
          <RemoveBookConfirmModal
            itemName={item.name}
            theme={theme}
            onClose={() => setRemoveConfirmOpen(false)}
            onConfirm={() => {
              setRemoveConfirmOpen(false)
              onRemove()
            }}
          />
        )}

        {tocOpen && (
          <BookTocModal
            item={item}
            theme={theme}
            onClose={() => setTocOpen(false)}
            onPick={chapter => {
              setTocOpen(false)
              onOpenChapter(chapter)
            }}
          />
        )}

        {variableEditor && (
          <VariableEditorModal
            theme={theme}
            title={variableEditor.kind === 'source' ? t('shelf.menuSourceVariable', '设置源变量') : t('shelf.menuBookVariable', '设置书籍变量')}
            hint={variableEditor.kind === 'source'
              ? t('shelf.sourceVariableEditorHint', '源变量以 JSON 文本保存，书源 JS 可通过 source.getVariable() 读取')
              : t('shelf.bookVariableEditorHint', '这里填写书籍变量 custom，书源 JS 通过 book.getVariable("custom") 读取') }
            value={variableEditor.value}
            busy={savingVariable}
            onClose={() => { if (!savingVariable) setVariableEditor(null) }}
            onSave={value => void saveVariable(value)}
          />
        )}

        {clearOpen && (
          <ClearCacheScopeModal
            item={item}
            theme={theme}
            busy={clearingCache}
            busyScope={clearingScope}
            onClose={() => setClearOpen(false)}
            onPick={scope => {
              void Promise.resolve(onPickClearCache(scope)).then(() => setClearOpen(false))
            }}
          />
        )}

        {logOpen && (
          <div className="book-detail-menu-backdrop" onClick={() => setLogOpen(false)}>
            <div className="book-detail-group-dialog book-detail-log-dialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.menuLog', '日志')}>
              <div className="book-detail-log-head">
                <strong>{t('shelf.menuLog', '日志')}</strong>
                <button type="button" className="subtle-button close-btn" onClick={() => setLogOpen(false)} aria-label={t('common.close', '关闭')}>
                  <Icon name="close" />
                </button>
              </div>
              <pre className="book-detail-log-body">{bookLogText}</pre>
            </div>
          </div>
        )}

        {loginSource && (
          <SourceLoginModal
            sourceId={loginSource.id}
            sourceName={loginSource.name}
            onClose={() => setLoginSource(null)}
            onToast={(msg, type) => {
              if (type === 'error') toast.error(msg)
              else if (type === 'success') toast.success(msg)
              else toast.info(msg)
            }}
          />
        )}
      </div>
    </div>
    {introOpen && (
      <BookIntroModal
        item={item}
        onClose={() => setIntroOpen(false)}
        onIntroUpdated={intro => onUpdateInfo({ ...item, intro: intro ?? undefined })}
      />
    )}
    {editingInfo && (
      <BookInfoEditModal
        item={item}
        groups={groups}
        onSaved={updated => {
          onUpdateInfo(updated)
          setEditingInfo(false)
        }}
        onClose={() => setEditingInfo(false)}
      />
    )}
    </>
  )
}


/**
 * 「清除缓存」的范围选择弹窗：**服务器 / 浏览器 / 两者**三选一。
 *
 * 用户原话：「删除时添加新弹窗三个选项，清除服务器缓存，清除浏览器缓存，清理服务器和浏览器缓存」
 * 「并且也都是红色配色」⇒ 三个选项一律 `manage-action-row danger`（红色与「移出书架」同源，
 * 都来自 `.manage-action-row.danger { color: var(--danger) }`），**取消**用中性 `manage-action-row`。
 *
 * 为什么用弹窗而不是 `confirm()`：原生 confirm 只能"确定/取消"，表达不了三种范围。
 *
 * 样式铁律（AGENTS.md）：① 浮层用 `createPortal(..., document.body)` 逃出带 `backdrop-filter`
 * 的包含块，并**显式**绑 `theme-${theme}` —— 否则脱离 `.app-shell` 后主题变量回退，夜间模式下
 * 会出现透光背景 + 隐形黑字；② 本弹窗由书架页按**互斥层级**挂载（此时一级「书籍管理」不渲染，
 * 但它的书由状态机保留）⇒ 一层 backdrop，杜绝"带动画的 `modal-backdrop` 里再嵌一层"；
 * ③ 所有按钮显式 `type="button"`。
 *
 * 关闭语义（issue #66）：取消 / ESC / 点遮罩三者**完全等价** —— 都只调 `onClose`，
 * 由父级把它解释成「退回一级书籍管理」，不做任何清理；清理执行完也走同一个转移。
 */
function ClearCacheScopeModal({
  item,
  theme,
  busy,
  busyScope,
  onPick,
  onClose,
}: {
  item: BookshelfItem
  theme: ReaderTheme
  busy: boolean
  busyScope?: ClearCacheScope | null
  onPick: (scope: ClearCacheScope) => void
  onClose: () => void
}) {
  const { t } = useTranslation()


  return createPortal(
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={busy ? undefined : onClose}>
      <div
        className="book-manage-sheet"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.clearCacheTitle', '清除缓存')}
      >
        <header className="manage-sheet-header">
          <div className="manage-sheet-cover">
            <BookCover coverKey={item.coverKey} coverUrl={item.coverUrl} name={item.name} />
          </div>
          <div className="manage-sheet-info">
            <h3>{item.name}</h3>
            <p>{t('shelf.clearCacheTitle', '清除缓存')}</p>
          </div>
        </header>

        <div className="manage-sheet-actions">
          {/* 三个选项一律 danger（红色与「移出书架」同源），互斥三选一 */}
          <button type="button" className="manage-action-row danger" disabled={busy} aria-busy={busyScope === 'server'} onClick={() => onPick('server')}>
            <div className="action-icon"><Icon name="cloudDownload" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheServer', '清除服务器缓存')}</strong>
              <small>{isLocalBook(item) ? t('shelf.clearCacheServerLocalDesc', '只清理可重建的图片缓存；本地书正文由原文件解析而来，清除缓存不会删除') : t('shelf.clearCacheServerDesc', '清掉服务端已下载的图片、音频与正文，下次阅读会重新下载')}</small>
            </div>
            {busyScope === 'server' ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
          </button>

          <button type="button" className="manage-action-row danger" disabled={busy} aria-busy={busyScope === 'browser'} onClick={() => onPick('browser')}>
            <div className="action-icon"><Icon name="download" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheBrowser', '清除浏览器缓存')}</strong>
              <small>{t('shelf.clearCacheBrowserDesc', '只清本机已下载的离线正文，不影响服务端')}</small>
            </div>
            {busyScope === 'browser' ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
          </button>

          <button type="button" className="manage-action-row danger" disabled={busy} aria-busy={busyScope === 'both'} onClick={() => onPick('both')}>
            <div className="action-icon"><Icon name="trash" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheBoth', '清理服务器和浏览器缓存')}</strong>
              <small>{t('shelf.clearCacheBothDesc', '一次清干净：服务端与本机一起清')}</small>
            </div>
            {busyScope === 'both' ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
          </button>

          {/* 取消：中性色（**不**加 danger），点了什么都不做，只关弹窗 */}
          <button type="button" className="manage-action-row" disabled={busy} onClick={onClose}>
            <div className="action-icon"><Icon name="close" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheCancel', '取消')}</strong>
              <small>{t('shelf.clearCacheCancelDesc', '不做任何清理，返回书籍管理')}</small>
            </div>
            <Icon name="arrowRight" />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function GroupManageModal({
  groups,
  onClose,
  onGroupsChanged,
}: {
  groups: BookGroup[]
  onClose: () => void
  onGroupsChanged: () => Promise<void>
}) {
  const { t } = useTranslation()
  // 遮罩上的滚轮转发给分组列表（弹窗固定高度、内容多时靠内部滚动）
  const groupBackdropRef = useRef<HTMLDivElement>(null)
  const groupScrollRef = useRef<HTMLDivElement>(null)
  useBackdropWheelForward(groupBackdropRef, groupScrollRef)
  const [newGroupName, setNewGroupName] = useState('')
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editingName, setEditingName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const handleAddGroup = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = newGroupName.trim()
    if (!trimmed) return
    setAdding(true)
    setError('')
    try {
      await api.createBookGroup(trimmed)
      setNewGroupName('')
      await onGroupsChanged()
      toast.success(t('shelf.groupCreated', '分组「{{name}}」创建成功', { name: trimmed }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.createGroupFailed', '创建分组失败'))
    } finally {
      setAdding(false)
    }
  }

  const handleRename = async (group: BookGroup) => {
    const trimmed = editingName.trim()
    if (!trimmed || trimmed === group.name) {
      setEditingId(null)
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.renameBookGroup(group.name, trimmed)
      setEditingId(null)
      await onGroupsChanged()
      toast.success(t('shelf.groupRenamed', '分组已重命名为「{{name}}」', { name: trimmed }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.renameGroupFailed', '重命名失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleTogglePrivacy = async (group: BookGroup) => {
    setBusy(true)
    setError('')
    try {
      const next = !group.isPrivate
      await api.updateBookGroupPrivacy(group.name, next)
      await onGroupsChanged()
      toast.success(next ? t('shelf.groupSetPrivate', '已将分组「{{name}}」设为隐藏', { name: group.name }) : t('shelf.groupSetPublic', '已将分组「{{name}}」恢复为公开', { name: group.name }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.togglePrivacyFailed', '更新分组隐藏状态失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (group: BookGroup) => {
    const confirmMsg = group.bookCount > 0
      ? t('shelf.deleteGroupConfirmWithCount', '确定删除分组「{{name}}」吗？组内 {{count}} 本书籍将自动归入“未分组”，书籍不会被删除。', { name: group.name, count: group.bookCount })
      : t('shelf.deleteGroupConfirm', '确定删除分组「{{name}}」吗？', { name: group.name })
    if (!confirm(confirmMsg)) return
    setBusy(true)
    setError('')
    try {
      await api.deleteBookGroup(group.name)
      await onGroupsChanged()
      toast.info(t('shelf.groupDeleted', '已删除分组「{{name}}」', { name: group.name }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.deleteGroupFailed', '删除失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleMove = async (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= groups.length) return
    const reordered = [...groups]
    const temp = reordered[index]
    reordered[index] = reordered[targetIndex]
    reordered[targetIndex] = temp
    setBusy(true)
    try {
      await api.reorderBookGroups(reordered.map(g => g.name))
      await onGroupsChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.reorderGroupFailed', '调整排序失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={groupBackdropRef} className="modal-backdrop top-layer-modal-backdrop" onClick={onClose}>
      <div className="group-manage-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.manageGroups', '管理书架分组')}>
        <header className="group-manage-header">
          <div>
            <span className="section-kicker">{t('shelf.groupManageKicker', '书架分类')}</span>
            <h2>{t('shelf.groupManageTitle', '书架分组管理')}</h2>
          </div>
          <button className="subtle-button close-btn" onClick={onClose} aria-label={t('common.close', '关闭')}><Icon name="close" /></button>
        </header>

        <div className="group-manage-body" ref={groupScrollRef}>
          <form className="group-add-form" onSubmit={handleAddGroup}>
            <input
              type="text"
              value={newGroupName}
              onChange={e => setNewGroupName(e.target.value)}
              placeholder={t('shelf.groupNamePlaceholder', '输入新分组名称...')}
              maxLength={20}
              disabled={adding || busy}
            />
            <button type="submit" className="primary-button" disabled={!newGroupName.trim() || adding || busy}>
              {adding ? t('shelf.creatingGroup', '创建中...') : t('shelf.createGroup', '新建分组')}
            </button>
          </form>

          {error && <p className="form-error">{error}</p>}

          <div className="group-list">
            {groups.length === 0 ? (
              <p className="group-list-empty">{t('shelf.groupEmptyTip', '暂无自定义分组，创建后可自由归类书籍')}</p>
            ) : (
              groups.map((group, idx) => (
                <div key={group.id} className="group-item-row">
                  {editingId === group.id ? (
                    <div className="group-item-editing">
                      <input
                        type="text"
                        value={editingName}
                        onChange={e => setEditingName(e.target.value)}
                        autoFocus
                        maxLength={20}
                        onKeyDown={e => {
                          if (e.key === 'Enter') void handleRename(group)
                          if (e.key === 'Escape') setEditingId(null)
                        }}
                      />
                      <button type="button" className="subtle-button confirm-btn" onClick={() => void handleRename(group)} disabled={busy} title={t('common.save', '保存')}>
                        <Icon name="check" />
                      </button>
                      <button type="button" className="subtle-button" onClick={() => setEditingId(null)} title={t('common.cancel', '取消')}>
                        <Icon name="close" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="group-item-info">
                        <span className="group-item-name">
                          {group.isPrivate && <span className="group-private-badge" title={t('shelf.hiddenGroupBadge', '隐藏')}><Icon name="lock" /></span>}
                          {group.name}
                        </span>
                        <span className="group-item-count">{t('shelf.booksInGroup', '{{count}} 本', { count: group.bookCount })}</span>
                      </div>
                      <div className="group-item-actions">
                        <button
                          type="button"
                          className={`subtle-button ${group.isPrivate ? 'active' : ''}`}
                          disabled={busy}
                          onClick={() => void handleTogglePrivacy(group)}
                          title={group.isPrivate ? t('shelf.makePublic', '恢复公开显示') : t('shelf.makePrivate', '设为隐藏分组')}
                        >
                          <Icon name={group.isPrivate ? 'eyeOff' : 'eye'} />
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          disabled={idx === 0 || busy}
                          onClick={() => void handleMove(idx, 'up')}
                          title={t('shelf.moveUp', '上移')}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          disabled={idx === groups.length - 1 || busy}
                          onClick={() => void handleMove(idx, 'down')}
                          title={t('shelf.moveDown', '下移')}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          onClick={() => {
                            setEditingId(group.id)
                            setEditingName(group.name)
                          }}
                          title={t('shelf.rename', '重命名')}
                        >
                          <Icon name="edit" />
                        </button>
                        <button
                          type="button"
                          className="subtle-button danger-icon-btn"
                          onClick={() => void handleDelete(group)}
                          title={t('shelf.deleteGroup', '删除分组')}
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <footer className="group-manage-footer">
          <button type="button" className="primary-button" onClick={onClose}>{t('common.ok', '完成')}</button>
        </footer>
      </div>
    </div>
  )
}

function BatchMoveGroupModal({
  groups,
  selectedCount,
  onClose,
  onSelectGroup,
}: {
  groups: BookGroup[]
  selectedCount: number
  onClose: () => void
  onSelectGroup: (groupName: string | null) => Promise<void>
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)

  const handleSelect = async (groupName: string | null) => {
    setBusy(true)
    try {
      await onSelectGroup(groupName)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop top-layer-modal-backdrop" onClick={onClose}>
      <div className="batch-move-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.batchMoveToGroup', '移动书籍至分组')}>
        <header className="group-manage-header">
          <div>
            <span className="section-kicker">{t('shelf.batchKicker', '批量操作')}</span>
            <h2>{t('shelf.batchMoveToGroup', '移动到分组')}</h2>
            <small>{t('shelf.selectedBooksCount', '已选择 {{count}} 本书籍', { count: selectedCount })}</small>
          </div>
          <button className="subtle-button close-btn" onClick={onClose} aria-label={t('common.close', '关闭')}><Icon name="close" /></button>
        </header>

        <div className="batch-move-list">
          <button type="button" className="batch-move-option" disabled={busy} onClick={() => void handleSelect(null)}>
            <div className="option-name">{t('search.scopeUngrouped', '未分组')}</div>
            <small>{t('shelf.clearGroupBelonging', '清除当前分组归属')}</small>
          </button>
          {groups.map(g => (
            <button key={g.id} type="button" className="batch-move-option" disabled={busy} onClick={() => void handleSelect(g.name)}>
              <div className="option-name">{g.name}</div>
              <small>{t('shelf.booksInGroup', '{{count}} 本书', { count: g.bookCount })}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * 用户点「缓存」之后**无论如何都继续轮询**的宽限期（毫秒）。
 *
 * 存在的理由见 `ShelfPage` 里 `pollGraceRef` 的注释：服务端在「入队 → 第一章进度登账」
 * 之间会短暂报 ready/idle，而轮询门只认 `cacheState === 'caching'`。没有宽限期，
 * 一拍踩空就会永久熄火（表现为「退回书架后缓存不动了」）。
 */
const CACHE_POLL_GRACE_MS = 30_000

function ShelfPage({ onOpen, theme }: { onOpen: (item: BookshelfItem, jump?: BookmarkJumpTarget) => void; theme: ReaderTheme }) {
  const { t } = useTranslation()
  const [items, setItems] = useState<BookshelfItem[]>([])
  const [groups, setGroups] = useState<BookGroup[]>([])
  const [selectedGroup, setSelectedGroup] = useState<string>('all') // 'all' | '__ungrouped__' | custom group name
  const [statusFilter, setStatusFilter] = useState<'all' | 'reading' | 'completed'>('all')
  const [page, setPage] = useState(1)
  const [extraPages, setExtraPages] = useState(0)
  const [message, setMessage] = useState('')
  const [switchingItem, setSwitchingItem] = useState<BookshelfItem | null>(null)
  /**
   * 书籍管理（一级）与「清除缓存」范围选择（二级）的**层级状态机**（见 `src/shelfModalStack.ts`）。
   *
   * 修复 issue #66：原先这里是两个彼此独立的可空状态，打开二级时把一级置 `null`，
   * 于是二级的「取消」只关掉自己 ⇒ 两级一起消失、回到书架，与文案「返回书籍管理」矛盾。
   * 现在层级只有这一份状态，`closeClearCacheScope` 只退一级 ⇒ 一级的书永远还在。
   */
  const [shelfModal, dispatchShelfModal] = useReducer(shelfModalReducer, SHELF_MODAL_SHELF)
  /** 当前可见的一级 / 二级（两者**互斥**：同一时刻最多一个非 null ⇒ 不会双层遮罩）。 */
  const managingItem = shelfModal.layer === 'manage' ? shelfModal.item : null
  const clearingCacheItem = shelfModal.layer === 'clearCacheScope' ? shelfModal.item : null
  const [clearingCache, setClearingCache] = useState(false)
  const [clearingScope, setClearingScope] = useState<ClearCacheScope | null>(null)
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [managingGroups, setManagingGroups] = useState(false)
  const [batchMode, setBatchMode] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [batchMoving, setBatchMoving] = useState(false)
  const previousStateRef = useRef<Map<string, string>>(new Map())
  /** 全局搜索弹窗（书架页顶栏「搜索」按钮打开）。 */
  const [showGlobalSearch, setShowGlobalSearch] = useState(false)

  const load = useCallback(async () => {
    try {
      const [list, groupList] = await Promise.all([
        api.bookshelf(),
        api.bookGroups(),
      ])
      list.forEach(curr => {
        const key = `${curr.sourceId}\u0000${curr.bookUrl}`
        const prevState = previousStateRef.current.get(key)
        if (prevState === 'caching' && curr.cacheState === 'ready') {
          toast.success(t('shelf.allCachedDone', '《{{name}}》全本离线缓存完成（共 {{count}} 章）', { name: curr.name, count: curr.cachedChapters }))
        }
        previousStateRef.current.set(key, curr.cacheState)
      })
      setItems(list)
      setGroups(groupList)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('shelf.cannotLoad', '无法载入书架'))
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  // #detail 是一个独立页面：从书架卡片「…」跳过来时只带 sessionStorage 里的书标识，
  // 等书架数据回来后（重新）打开那本书的详情；书已不在书架里就退回书架页。
  const detailMode = location.hash.startsWith('#detail')
  useEffect(() => {
    if (!detailMode) return
    if (shelfModal.layer !== 'shelf') return
    if (items.length === 0) return
    let target: { sourceId: string; bookUrl: string } | null = null
    try {
      const raw = sessionStorage.getItem(DETAIL_TARGET_KEY)
      if (raw) target = JSON.parse(raw) as { sourceId: string; bookUrl: string }
    } catch {
      target = null
    }
    const item = target ? items.find(i => i.sourceId === target!.sourceId && i.bookUrl === target!.bookUrl) : undefined
    if (item) dispatchShelfModal({ type: 'openManage', item })
    else location.hash = '#shelf'
  }, [detailMode, items, shelfModal.layer])

  // 从 #detail 退回 #shelf（浏览器前进/后退/返回按钮）时，别把详情层留在书架上。
  useEffect(() => {
    if (detailMode) return
    if (shelfModal.layer === 'manage') dispatchShelfModal({ type: 'closeManage' })
  }, [detailMode, shelfModal.layer])

  const handleImportFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter(f => {
      const n = f.name.toLowerCase()
      return n.endsWith('.txt') || n.endsWith('.epub') || n.endsWith('.text')
    })
    if (list.length === 0) {
      toast.warning(t('shelf.pleaseSelectEbook', '请选择 .txt 或 .epub 格式的电子书文件'))
      return
    }
    setUploading(true)
    toast.info(t('shelf.parsingImportingBooks', '正在解析并导入 {{count}} 本本地书籍...', { count: list.length }))
    try {
      const resp = await api.importLocalBooks(list)
      if (resp.imported > 0) {
        toast.success(t('shelf.importSuccessBooks', '成功导入 {{count}} 本本地书籍！', { count: resp.imported }))
      }
      if (resp.failed > 0) {
        const errorMsg = resp.results.filter(r => !r.success).map(r => `${r.filename}: ${r.error}`).join('; ')
        toast.error(t('shelf.importPartialFailedBooks', '部分书籍导入失败 ({{count}} 本): {{error}}', { count: resp.failed, error: errorMsg }))
      }
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('shelf.importLocalBooksFailed', '导入本地书籍失败'))
    } finally {
      setUploading(false)
    }
  }

  /**
   * 书架列表的进度轮询门。
   *
   * ## 为什么不能只写 `if (!caching) return`
   * `caching` 完全来自**服务端快照**。而服务端从"入队"到"第一章进度登账"之间有一小段
   * （抓目录 / 解析第一章清单，实测 300ms~数秒）状态接口返回空 ⇒ 列表这一拍是
   * `ready`/`idle` ⇒ 上面那个写法会**在这一次就 return，而且永远不再重新评估**
   * （没有定时器 ⇒ 没有新的 load() ⇒ `caching` 不会变）⇒ 用户看到「退到书架后缓存就不动了」。
   *
   * 因此：用户刚点过缓存 ⇒ 给一个**宽限期**，期间即使某一拍不是 caching 也继续轮询；
   * 宽限期结束后由定时器自己收尾（服务端那边已改成入队即登账，正常情况下这一拍就是 caching）。
   */
  const caching = items.some(item => item.cacheState === 'caching')
  const cachingRef = useRef(caching)
  cachingRef.current = caching
  const pollGraceRef = useRef(0)
  useEffect(() => {
    if (!caching && Date.now() > pollGraceRef.current) return
    const timer = window.setInterval(() => {
      if (!cachingRef.current && Date.now() > pollGraceRef.current) {
        // 宽限期过了且这一拍确实没在缓存 ⇒ 收尾，别让列表无意义地每秒重拉
        window.clearInterval(timer)
        return
      }
      void load()
    }, 1200)
    return () => window.clearInterval(timer)
  }, [caching, load])

  /**
   * 让**书籍管理弹窗**跟着列表一起刷新。
   *
   * 弹窗里的 item 是打开那一刻的**快照**，而进度是由上面那个定时 `load()` 写进 `items` 的。
   * 不把新进度回灌进弹窗，弹窗里的「x/y 章」就永远停在打开时的数字 —— 这正是用户反馈的
   * 「弹窗里的缓存还是有问题 / 缓存不动」：服务端在跑、列表也在涨，唯独弹窗那一份数据是死的。
   *
   * 回灌逻辑搬进状态机的 `syncSnapshot`：只同步**进度相关字段**，不动书名/封面等可编辑字段
   * （编辑流程走 `updateItem`），且「没变化就返回同一个 state」⇒ 不会多渲染一次。
   */
  useEffect(() => {
    dispatchShelfModal({ type: 'syncSnapshot', items })
  }, [items])

  const addBack = async (item: BookshelfItem) => {
    try {
      const added = await api.addToBookshelf({
        sourceId: item.sourceId,
        bookUrl: item.bookUrl,
        name: item.name,
        author: item.author,
        tocUrl: item.tocUrl,
        coverUrl: item.coverUrl,
        alternateSources: item.alternateSources,
        groupName: item.groupName,
        bookKind: item.bookKind,
        intro: item.intro,
      })
      dispatchShelfModal({ type: 'updateItem', item: added })
      await load()
      toast.success(t('shelf.addedToShelfToast', { name: item.name, defaultValue: `《${item.name}》已加入书架` }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.toggleShelfFailed', { defaultValue: '操作书架失败' }))
    }
  }

  const remove = async (item: BookshelfItem, confirmed = false) => {
    if (!confirmed && !confirm(t('shelf.removeFromShelfConfirmDetailed', '移出“{{name}}”将清除书架、阅读进度和缓存封面，确定继续吗？', { name: item.name }))) return
    try {
      await api.removeFromBookshelf(item.sourceId, item.bookUrl)
      setItems(values => values.filter(value => value.sourceId !== item.sourceId || value.bookUrl !== item.bookUrl))
      toast.info(t('shelf.bookRemoved', '《{{name}}》已移出书架', { name: item.name }))
      void load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.removeFailed', '移出失败'))
    }
  }

  const cache = async (item: BookshelfItem) => {
    try {
      await api.cacheBookshelfBook(item.sourceId, item.bookUrl)
      // 宽限期：服务端「入队 → 第一章进度登账」之间有亚秒~数秒空窗（抓目录时更久），
      // 这段列表会报 ready/idle。不给宽限期的话轮询门会在这一拍永久熄火（见 pollGraceRef 注释）。
      pollGraceRef.current = Date.now() + CACHE_POLL_GRACE_MS
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? { ...value, cacheState: 'caching', cacheError: undefined } : value))
      previousStateRef.current.set(`${item.sourceId}\u0000${item.bookUrl}`, 'caching')
      toast.info(t('shelf.addedToCacheQueue', '已加入离线缓存队列，正在下载《{{name}}》...', { name: item.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.cannotStartCache', '无法开始缓存'))
    }
  }

  const cancelCache = async (item: BookshelfItem) => {
    try {
      await api.cancelBookCache(item.sourceId, item.bookUrl)
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? { ...value, cacheState: 'failed', cacheError: t('shelf.cacheErrorCancelled', '已取消缓存') } : value))
      previousStateRef.current.set(`${item.sourceId}\u0000${item.bookUrl}`, 'failed')
      toast.info(t('shelf.cacheCancelled', '已取消《{{name}}》的离线缓存', { name: item.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.cancelCacheFailed', '取消缓存失败'))
    }
  }

  /**
   * 按**用户选定的范围**清除这一本书已下载的缓存。
   *
   * 范围模型见 `shelfClearCache.ts`：`server` 只打三个服务端端点、`browser` 只清本机
   * IndexedDB、`both` 四步全做；**调用集合完全由 `stepsForScope(scope)` 决定**。
   *
   * 作用域**永远只带 `item.sourceId` + `item.bookUrl`**（用户口径：「只清这本书的」），
   * 四个步骤共用同一张表 ⇒ 不会出现"改了一条分支忘了另一条"而串范围。
   *
   * 每一步独立 `try/catch` 记账：只报「全成功」或「具体哪一部分没清掉」，
   * 且点名只点**实际执行过**的段（只清服务器时不会冒出「本机离线正文」）。
   */
  const clearCache = async (item: BookshelfItem, scope: ClearCacheScope) => {
    setClearingCache(true)
    setClearingScope(scope)
    const failedParts: string[] = []
    try {
      for (const step of stepsForScope(scope)) {
        try {
          if (step === 'images') {
            await api.clearImageCache(item.sourceId, item.bookUrl)
          } else if (step === 'audio') {
            await api.clearAudioCache(item.sourceId, item.bookUrl)
          } else if (step === 'content') {
            await api.clearBookCacheData(item.sourceId, item.bookUrl)
          } else {
            // 本机 IndexedDB 里的离线正文（「本机离线缓存管理」用的同一套存储）。按书删，不做全清。
            await clearOfflineBook(item.sourceId, item.bookUrl)
          }
        } catch {
          failedParts.push(
            step === 'images' ? t('shelf.clearCachePartImages', '图片缓存')
              : step === 'audio' ? t('shelf.clearCachePartAudio', '音频缓存')
                : step === 'content' ? t('shelf.clearCachePartContent', '正文缓存')
                  : t('shelf.clearCachePartLocal', '本机离线正文'),
          )
        }
      }
    } finally {
      setClearingCache(false)
      setClearingScope(null)
      // 清理执行完的落点：**退回一级「书籍管理」**（与取消 / ESC / 点遮罩同一个转移）。
      // 为什么不是回书架：清缓存是从这本书的管理弹窗里发起的，执行完立刻在**同一本书**上
      // 看到「0 章已缓存」比把人踢回书架更符合最小惊讶，也省掉"再点进去确认"的一步。
      dispatchShelfModal({ type: 'closeClearCacheScope' })
    }
    if (failedParts.length === 0) {
      toast.success(t('shelf.clearCacheSuccess', '《{{name}}》缓存已清除', { name: item.name }))
    } else {
      toast.warning(t('shelf.clearCachePartial', '《{{name}}》部分缓存未清除：{{parts}}，可稍后重试', { name: item.name, parts: failedParts.join('、') }))
    }
    // 离线章数已归零：回书架拉一次最新状态，缓存进度条才不会停在旧值上
    void load()
  }

  const handleSwitchShelfSource = async (chosen: { result: SearchResult; chapters: Chapter[]; targetChapterIndex: number }) => {
    if (!switchingItem) return
    const details = await api.details(chosen.result.sourceId, chosen.result.bookUrl)
    const fallbackCover = details.coverUrl?.trim() ||
      chosen.result.coverUrl?.trim() ||
      switchingItem.alternateSources?.find(s => s.coverUrl?.trim())?.coverUrl?.trim()

    const switched = await api.switchBookshelfSource({
      oldSourceId: switchingItem.sourceId,
      oldBookUrl: switchingItem.bookUrl,
      book: {
        sourceId: details.sourceId,
        bookUrl: chosen.result.bookUrl,
        name: cleanTitle(details.name?.trim() || switchingItem.name) || switchingItem.name,
        author: cleanAuthor(details.author?.trim() || switchingItem.author) || switchingItem.author,
        tocUrl: details.tocUrl,
        coverUrl: fallbackCover || undefined,
        groupName: switchingItem.groupName,
        sourceKind: chosen.result.kind,
      },
      alternateSources: switchingItem.alternateSources,
    })
    setSwitchingItem(null)
    // 详情页（#detail）里换源：留在详情页，换到新书的身份并同步 sessionStorage 目标，
    // 刷新/再打开仍指向换源后的书。
    try {
      sessionStorage.setItem(DETAIL_TARGET_KEY, JSON.stringify({ sourceId: switched.sourceId, bookUrl: switched.bookUrl }))
    } catch {
      // sessionStorage 不可用不影响换源结果
    }
    dispatchShelfModal({ type: 'updateItem', item: switched })
    await load()
  }

  const setCompleted = async (item: BookshelfItem, completed: boolean) => {
    try {
      const updated = await api.setBookshelfCompleted(item.sourceId, item.bookUrl, completed)
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? updated : value))
      toast.success(completed ? t('shelf.updateReadingStatusSuccess', '已将《{{name}}》标记为已读完', { name: item.name }) : t('shelf.updateReadingStatusResume', '已将《{{name}}》恢复为正在阅读', { name: item.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.updateReadingStatusFailed', '更新阅读状态失败'))
    }
  }

  const cacheBadge = (item: BookshelfItem) => {
    if (isLocalBook(item)) {
      const count = item.cachedChapters || item.totalChapters || 0
      return count > 0 ? t('shelf.chaptersCached', '{{count}}章已缓存', { count }) : null
    }
    if (item.cacheState === 'caching') {
      return t('shelf.cachingWithCount', '缓存中 · {{count}} 章', { count: item.cachedChapters || 0 })
    }
    // 书架只显示「缓存中」与已缓存章节数，不再展示「缓存中断」等失败状态。
    if (item.cachedChapters > 0) {
      return t('shelf.chaptersCached', '{{count}}章已缓存', { count: item.cachedChapters })
    }
    return null
  }

  const hiddenGroupNames = useMemo(() => new Set(groups.filter(g => g.isPrivate).map(g => g.name.toLowerCase())), [groups])

  // 若当前选中的分组被设为隐藏，自动安全退回「全部」
  useEffect(() => {
    if (selectedGroup !== 'all' && selectedGroup !== '__ungrouped__') {
      const isCurrentGroupHidden = groups.some(g => g.name === selectedGroup && g.isPrivate)
      if (isCurrentGroupHidden) {
        setSelectedGroup('all')
      }
    }
  }, [selectedGroup, groups])

  const groupFilteredItems = useMemo(() => {
    if (selectedGroup === 'all') {
      return items.filter(i => {
        const names = splitBookGroups(i.groupName)
        return names.length === 0 || names.some(name => !hiddenGroupNames.has(name.toLowerCase()))
      })
    }
    if (selectedGroup === '__ungrouped__') return items.filter(i => splitBookGroups(i.groupName).length === 0)
    return items.filter(i => bookInGroup(i, selectedGroup))
  }, [items, selectedGroup, hiddenGroupNames])

  const visibleItems = useMemo(() => {
    if (statusFilter === 'all') return groupFilteredItems
    if (statusFilter === 'completed') return groupFilteredItems.filter(i => i.completed)
    return groupFilteredItems.filter(i => !i.completed)
  }, [groupFilteredItems, statusFilter])

  /**
   * 分页状态机的**算术**全部在 `src/shelfPaging.ts`（纯函数，Node 侧可真跑断言）。
   * 这里只负责把 useState 喂进去、把结果拿出来渲染 —— 状态机本身不在 JSX 文件里，
   * 否则「展开 N 页后下一页落在哪」只能靠 grep 源码，等于没测。
   */
  const paging = useMemo(
    () => shelfPageView(visibleItems.length, page, extraPages),
    [visibleItems.length, page, extraPages],
  )
  const { currentPage, windowEndPage, totalPages, hasPrevPage, hasNextPage, remainingCount } = paging

  const pagedItems = useMemo(() => pageSlice(visibleItems, paging), [visibleItems, paging])

  /**
   * 数据缩水（切筛选 / 批量移出）后把页码**写回**合法值。
   *
   * 只夹取渲染而不写回 `page` 是有毒的：371 本筛到 62 本时 `page` 仍是 7，
   * 用户清掉筛选后又突然跳回第 7 页 —— 表现为「页码自己乱跳」。
   */
  useEffect(() => {
    const reset = pageResetNeeded(visibleItems.length, page)
    if (reset !== null) {
      setPage(reset)
      setExtraPages(0)
    }
  }, [visibleItems.length, page])

  const handleSelectGroup = (group: string) => {
    setSelectedGroup(group)
    setPage(1)
    setExtraPages(0)
  }

  const handleSelectStatusFilter = (status: 'all' | 'reading' | 'completed') => {
    setStatusFilter(status)
    setPage(1)
    setExtraPages(0)
  }

  const goToPage = (nextPage: number) => {
    const target = Math.max(1, Math.min(totalPages, nextPage))
    if (target === currentPage) return
    setPage(target)
    setExtraPages(0)
    // 尊重系统「减弱动态效果」：smooth 滚动对前庭敏感用户是明确的伤害源。
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      const reduce = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
    }
  }

  const goToNextPage = () => goToPage(nextPageTarget(paging))
  const goToPrevPage = () => goToPage(prevPageTarget(paging))

  const handleLoadMore = () => {
    setExtraPages(prev => prev + 1)
  }

  const groupCounts = useMemo(() => {
    let ungrouped = 0
    let visibleTotal = 0
    items.forEach(i => {
      const names = splitBookGroups(i.groupName)
      if (names.length === 0) ungrouped++
      if (names.length === 0 || names.some(name => !hiddenGroupNames.has(name.toLowerCase()))) {
        visibleTotal++
      }
    })
    return { ungrouped, all: visibleTotal }
  }, [items, hiddenGroupNames])

  const statusCounts = useMemo(() => ({
    all: groupFilteredItems.length,
    reading: groupFilteredItems.filter(i => !i.completed).length,
    completed: groupFilteredItems.filter(i => i.completed).length,
  }), [groupFilteredItems])

  const toggleSelectKey = (key: string) => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectAllVisible = () => {
    const keys = visibleItems.map(i => `${i.sourceId}\u0000${i.bookUrl}`)
    setSelectedKeys(new Set(keys))
  }

  /**
   * 「全选当前」按钮的状态判定必须按**当前筛选是否已全选**来算，而不是
   * `selectedKeys.size === visibleItems.length`。
   *
   * 后者是错的：选中 371 本后切到只剩 48 本的筛选，两个数不相等 ⇒ 按钮显示「全选当前」；
   * 可这 48 本其实**已经全选了**，点下去毫无反应 ⇒ 用户以为按钮坏了。
   * 反过来 `size` 恰好等于 `length` 但集合内容完全不同时（换了筛选），会误显示「取消全选」。
   * 只有逐个比对 key 才是真实语义。
   */
  const allVisibleSelected = visibleItems.length > 0
    && visibleItems.every(i => selectedKeys.has(`${i.sourceId}\u0000${i.bookUrl}`))

  /**
   * 选中集合里**不在当前筛选内**的本数。
   *
   * 切换筛选不会清空选择（用户可能刻意跨分组挑书），但这一栏必须如实提示：
   * 否则「筛出 48 本 → 点移出书架」会连带删掉 371 本，而屏幕上只看得见 48 本。
   * 这是**静默的批量误删**，比任何视觉瑕疵都严重，必须显式披露。
   */
  const selectedOutsideFilter = useMemo(() => {
    if (selectedKeys.size === 0) return 0
    const visible = new Set(visibleItems.map(i => `${i.sourceId}\u0000${i.bookUrl}`))
    let n = 0
    selectedKeys.forEach(k => { if (!visible.has(k)) n++ })
    return n
  }, [selectedKeys, visibleItems])

  const deselectAll = () => {
    setSelectedKeys(new Set())
  }

  const getSelectedBookKeys = () => {
    return Array.from(selectedKeys).map(k => {
      const parts = k.split('\u0000')
      return { sourceId: parts[0], bookUrl: parts[1] }
    })
  }

  const handleBatchMoveGroup = async (targetGroup: string | null) => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    try {
      await api.batchBookshelf({
        action: 'move_group',
        items: keys,
        targetGroup: targetGroup || undefined,
      })
      toast.success(targetGroup ? t('shelf.batchMovedToGroup', '已将 {{count}} 本书籍移动至「{{group}}」', { count: keys.length, group: targetGroup }) : t('shelf.batchMovedToUngrouped', '已将 {{count}} 本书籍移至「未分组」', { count: keys.length }))
      setSelectedKeys(new Set())
      setBatchMode(false)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.batchMoveFailed', '批量移动失败'))
    }
  }

  const handleBatchMarkCompleted = async (completed: boolean) => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    try {
      await api.batchBookshelf({
        action: 'mark_completed',
        items: keys,
        completed,
      })
      toast.success(completed ? t('shelf.batchMarkCompletedSuccess', '已将 {{count}} 本书籍标记为已读完', { count: keys.length }) : t('shelf.batchMarkReadingSuccess', '已将 {{count}} 本书籍恢复为正在阅读', { count: keys.length }))
      setSelectedKeys(new Set())
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.batchUpdateStatusFailed', '批量更新阅读状态失败'))
    }
  }

  const handleBatchDelete = async () => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    if (!confirm(t('shelf.batchDeleteConfirm', '确定将选中的 {{count}} 本书籍移出书架吗？将清除阅读进度与离线缓存。', { count: keys.length }))) return
    try {
      await api.batchBookshelf({
        action: 'delete',
        items: keys,
      })
      toast.info(t('shelf.batchRemovedSuccess', '已移出 {{count}} 本书籍', { count: keys.length }))
      setSelectedKeys(new Set())
      setBatchMode(false)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.batchDeleteFailed', '批量移出失败'))
    }
  }

  const handleBatchReclean = async () => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    try {
      const res = await api.batchRecleanBookCache(keys)
      toast.success(t('shelf.batchRecleanSuccess', '批量重洗完成，共处理 {{count}} 章', { count: res.totalRecleaned }))
      setSelectedKeys(new Set())
      setBatchMode(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.batchRecleanFailed', '批量重洗失败'))
    }
  }

  /**
   * 全局搜索里点一条结果 → 打开那本书（目录/正文命中还要跳到该章）。
   *
   * 搜索结果来自**服务端本地库**，而打开书需要完整的 `BookshelfItem`（tocUrl / 封面 / 类型），
   * 所以必须回到 `items` 里找同一行；找不到说明这本书已经不在书架上了 ⇒ 明确提示，
   * 绝不"猜一个 item"去开书（那会用错 tocUrl，直接进到别的书/空目录）。
   *
   * 跳章复用 `openShelfItem(item, bookmark)` 那条通道：它内部用 `matchBestChapter`
   * 按「章名优先、下标兜底」定位，与阅读器自己的跳章规则**同一套**。
   */
  const openSearchHit = (hit: LocalSearchHit) => {
    const item = items.find(entry => entry.sourceId === hit.sourceId && entry.bookUrl === hit.bookUrl)
    if (!item) {
      toast.error(t('search.bookNotInShelf', '这本书不在书架里，无法打开'))
      return
    }
    if (hit.kind === 'shelf') {
      onOpen(item)
      return
    }
    onOpen(item, {
      chapterIndex: typeof hit.chapterIndex === 'number' ? hit.chapterIndex : 0,
      chapterPos: 0,
      chapterName: hit.chapterTitle ?? undefined,
    })
  }

  return (
    <main
      className={`shelf-page ${detailMode ? 'detail-mode' : ''} ${dragOver ? 'drag-active' : ''}`}
      onDragOver={e => { e.preventDefault(); setDragOver(true) }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDragOver(false)
        }
      }}
      onDrop={e => {
        e.preventDefault()
        setDragOver(false)
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void handleImportFiles(e.dataTransfer.files)
        }
      }}
    >
      <header className="page-title shelf-page-header">
        <div>
          <span className="section-kicker">{t('shelf.headerTitle', '我的书架')}</span>
          <h1>{t('header.shelf', '书架')}</h1>
          <p>{t('shelf.emptyDesc', '继续上次未读完的故事，或导入本地 TXT / EPUB 电子书。')}</p>
        </div>
        <div className="shelf-header-actions">
          {/* 书架搜索入口：弹窗里三件事（书架 / 目录 / 正文），都是查本地库 */}
          <button
            type="button"
            className="shelf-search-btn"
            onClick={() => setShowGlobalSearch(true)}
            title={t('search.title', '搜索')}
          >
            <Icon name="search" />
            <span>{t('search.title', '搜索')}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".txt,.epub,.text,application/epub+zip,text/plain"
            style={{ display: 'none' }}
            onChange={e => {
              if (e.target.files && e.target.files.length > 0) {
                void handleImportFiles(e.target.files)
                e.target.value = ''
              }
            }}
          />
          <button
            type="button"
            className="shelf-import-btn"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            title={t('shelf.importBook', '导入本地图书')}
          >
            <Icon name="upload" />
            <span>{uploading ? t('common.loading', '导入中...') : t('shelf.importBook', '导入本地')}</span>
          </button>
          <small>{t('shelf.bookCount', { count: visibleItems.length, defaultValue: `${visibleItems.length} 本书` })}</small>
          <button
            type="button"
            className={`shelf-batch-toggle-btn ${batchMode ? 'active' : ''}`}
            onClick={() => {
              if (batchMode) {
                setBatchMode(false)
                setSelectedKeys(new Set())
              } else {
                setBatchMode(true)
              }
            }}
          >
            <Icon name={batchMode ? 'check' : 'list'} />
            {batchMode ? t('common.ok', '完成') : t('shelf.batchManage', '批量管理')}
          </button>
        </div>
      </header>

      {/* Primary Group Tabs */}
      <nav className="shelf-tabs shelf-group-tabs" aria-label={t('shelf.manageGroups', '书架分组')}>
        <button
          type="button"
          className={selectedGroup === 'all' ? 'active' : ''}
          onClick={() => handleSelectGroup('all')}
        >
          {t('common.all', '全部')}<small>{groupCounts.all}</small>
        </button>
        <button
          type="button"
          className={selectedGroup === '__ungrouped__' ? 'active' : ''}
          onClick={() => handleSelectGroup('__ungrouped__')}
        >
          {t('search.scopeUngrouped', '未分组')}<small>{groupCounts.ungrouped}</small>
        </button>
        {groups.filter(g => !g.isPrivate).map(g => (
          <button
            key={g.id}
            type="button"
            className={selectedGroup === g.name ? 'active' : ''}
            onClick={() => handleSelectGroup(g.name)}
          >
            {g.name}<small>{g.bookCount}</small>
          </button>
        ))}
        <button
          type="button"
          className="shelf-manage-group-btn"
          onClick={() => setManagingGroups(true)}
          title={t('shelf.manageGroups', '管理与创建分组')}
        >
          <Icon name="settings" />
          <span>{t('shelf.manageGroups', '管理分组')}</span>
        </button>
      </nav>

      {/* Secondary Status Filter Pills */}
      <div className="shelf-subfilter-bar">
        <div className="shelf-status-pills">
          {([['all', t('common.all', '全部')], ['reading', t('shelf.recentRead', '正在阅读')], ['completed', t('shelf.statusCompleted', '已读完')]] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`shelf-pill-btn ${statusFilter === key ? 'active' : ''}`}
              onClick={() => handleSelectStatusFilter(key)}
            >
              {label} ({statusCounts[key]})
            </button>
          ))}
        </div>
      </div>

      {message && <p className="form-error">{message}</p>}

      {items.length === 0 && !message ? (
        <section className="shelf-empty">
          <Icon name="book" />
          <h2>{t('shelf.emptyTitle', '书架还是空的')}</h2>
          <p>{t('shelf.emptyDesc', '在书库检索添加在线小说，或直接导入本地 TXT / EPUB 文件。')}</p>
          <button
            type="button"
            className="shelf-import-btn"
            style={{ marginTop: '12px' }}
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="upload" />
            <span>{uploading ? t('common.loading', '正在解析导入...') : t('shelf.importBook', '导入本地 TXT / EPUB')}</span>
          </button>
        </section>
      ) : visibleItems.length === 0 ? (
        <section className="shelf-empty">
          <Icon name="book" />
          <h2>{t('shelf.emptyFilterTitle', '当前分组与筛选下没有书籍')}</h2>
        </section>
      ) : (
        <>
          <section className="shelf-grid">
            {pagedItems.map(item => {
            const badge = cacheBadge(item)
            const isCaching = item.cacheState === 'caching'
            // 缓存数量徽标统一用「已缓存」的绿色；只有正在缓存时才用橙色，失败/取消不再标红或变黑。
            const badgeClass = isCaching ? 'caching' : 'ready'
            const percent = Math.min(100, Math.round((item.cachedChapters / Math.max(1, item.totalChapters || 1)) * 100))
            const itemKey = `${item.sourceId}\u0000${item.bookUrl}`
            const isSelected = selectedKeys.has(itemKey)
            const chapterLabel = item.completed
              ? t('shelf.completed', '已读完')
              : item.chapterIndex === undefined
                ? t('shelf.justAdded', '刚加入书架')
                : item.chapterTitle || t('shelf.chapterAt', '第 {{count}} 章', { count: item.chapterIndex + 1 })

            return (
              <article
                key={itemKey}
                className={`shelf-card ${batchMode ? 'batch-selectable' : ''} ${isSelected ? 'selected' : ''}`}
                onClick={batchMode ? () => toggleSelectKey(itemKey) : undefined}
              >
                {/* Upper Half: Large Cover directly opens reader */}
                <div
                  className="shelf-card-cover"
                  onClick={batchMode ? (e) => { e.stopPropagation(); toggleSelectKey(itemKey) } : () => onOpen(item)}
                  role="button"
                  tabIndex={0}
                  aria-label={batchMode ? t('shelf.selectBook', '选择 {{name}}', { name: item.name }) : t('shelf.continueReadingBook', '继续阅读 {{name}}', { name: item.name })}
                >
                  {batchMode && (
                    <div className={`shelf-card-checkbox ${isSelected ? 'checked' : ''}`}>
                      {isSelected && <Icon name="check" />}
                    </div>
                  )}
                  <BookCover
                    coverKey={item.coverKey}
                    coverUrl={item.coverUrl}
                    name={item.name}
                    fallbackClassName="cover-fallback"
                  />
                  {/* 四类角标（本地 / 漫画 / 听书 / 小说）互斥，唯一产出点是 ShelfKindTag。
                      `local` 按身份判（`loc_book` / `local://`），与服务端 `book_kind='local'` 双保险。 */}
                  <ShelfKindTag bookKind={item.bookKind} local={isLocalBook(item)} />
                  {badge && <span className={`shelf-card-badge ${badgeClass}`}>{badge}</span>}
                  {isCaching && (
                    <div className="shelf-card-progress-track">
                      <div className="shelf-card-progress-fill" style={{ width: `${percent}%` }} />
                    </div>
                  )}
                </div>

                {/* Middle: Title, Author, Reading Progress, Group Tag */}
                <div className="shelf-card-info">
                  <h3
                    className="shelf-card-name"
                    onClick={batchMode ? (e) => { e.stopPropagation(); toggleSelectKey(itemKey) } : () => onOpen(item)}
                    title={item.name}
                  >
                    {item.name}
                  </h3>
                  <p className="shelf-card-author">{item.author || t('common.unknownAuthor', '未知作者')}</p>
                  <div className="shelf-card-meta">
                    <span className={`shelf-meta-chapter ${item.completed ? 'completed' : ''}`} title={chapterLabel}>
                      {chapterLabel}
                    </span>
                    {splitBookGroups(item.groupName).length > 0 && (
                      <span className="shelf-card-group-tag" title={splitBookGroups(item.groupName).join('、')}>
                        {splitBookGroups(item.groupName).join('·')}
                      </span>
                    )}
                  </div>
                </div>

                {/* Bottom Action Section: Clear Read Button & Manage Button */}
                {!batchMode && (
                  <div className="shelf-card-footer">
                    <button type="button" className="shelf-btn-read" onClick={() => onOpen(item)}>
                      {item.completed ? t('shelf.reRead', '重新阅读') : t('shelf.continueReading', '继续阅读')}
                    </button>
                    <button
                      type="button"
                      className="shelf-btn-manage"
                      onClick={() => {
                        try {
                          sessionStorage.setItem(DETAIL_TARGET_KEY, JSON.stringify({ sourceId: item.sourceId, bookUrl: item.bookUrl }))
                        } catch {
                          // sessionStorage 不可用时仍跳详情页（只是刷新后无法恢复目标）
                        }
                        location.hash = '#detail'
                      }}
                      aria-label={t('shelf.manageBook', '管理 {{name}}', { name: item.name })}
                      title={t('shelf.bookManage', '书籍管理')}
                    >
                      <Icon name="more" />
                    </button>
                  </div>
                )}
              </article>
            )
          })}
          </section>

          {remainingCount > 0 && (
            <div className="shelf-load-more-wrap">
              <button
                type="button"
                className="shelf-load-more-btn"
                onClick={handleLoadMore}
              >
                {t('shelf.loadMoreRemaining', { count: remainingCount, defaultValue: `加载更多（剩余 ${remainingCount} 本）` })}
              </button>
            </div>
          )}

          {totalPages > 1 && (
            <nav className="shelf-pagination" aria-label={t('shelf.paginationNav', '书架分页')}>
              <button
                type="button"
                className="shelf-page-btn"
                disabled={!hasPrevPage}
                onClick={goToPrevPage}
              >
                <Icon name="arrowLeft" />
                <span>{t('shelf.prevPage', '上一页')}</span>
              </button>
              <span className="shelf-page-indicator" role="status" aria-live="polite">
                {windowEndPage > currentPage
                  ? t('shelf.pageRangeIndicator', { page: currentPage, end: windowEndPage, total: totalPages, defaultValue: `第 ${currentPage}–${windowEndPage} / ${totalPages} 页` })
                  : t('shelf.pageIndicator', { page: currentPage, total: totalPages, defaultValue: `第 ${currentPage} / ${totalPages} 页` })}
                <small> · {t('shelf.totalBooksCount', { count: visibleItems.length, defaultValue: `共 ${visibleItems.length} 本` })}</small>
              </span>
              <button
                type="button"
                className="shelf-page-btn"
                disabled={!hasNextPage}
                onClick={goToNextPage}
              >
                <span>{t('shelf.nextPage', '下一页')}</span>
                <Icon name="arrowRight" />
              </button>
            </nav>
          )}

          {totalPages > 1 && (
            <>
              <button
                type="button"
                className="shelf-page-floating-nav prev"
                disabled={!hasPrevPage}
                onClick={goToPrevPage}
                aria-label={t('shelf.prevPage', '上一页')}
                title={t('shelf.prevPage', '上一页')}
              >
                <Icon name="arrowLeft" />
              </button>
              <button
                type="button"
                className="shelf-page-floating-nav next"
                disabled={!hasNextPage}
                onClick={goToNextPage}
                aria-label={t('shelf.nextPage', '下一页')}
                title={t('shelf.nextPage', '下一页')}
              >
                <Icon name="arrowRight" />
              </button>
            </>
          )}
        </>
      )}

      {/* Floating Batch Action Toolbar */}
      {batchMode && (
        <aside className="shelf-batch-bar" role="toolbar" aria-label={t('shelf.batchToolbar', '批量操作栏')}>
          <div className="shelf-batch-info">
            <strong>{t('common.selectedBooks', '已选 {{count}} 本', { count: selectedKeys.size })}</strong>
            <button
              type="button"
              className={`subtle-button batch-select-all${allVisibleSelected ? ' is-all' : ''}`}
              onClick={allVisibleSelected ? deselectAll : selectAllVisible}
              title={allVisibleSelected
                ? t('shelf.deselectAllTitle', '取消当前筛选下的全部选中')
                : t('shelf.selectAllVisibleHint', '将选中当前筛选下的全部 {{count}} 本（不只是已渲染的 {{rendered}} 本）', { count: visibleItems.length, rendered: pagedItems.length })}
            >
              {allVisibleSelected
                ? t('shelf.deselectAll', '取消全选')
                : t('shelf.selectAllCount', '全选当前 {{count}} 本', { count: visibleItems.length })}
            </button>
            {selectedOutsideFilter > 0 && (
              <small className="shelf-batch-outsider">
                {t('shelf.selectedOutsideFilter', '其中 {{count}} 本不在当前筛选内', { count: selectedOutsideFilter })}
              </small>
            )}
          </div>
          <div className="shelf-batch-buttons">
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => setBatchMoving(true)}
            >
              <Icon name="bookmark" />
              <span>{t('shelf.batchMoveGroup', '移动分组')}</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchMarkCompleted(true)}
            >
              <Icon name="check" />
              <span>{t('shelf.markRead', '标为已读')}</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchMarkCompleted(false)}
            >
              <Icon name="refresh" />
              <span>{t('shelf.markReading', '标为在读')}</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchReclean()}
            >
              <Icon name="sliders" />
              <span>{t('shelf.batchClean', '重洗规则')}</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn danger"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchDelete()}
            >
              <Icon name="close" />
              <span>{t('shelf.removeFromShelf', '移出书架')}</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn complete-btn"
              onClick={() => {
                setBatchMode(false)
                setSelectedKeys(new Set())
              }}
            >
              {t('common.ok', '完成')}
            </button>
          </div>
        </aside>
      )}

      {/* Book Management Modal（一级）：只在 `manage` 层挂载。打开二级时它**不渲染**，
          但它在状态机里的 item 仍被保留 ⇒ 取消 / ESC / 点遮罩 / 清理执行完都能回到它 */}
      {managingItem && (
        <BookManageModal
          item={managingItem}
          groups={groups}
          onClose={() => {
            location.hash = '#shelf'
            dispatchShelfModal({ type: 'closeManage' })
          }}
          theme={theme}
          clearingCache={clearingCache}
          clearingScope={clearingScope}
          onPickClearCache={scope => clearCache(managingItem, scope)}
          onRead={() => {
            onOpen(managingItem)
          }}
          onOpenChapter={chapter => {
            onOpen(managingItem, { chapterIndex: chapter.index, chapterPos: 0, chapterName: chapter.title })
          }}
          onSwitchSource={() => {
            setSwitchingItem(managingItem)
          }}
          onCache={() => {
            void cache(managingItem)
            dispatchShelfModal({ type: 'updateItem', item: { ...managingItem, cacheState: 'caching' } })
          }}
          onCancelCache={() => {
            void cancelCache(managingItem)
            dispatchShelfModal({ type: 'updateItem', item: { ...managingItem, cacheState: 'failed', cacheError: t('shelf.cacheErrorCancelled', '已取消缓存') } })
          }}
          onToggleCompleted={() => setCompleted(managingItem, !managingItem.completed)}
          onUpdateInfo={updated => {
            setItems(values => values.map(v => v.sourceId === updated.sourceId && v.bookUrl === updated.bookUrl ? updated : v))
            dispatchShelfModal({ type: 'updateItem', item: updated })
            void load()
          }}
          // issue #66：这里**只叠加二级**，绝不关闭一级 —— 一级是哪本书由状态机保留，
          // 二级「取消」才能回到「书籍管理」（文案承诺的行为）。
          onClearCache={() => dispatchShelfModal({ type: 'openClearCacheScope' })}
          onRemove={() => remove(managingItem, true)}
          inShelf={items.some(item => item.sourceId === managingItem.sourceId && item.bookUrl === managingItem.bookUrl)}
          onAddToShelf={() => addBack(managingItem)}
        />
      )}

      {/* 「清除缓存」范围选择弹窗（二级）：与一级**互斥**挂载（同一时刻只渲染一层，不是嵌在
          一级的 modal-backdrop 里），且自带 portal。取消 / ESC / 点遮罩 / 执行完都只退一级 */}
      {clearingCacheItem && (
        <ClearCacheScopeModal
          item={clearingCacheItem}
          theme={theme}
          busy={clearingCache}
          busyScope={clearingScope}
          onClose={() => dispatchShelfModal({ type: 'closeClearCacheScope' })}
          onPick={scope => void clearCache(clearingCacheItem, scope)}
        />
      )}

      {/* Standalone Source Switch Modal for Shelf Book */}
      {switchingItem && (
        <SourceSwitchModal
          bookName={switchingItem.name}
          author={switchingItem.author}
          currentSourceId={switchingItem.sourceId}
          currentBookUrl={switchingItem.bookUrl}
          currentChapterIndex={switchingItem.chapterIndex}
          knownAlternateSources={switchingItem.alternateSources}
          onSwitch={handleSwitchShelfSource}
          onClose={() => setSwitchingItem(null)}
        />
      )}

      {/* Group Management Modal */}
      {managingGroups && (
        <GroupManageModal
          groups={groups}
          onClose={() => setManagingGroups(false)}
          onGroupsChanged={load}
        />
      )}

      {/* Batch Move Group Modal */}
      {batchMoving && (
        <BatchMoveGroupModal
          groups={groups}
          selectedCount={selectedKeys.size}
          onClose={() => setBatchMoving(false)}
          onSelectGroup={handleBatchMoveGroup}
        />
      )}

      {/* 全局搜索（书架 / 目录 / 正文）。自带 portal，与上面几个弹窗**互斥**：
          打开它时不渲染书籍管理那一层，杜绝嵌套 backdrop 的幽灵穿透 */}
      {showGlobalSearch && (
        <GlobalSearchModal
          theme={theme}
          onPick={openSearchHit}
          onClose={() => setShowGlobalSearch(false)}
        />
      )}
    </main>
  )
}

function App() {
  const { t } = useTranslation()
  const [ready, setReady] = useState(false)
  const [authenticated, setAuthenticated] = useState(false)
  const [settings, setSettings] = useState<ReaderSettings>(loadReaderSettings)
  /**
   * 开书快照只解析一次：`reader` 与初始 `page` 都要用它决定「能不能恢复到 #reader」。
   *
   * 不能恢复（0 章 / 缺 chapters / 坏 JSON）时必须当成没有快照处理，并且不能把
   * `page` 留在 `'reader'` —— 那样 App 会掉进 render 的 else 分支渲染书库，
   * 地址栏却还挂着 #reader，读者会以为书被吞了（审查 P2-1）。
   */
  const [restoredReader] = useState(() => readReaderSnapshot(sessionStorage.getItem(READER_STORAGE_KEY)))
  const [page, setPage] = useState<Page>(() => {
    const fromHash = pageFromHash()
    return fromHash === 'reader' && !restoredReader ? 'shelf' : fromHash
  })
  const [readerReturnPage, setReaderReturnPage] = useState<Page>('shelf')
  const [sources, setSources] = useState<SourceSummary[]>([])
  const [selected, setSelected] = useState<SourceSummary | null>(null)
  const [reader, setReader] = useState(restoredReader)
  const [showReplaceRules, setShowReplaceRules] = useState(false)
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

  /**
   * 「关闭网页时自动备份」的触发点。
   *
   * 用 `pagehide` 而不是 `beforeunload`：前者在关标签页、页面跳转以及进 bfcache 时都会触发，
   * 覆盖面更广，移动端也不会被忽略。请求走 `keepalive`，否则页面卸载会把它掐断。
   *
   * 这里**无条件上报**，「要不要真的导出」由服务端按开关判定 —— 前端不必先拉一次设置，
   * 也拿不到绕过开关直接写盘的机会。
   */
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onPageHide = () => {
      void api.autoExportBackup('page').catch(() => undefined)
    }
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [])

  useEffect(() => {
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
          // Ignore
        }
      }
    }).finally(() => setReady(true))
  }, [])

  useEffect(() => {
    const sync = () => setPage(pageFromHash())
    addEventListener('hashchange', sync)
    return () => removeEventListener('hashchange', sync)
  }, [])

  /**
   * 快照被拒后收尾（审查 P2-1）。
   *
   * `readReaderSnapshot` 返回 null 说明快照不可恢复（0 章 / 缺 chapters / 坏 JSON），
   * 这里做两件事，缺一不可：
   *   1. 清掉 sessionStorage 里的坏快照 —— 否则每次刷新都重新解析一遍，永远好不了；
   *   2. 把 `#reader` 归一化到 `#shelf` —— 否则地址栏停在 #reader，页面却因为
   *      `page === 'reader' && !reader` 不成立而静默掉进书库分支（审查指出的 P2-1）。
   */
  useEffect(() => {
    if (reader) return
    if (sessionStorage.getItem(READER_STORAGE_KEY) !== null) sessionStorage.removeItem(READER_STORAGE_KEY)
    if (pageFromHash() === 'reader') {
      history.replaceState(null, '', '#shelf')
      setPage('shelf')
    }
  }, [page, reader])

  const navigate = (next: Page) => {
    if (next === 'reader' && !reader) return
    location.hash = `#${next}`
    setPage(next)
  }

  const openReader = (book: OpenBook, index: number, origin: Page = 'library', bookmark?: BookmarkJumpTarget) => {
    /**
     * 0 章统一在入口挡掉（审查 P2-2）：书架、书库、发现、书签最后都走这里。
     *
     * 书源规则/目录缓存坏掉时 `/api/books/chapters` 会返回 `200 []`。以前书架那条路
     * 单独判过 0 章，但别的入口没有 —— 照样进阅读器、照样写 `legado-open-book-v1`
     * 快照，`chapter` 恒为 undefined，加载 effect 第一步读 `chapter.url` 抛 TypeError，
     * 整屏被 ErrorBoundary 兜成「页面渲染遇到异常」（2026-12-08 事故）。
     * 统一挡在这里：提示原因、不 setReader、不写快照。
     */
    if (!Array.isArray(book.chapters) || book.chapters.length === 0) {
      toast.error(t('reader.emptyChaptersHint', '没有拿到这本书的章节列表，通常是书源规则或目录缓存出了问题。返回书架重试一次，仍不行就换一个书源。'))
      // 如果当前地址正停在 #reader（比如从坏快照/深链接过来），归一到来源页，别留下无内容路由。
      if (pageFromHash() === 'reader') {
        const fallback: Page = origin === 'reader' ? 'shelf' : origin
        history.replaceState(null, '', `#${fallback}`)
        setPage(fallback)
      }
      return
    }
    // 这里**刻意不再调 api.addToBookshelf**。
    //
    // 原实现每次开书都往书架写一行（借「加入书架」接口做 upsert），而它携带的封面地址
    // 对「只靠外链、没有本地副本」的书是 undefined ⇒ 服务端把 cover_url 覆盖成 NULL
    // ⇒ 返回书架后该书的封面永久消失（实测 2026-10-03 已因此丢掉 2 本书的封面）。
    // 开书 ≠ 加入书架；封面只在「导入 / 加入书架 / 手动修改」三种时机获取，
    // 读者想加书架请用阅读器里的「加书架」按钮或书库/搜索页的加入动作。
    const value = bookmark ? { book, index, bookmark } : { book, index }
    setReader(value)
    setReaderReturnPage(origin)
    // 书签落点**不持久化**：否则在阅读器里刷新会又跳回书签位置，而不是最新阅读进度（审查指出）。
    // 刷新时按 sessionStorage 里的 book+index 正常恢复。
    sessionStorage.setItem(READER_STORAGE_KEY, JSON.stringify({ book, index }))
    location.hash = '#reader'
    setPage('reader')
  }

  const openShelfItem = async (item: BookshelfItem, bookmark?: BookmarkJumpTarget) => {
    // 从 #detail 打开阅读器时，退出阅读器要回到详情页；从书架卡片/书签页则保持回书架。
    const readerOrigin: Page = location.hash.startsWith('#detail') ? 'detail' : 'shelf'
    // 阅读器里显示封面用的地址（不再回写书架）。三级回退：
    // 本地副本 → 兄弟书源的封面 → **本条自己的 coverUrl**。
    // 最后一级曾经漏掉：只靠外链、没有本地副本的书会传 undefined 上去，
    // 而开书路径当时会写书架，于是把 cover_url 抹成 NULL（详见 openReader 的注释）。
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
      /*
       * 书架行的 `tocUrl` 可能是旧形态：事故里那本书的 `book_shelf.toc_url` 停在
       * `https://m.sfacg.com/i/<id>//`，而书源 `ruleToc` 只认
       * `api.sfacg.com/novels/<id>/dirs` ⇒ 服务端对旧 tocUrl 返回 `200 []`。
       *
       * `openReader` 的 0 章守卫会把读者挡在书架，但这本书其实能读：服务端
       * `resolveBookChapters` 收到真 `bookUrl` 时会走 `details(bookUrl) → tocUrl` 回退，
       * `ReaderScreen` 里 `chapters.length <= 1` 的自愈也是用真 `bookUrl` 重拉。
       * 守卫挂在阅读器挂载之前，自愈永远轮不到执行 —— 所以先用 `bookUrl` 补拉一次，
       * 仍为空才交给 `openReader` 统一提示（审查 P2-A：守卫只该挡崩溃，不该挡自愈）。
       */
      let chapters = initialChapters
      if (chapters.length === 0 && item.bookUrl && item.bookUrl !== safeDetails.tocUrl) {
        chapters = await api.chapters(safeDetails.sourceId, item.bookUrl).catch(() => chapters)
      }

      // 与手机端 bookProgress 文件夹合并：取「数据库」与「进度文件」中较新的一份。
      // 失败（文件夹不存在/网络异常）时静默退回数据库进度，绝不影响开书。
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
        // 忽略：进度文件同步是增强能力，不是开书的前置条件
      }

      const resumeIdx = mergedProgress?.chapterIndex ?? item.chapterIndex ?? 0
      /*
       * 从「书签」页点进来时，直接开到那条书签所在的章节。
       *
       * 章定位必须与阅读器内部跳转**同一套规则**（`matchBestChapter`：章名优先、下标兜底）：
       * 书签存的是旧书源的 chapterIndex，换源后目录会变，只按下标会落到别的章（审查指出）。
       * 落点偏移由 ReaderScreen 按 `chapter.index` 匹配后换算。
       */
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
      // Offline / network fallback: allow entering reader so user can read local cached chapters
      const resumeIdx = item.chapterIndex ?? 0
      const fallbackChapters: Chapter[] = [
        { index: resumeIdx, title: t('shelf.chapterAt', '第 {{count}} 章', { count: resumeIdx + 1 }), url: item.tocUrl }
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
      // 兜底目录只有当前这一章（index = resumeIdx），书签落点无处可落 ⇒ 不传 bookmark，
      // 但必须把 resumeIdx 传回去：ReaderScreen 靠 `chapter.index === startIndex` 恢复进度，
      // 传 0 会让 resumeIdx>0 的普通开书丢掉滚动位置（审查指出的回归）。
      toast.warning(t('reader.slowSourceOfflineFallback', '书源网络较慢，已为您进入离线阅读模式'))
    }
  }

  /**
   * 「书签」页点一条书签 → 打开阅读器并跳过去。
   *
   * 书签只按「书名 + 作者」关联（不带 sourceId/bookUrl），所以这里要到书架里找回
   * **同一本书**的条目，才能进阅读器；书不在书架时就只能提示（书签本身仍保留，可在
   * 「书签」页继续管理）。
   */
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

  if (!ready) return <main className={`app-loading theme-${settings.theme}`}><span>{t('common.openingReader', '正在打开阅读空间...')}</span></main>
  if (!authenticated) {
    return (
      <div className={`app-shell theme-${settings.theme}`}>
        <ToastContainer />
        <PwaManager />
        <Login onLogin={() => {
          setAuthenticated(true)
          void api.sources().then(setSources).catch(() => undefined)
          void api.getLocale().then(locRes => {
            if (locRes?.locale) void changeAppLanguage(normalizeLocale(locRes.locale))
          }).catch(() => undefined)
        }} />
      </div>
    )
  }

  if (page === 'reader' && reader) {
    const closeReader = () => {
      // 「关闭书籍时自动备份」的触发点：这里是退出阅读器的**唯一**出口，
      // 因此放在这里而不是各个按钮的回调里，避免漏掉某条退出路径。
      // 同样无条件上报，服务端按开关决定是否写盘；失败静默（用户此时在离开，无从提示）。
      void api.autoExportBackup('book').catch(() => undefined)
      navigate(readerReturnPage)
    }
    // 漫画（图片书源）走独立的阅读器：没有可朗读文本、没有替换净化、
    // 但需要纵向瀑布 + 按图片序号的进度语义（见方案 E 的 E9/E10）。
    if (reader.book.bookKind === 'comic') {
      return (
        <div className={`app-shell theme-${settings.theme}`}>
          <ToastContainer />
          <MangaReaderScreen openBook={reader.book} startIndex={reader.index} onClose={closeReader} theme={settings.theme} />
        </div>
      )
    }
    // 有声书（音频书源）同样走独立屏幕：没有正文、进度语义是**毫秒**，
    // 且绝不做全局常驻播放条（方案 G2 的 Non-Goal）。
    if (reader.book.bookKind === 'audio') {
      return (
        <div className={`app-shell theme-${settings.theme}`}>
          <ToastContainer />
          <AudiobookPlayerScreen openBook={reader.book} startIndex={reader.index} onClose={closeReader} theme={settings.theme} />
        </div>
      )
    }
    return (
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
    )
  }

  const refreshSources = () => {
    void api.sources().then(setSources).catch(() => undefined)
  }

  return (
    <div className={`app-shell theme-${settings.theme}`}>
      <ToastContainer />
      <PwaManager />
      {page !== 'detail' && (
        <AppHeader
          page={page}
          settings={settings}
          searching={search.loading}
          onSettingsChange={setSettings}
          onNavigate={navigate}
          onOpenReplaceRules={() => setShowReplaceRules(true)}
          onOpenOfflineCache={() => setShowOfflineCache(true)}
          onLogout={() => void logout()}
        />
      )}
      <ErrorBoundary>
        {page === 'sources' ? (
          <SourcesPage selected={selected} onSelect={setSelected} onSourcesChange={setSources} />        ) : page === 'subscriptions' ? (
          <SubscriptionPage onSourcesChange={refreshSources} />
        ) : page === 'rules' ? (
          <ReplaceRulesPage />
        ) : page === 'webdav' ? (
          <WebDavSettingsPage />
        ) : page === 'explore' ? (
          <ExplorePage onOpen={(book, index) => openReader(book, index, 'explore')} />
        ) : page === 'shelf' || page === 'detail' ? (
          <ShelfPage theme={settings.theme} onOpen={(item, jump) => void openShelfItem(item, jump)} />
        ) : page === 'bookmarks' ? (
          <BookmarksPage onOpenBookmark={target => void openBookmarkTarget(target)} />
        ) : (
          <LibraryPage sources={sources} onOpen={(book, index) => openReader(book, index, 'library')} />
        )}
      </ErrorBoundary>
      <ReplaceRulesModal
        isOpen={showReplaceRules}
        onClose={() => setShowReplaceRules(false)}
      />
      {showOfflineCache && (
        <OfflineCacheModal onClose={() => setShowOfflineCache(false)} />
      )}
    </div>
  )
}

// ⚠️ 必须在渲染**之前**跑：墨水屏版（`/simple/`、`/kindle`）被旧 Service Worker 劫持成桌面版时，
// 这里立刻注销 SW + 清缓存 + 重载一次，让用户拿到真正的墨水屏页面（详见 simpleEntry.ts）。
void escapeHijackedSimpleEntry()

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
)

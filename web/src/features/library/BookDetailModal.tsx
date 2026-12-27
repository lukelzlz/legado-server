import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type BookDetails, type Chapter, type SearchResult } from '../../api'
import type { OpenBook } from '../../ReaderScreen'
import { cleanAuthor, cleanTitle, type SearchGroup } from '../../searchFilters'
import { searchStore, type SourceChoice } from '../../searchStore'
import { clearStoredInspections, getInitialOrStoredInspections, inspectAllSourcesConcurrently, type SourceHealthInspection } from '../../sourceInspector'
import { sanitizeImageUrl } from '../../sourceImport'
import { BookCover } from '../../BookCover'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'
import { toast } from '../../Toast'
import { SourceChoiceList } from './SourceChoiceList'

export function BookDetailModal({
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
            <button
              type="button"
              className="subtle-button close-btn"
              onClick={handleClose}
              aria-label={t('common.close', '关闭')}
            >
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


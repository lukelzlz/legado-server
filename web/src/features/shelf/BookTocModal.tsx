import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { api, type BookshelfItem, type Chapter } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'

/** 书籍详情页的目录弹窗：懒加载目录，当前章高亮并滚到中间，点章直接进阅读器落章。 */
export function BookTocModal({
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

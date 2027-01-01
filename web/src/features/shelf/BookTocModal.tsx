import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type BookshelfItem, type Chapter } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'
import { useEscapeKey } from '../../ui/useEscapeKey'
import { fetchToc, getCachedToc } from './tocCache'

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
  useEscapeKey(true, onClose)
  const cachedOnMount = getCachedToc(item.sourceId, item.bookUrl)
  const [chapters, setChapters] = useState<Chapter[]>(() => cachedOnMount ?? [])
  const [loading, setLoading] = useState(() => !cachedOnMount)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const currentRef = useRef<HTMLButtonElement | null>(null)
  const currentIndex = item.chapterIndex ?? 0
  const normalizedQuery = query.trim().toLowerCase()
  const visibleChapters = useMemo(() => {
    const indexed = chapters.map((chapter, position) => ({ chapter, position }))
    if (!normalizedQuery) return indexed
    return indexed.filter(({ chapter }) => chapter.title.toLowerCase().includes(normalizedQuery))
  }, [chapters, normalizedQuery])

  const retryLoad = useCallback(() => {
    setReloadTick(tick => tick + 1)
  }, [])

  useEffect(() => {
    let active = true
    const cached = getCachedToc(item.sourceId, item.bookUrl)
    if (cached) {
      setChapters(cached)
      setLoading(false)
    } else {
      setLoading(true)
    }
    setFailed(false)
    fetchToc(item.sourceId, item.tocUrl, item.bookUrl)
      .then(list => {
        if (!active) return
        // 刷新失败/返回空时保留已有列表；首次加载才用空结果提示“无目录”。
        if (list.length > 0 || !cached) setChapters(list)
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        if (!cached) {
          setChapters([])
          setFailed(true)
        }
        setLoading(false)
      })
    return () => { active = false }
  }, [item.sourceId, item.tocUrl, item.bookUrl, reloadTick])

  useEffect(() => {
    if (!loading && currentRef.current) currentRef.current.scrollIntoView({ block: 'center' })
  }, [loading, chapters.length, query])

  const content = (
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={onClose}>
      <div
        className="book-toc-dialog"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="目录"
      >
        <header className="book-toc-header">
          <div className="book-toc-title-block">
            <h3>目录</h3>
            <small>
              {loading
                ? '正在读取目录...'
                : `共 ${chapters.length} 章`}
            </small>
          </div>
          <div className="book-toc-search">
            <Icon name="search" />
            <input
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="搜索章节"
              aria-label="搜索章节"
            />
          </div>
          <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </header>
        <div className="book-toc-body">
          {loading ? (
            <div className="book-toc-state"><ButtonSpinner /></div>
          ) : failed ? (
            <div className="book-toc-state">
              <span>目录读取失败</span>
              <button type="button" className="subtle-button" onClick={retryLoad}>重试</button>
            </div>
          ) : chapters.length === 0 ? (
            <div className="book-toc-state">没有拿到这本书的章节列表，通常是书源规则或目录缓存出了问题。返回书架重试一次，仍不行就换一个书源。</div>
          ) : visibleChapters.length === 0 ? (
            <div className="book-toc-state">无匹配章节</div>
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
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}

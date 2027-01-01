// 与仓库里其它组件一致地引入 React：测试用 tsx 跑的是 classic JSX 变换，
// 少这一行会让 `renderToStaticMarkup` 抛 `ReferenceError: React is not defined`。
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useBackdropWheelForward } from './useBackdropWheel'
import { createPortal } from 'react-dom'
import { api, LocalSearchHit, LocalSearchMode } from './api'
import { BookCover } from './BookCover'
import { ButtonSpinner } from './ButtonSpinner'
import { Icon } from './icons'
import type { ReaderTheme } from './readerSettings'

/**
 * 全局搜索弹窗（书架页顶栏「搜索」按钮 / 阅读器顶栏「正文搜索」按钮共用）。
 *
 * ## 三种模式搜的是**本地库**，不是书源
 * | 模式 | 数据源 | 点结果做什么 |
 * | :-- | :-- | :-- |
 * | `shelf` 书架 | `book_shelf` 的书名 / 作者 | 打开那本书 |
 * | `toc` 目录 | `book_chapter_index`（已抓到的目录摊平） | 打开书并跳到该章 |
 * | `content` 正文 | `book_content_cache`（已缓存的正文） | 打开书并跳到该章 |
 *
 * 「打开书 + 跳章」由调用方决定（`onPick`）：书架页手里有书架条目，阅读器手里有 `changeChapter`，
 * 这里只负责查询与展示 —— 弹窗不该知道怎么开书。
 *
 * ## 边界（踩过的坑）
 * 1. **portal 到 body 且显式绑 `theme-*`**：浮层脱离 `.app-shell` 后 CSS 变量会回退成
 *    透明背景 + 黑字（夜间模式表现为"透光 + 隐形文字"）；
 * 2. **不嵌套第二层 `.modal-backdrop`**：带动画的遮罩里再嵌一层会出现幽灵穿透；
 * 3. **请求必须可取消**：输入框 debounce 300ms，且每次输入都 `abort` 上一次请求，
 *    否则慢查询会让「后发先至」的旧结果覆盖新结果；
 * 4. 所有按钮显式 `type="button"`（表单里的默认 submit 曾导致搜索被重启）。
 */
export type GlobalSearchModalProps = {
  /** 当前主题（portal 脱离 `.app-shell` 后必须显式补上主题类，否则变量全丢）。 */
  theme: ReaderTheme
  /** 允许的模式。书架页三个都给；阅读器只给 `['content']`。 */
  modes?: LocalSearchMode[]
  /** 限定单本书（阅读器内「只搜当前书」）。 */
  scope?: { sourceId: string; bookUrl: string } | null
  /** 点一条结果：由调用方决定"打开这本书 / 跳到这一章"。 */
  onPick: (hit: LocalSearchHit) => void
  onClose: () => void
}

/** 一次请求最多取多少条（服务端还会把 1..100 之外的夹回来）。 */

/** 输入框 debounce（用户指定 300ms）。 */
const SEARCH_DEBOUNCE_MS = 300

/** 分批渲染上限：服务端保留全部命中，前端每次先渲染 100 条，滚动到底部再增量追加，避免单字搜索挂载数千 DOM 卡死。 */
const RENDER_PAGE_SIZE = 100

/** 把命中的关键词包成 `<mark>`；没命中就原样返回。 */
function highlightSnippet(text: string, query: string): React.ReactNode {
  const needle = query.trim()
  if (!needle) return text
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'))
  return parts.map((part, index) =>
    part.toLowerCase() === needle.toLowerCase()
      ? <mark key={index} className="global-search-mark">{part}</mark>
      : <React.Fragment key={index}>{part}</React.Fragment>,
  )
}

/** 章节展示名：优先标题，退而用序号兜底。放在组件外避免 useMemo 渲染期命中 TDZ。 */
function chapterLabel(hit: LocalSearchHit): string {
  if (hit.chapterTitle) return hit.chapterTitle
  if (typeof hit.chapterIndex === 'number') {
    return `第 ${hit.chapterIndex + 1} 章`
  }
  return ''
}

export function GlobalSearchModal({
  theme,
  modes = ['shelf', 'toc', 'content'],
  scope = null,
  onPick,
  onClose,
}: GlobalSearchModalProps) {
  /** 阅读器里只给一个模式时不做成"只有一个 tab"的怪样子，但仍然保留同一套状态。 */
  const available = useMemo<LocalSearchMode[]>(
    () => (modes.length > 0 ? modes : ['shelf']),
    [modes],
  )
  const [mode, setMode] = useState<LocalSearchMode>(available[0])
  const [query, setQuery] = useState('')
  /** 与当前 `items` 匹配的查询词：输入框修改或 IME 组词时绝不拿新词去重绘/重跑高亮正则。 */
  const [itemsQuery, setItemsQuery] = useState('')
  const [items, setItems] = useState<LocalSearchHit[]>([])
  const [visibleCount, setVisibleCount] = useState(RENDER_PAGE_SIZE)
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  /** 是否已经真正发过一次查询（区分「还没搜」与「搜了没结果」）。 */
  const [searched, setSearched] = useState(false)
  /** 中文输入法组词期间暂停触发查询，避免中间拼音单字母扫爆正文缓存。 */
  const [composing, setComposing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  /** 「重试」按钮：只是让下面的查询 effect 再跑一次。 */
  const [retryTick, setRetryTick] = useState(0)

  // 模式被外部收窄（理论上只在重新挂载时变）时校正一次，避免停在一个不存在的 tab 上
  useEffect(() => {
    if (!available.includes(mode)) setMode(available[0])
  }, [available, mode])

  /**
   * 滚轮在**磨砂遮罩**上时，事件不会落到结果列表上（弹窗贴边时尤其明显），
   * 表现为「滚轮没反应」。这里把遮罩上的滚轮转发给结果列表：
   * - 只在 target 就是遮罩本身时转发（弹窗内部的滚动交给原生行为）；
   * - 必须 `passive: false` 才能 `preventDefault`，否则页面背后会跟着滚。
   */
  useBackdropWheelForward(backdropRef, resultsRef)

  // ESC ≡ 关闭（参考现有弹窗写法）
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  /**
   * 切 tab / 换关键词 / 拿到新结果时，把结果列表滚回**顶部**。
   *
   * 否则会出现「书架结果滑到底、切到目录 tab 后列表仍停在底部」——
   * 用户看到的是空白或半截列表，以为没搜到东西。
   */
  /**
   * 切 tab 时**立刻清空旧结果**：
   *
   * 只清滚动位置是不够的 —— 新 tab 的请求有 300ms 防抖，
   * 这段时间里列表会继续显示上一个 tab 的结果，用户看到「切过去了还是旧内容」。
   * 有查询词时立刻进 loading 态，显示「正在搜索…」而不是空白。
   */
  useEffect(() => {
    setItems([])
    setItemsQuery('')
    setVisibleCount(RENDER_PAGE_SIZE)
    setTruncated(false)
    setSearched(false)
    setError('')
    if (query.trim()) setLoading(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  useEffect(() => {
    const list = resultsRef.current
    if (list) list.scrollTop = 0
  }, [mode, items])

  // Rely on CSS overscroll-behavior: contain to block background scroll bleed.

  // 打开即聚焦输入框（书架页点「搜索」后用户下一步一定是输入）
  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [])

  const sourceId = scope?.sourceId ?? ''
  const bookUrl = scope?.bookUrl ?? ''

  useEffect(() => {
    if (composing) return
    const trimmed = query.trim()
    if (!trimmed) {
      // 空查询不发请求（服务端也会直接回空，但没必要占一次往返）
      setItems([])
      setItemsQuery('')
      setVisibleCount(RENDER_PAGE_SIZE)
      setTruncated(false)
      setSearched(false)
      setError('')
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    const timer = window.setTimeout(() => {
      api.searchLocal(
        {
          mode,
          query: trimmed,
          limit: 0, // 0 = 服务端不限制条数，返回全部命中
          sourceId: sourceId || undefined,
          bookUrl: bookUrl || undefined,
        },
        controller.signal,
      )
        .then(result => {
          if (controller.signal.aborted) return
          setItems(result.items ?? [])
          setItemsQuery(trimmed)
          setVisibleCount(RENDER_PAGE_SIZE)
          setTruncated(Boolean(result.truncated))
          setSearched(true)
        })
        .catch(err => {
          if (controller.signal.aborted) return
          setItems([])
          setItemsQuery(trimmed)
          setVisibleCount(RENDER_PAGE_SIZE)
          setTruncated(false)
          setSearched(true)
          setError(err instanceof Error ? err.message : '搜索失败')
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      setLoading(false)
    }
  }, [query, mode, sourceId, bookUrl, retryTick, composing])

  const modeLabel = (value: LocalSearchMode): string => {
    if (value === 'shelf') return '书架'
    if (value === 'toc') return '目录'
    return '正文'
  }

  const hintOf = (value: LocalSearchMode): string => {
    if (value === 'shelf') return '在书架里按书名或作者查找'
    if (value === 'toc') return '在已获取到目录的书里按章节名查找'
    return '在已缓存的正文里查找（只包含缓存过的章节）'
  }

  const renderedItems = useMemo(() => {
    const slice = items.slice(0, visibleCount)
    return slice.map((hit, index) => (
      <button
        key={`${hit.sourceId}\u0000${hit.bookUrl}\u0000${hit.chapterUrl ?? ''}\u0000${index}`}
        type="button"
        className={`global-search-item global-search-item-${hit.kind}`}
        onClick={() => {
          onPickRef.current(hit)
          onCloseRef.current()
        }}
      >
        {hit.kind === 'shelf' ? (
          <>
            <span className="global-search-cover">
              <BookCover coverKey={hit.coverKey} name={hit.bookName || ''} className="global-search-cover-img" fallbackClassName="global-search-cover-fallback" />
            </span>
            <span className="global-search-body">
              <strong className="global-search-book-name">{hit.bookName}</strong>
              <small className="global-search-book-author">{hit.bookAuthor || '未知作者'}</small>
            </span>
          </>
        ) : (
          <span className="global-search-body">
            <strong className="global-search-book-name">{hit.bookName || '未知书名'}</strong>
            <span className="global-search-chapter">{chapterLabel(hit)}</span>
            {hit.kind === 'content' && hit.snippet && (
              <span className="global-search-snippet">{highlightSnippet(hit.snippet, itemsQuery)}</span>
            )}
          </span>
        )}
        <Icon name="arrowRight" />
      </button>
    ))
  }, [items, itemsQuery, visibleCount])

  const hasMoreToRender = items.length > visibleCount

  const handleResultsScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (!hasMoreToRender) return
    const el = event.currentTarget
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) {
      setVisibleCount(prev => Math.min(items.length, prev + RENDER_PAGE_SIZE))
    }
  }

  return createPortal(
    <div
      className={`modal-backdrop global-search-backdrop theme-${theme}`}
      ref={backdropRef}
      // 点磨砂遮罩关闭：用 mousedown + target 判定，和书架其它弹窗行为一致；
      // 这样即使从弹窗内部拖出来松开，也不会误关。
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
      onClick={onClose}
    >
      <div
        className="global-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="搜索"
        onClick={event => event.stopPropagation()}
      >
        <header className="global-search-header">
          <div className="global-search-title">
            <Icon name="search" />
            <h2>搜索</h2>
            {scope && <small className="global-search-scope">仅当前书籍</small>}
          </div>
          <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </header>

        {available.length > 1 && (
          <nav className="global-search-tabs" aria-label="搜索">
            {available.map(value => (
              <button
                key={value}
                type="button"
                className={mode === value ? 'active' : ''}
                onClick={() => setMode(value)}
              >
                {modeLabel(value)}
              </button>
            ))}
          </nav>
        )}

        <div className="global-search-input">
          <Icon name="search" />
          <input
            ref={inputRef}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={event => {
              setComposing(false)
              setQuery(event.currentTarget.value)
            }}
            placeholder="输入书名、作者或章节关键字…"
            aria-label={hintOf(mode)}
          />
          {loading && <ButtonSpinner size={14} />}
          {!loading && query.trim().length > 0 && (
            <button
              type="button"
              className="subtle-button global-search-clear"
              onClick={() => setQuery('')}
              aria-label="清空"
            >
              <Icon name="close" />
            </button>
          )}
        </div>

        <p className="global-search-hint">{hintOf(mode)}</p>

        <div className="global-search-results" ref={resultsRef} onScroll={handleResultsScroll}>
          {loading && items.length === 0 && <p className="reader-status">正在搜索…</p>}
          {!loading && error && (
            <div className="global-search-error">
              <p className="reader-error">{error}</p>
              {/* 出错时给个「重试」，省得用户改一个字再改回去 */}
              <button type="button" className="subtle-button" onClick={() => setRetryTick(value => value + 1)}>
                重试
              </button>
            </div>
          )}
          {!loading && !error && searched && items.length === 0 && (
            <p className="reader-status">没有找到匹配的内容</p>
          )}
          {renderedItems}
          {hasMoreToRender && (
            <button
              type="button"
              className="subtle-button"
              onClick={() => setVisibleCount(prev => Math.min(items.length, prev + RENDER_PAGE_SIZE))}
              style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}
            >
              {`显示更多（已显示 ${Math.min(visibleCount, items.length)} / ${items.length} 条）`}
            </button>
          )}
          {truncated && (
            <p className="global-search-truncated">
              结果过多，只显示了一部分，请细化关键词
            </p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}


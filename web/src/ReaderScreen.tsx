import React, { CSSProperties, PointerEvent as ReactPointerEvent, TouchEvent as ReactTouchEvent, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, BookDetails, BookmarkRecord, Chapter, ReadingProgress, SearchResult } from './api'
import { Icon } from './icons'
import { useConfirm } from './ui/ConfirmDialog'
import { imageCandidates } from './imageUrls'
import { bookmarkOffsetFromPosition, bookmarkPositionFraction, bookmarkSnippet } from './bookmarkPos'
import { BookmarkListModal } from './BookmarkListModal'
import { GlobalSearchModal } from './GlobalSearchModal'
import { matchBestChapter } from './sourceSwitchRemap'
import { calculatePaginationLayout, chapterTurnClassName, findFirstFullyVisibleParagraphIndex, isAtBottomBoundary, isAtTopBoundary, isInteractiveReaderTarget, isTapGesture, paginateTapZone, scrollTapZone, splitParagraphs, swipeDirection, ViewportBounds } from './readerInteractions'
import type { ChapterTurnDirection, ChapterTurnPhase } from './readerInteractions'
import {
  buildPrefetchQueue,
  chapterIndexAtViewportTop,
  computeExplicitPrependScrollY,
  computeFirstRenderedIndex,
  initAnchorStream,
  isTopPullPrependGesture,
  keepRenderedDistance,
  planPlaceholders,
  scrollSectionKey,
  shouldAppendDownstream,
  TOP_PULL_PREPEND_THRESHOLD_PX,
  trimStreamOnReflow,
} from './readerScrollStream'
import type { ScrollStreamSlot } from './readerScrollStream'
import {
  computeReadingBaselineY,
  indexChapterParagraphs,
  locateParagraphByCharPos,
  resolveTargetScrollY,
  sampleViewportReadingAnchor,
  shouldPromptRemoteProgress,
} from './readerProgressAnchor'
import type { IndexedChapterContent, ParagraphDocumentMetric, ParagraphViewportMetric } from './readerProgressAnchor'
import { clampScrollPosition, defaultReaderSettings, getReaderFontFamily, parseReaderFont, ReaderSettings, scrollPosition, TtsEngineType } from './readerSettings'
import { SourceSwitchModal, switchBookSource } from './sourceSwitch'
import { toast } from './Toast'
import { processChapterForTts, TtsChapterData } from './ttsTextProcessor'
import { ITtsEngine, WebSpeechEngine, HttpAudioTtsEngine, TtsPlayState, TtsSpeakMode, isPlayInterruptedError } from './ttsEngine'
import { TtsSettingsModal, SleepTimerOption } from './TtsSettingsModal'
import { TtsPlayerBar } from './TtsPlayerBar'
import { ReplaceRulesModal } from './ReplaceRulesModal'
import { OfflineCacheModal } from './OfflineCacheModal'
import { ButtonSpinner } from './ButtonSpinner'
import { updateReaderSnapshotProgress, writeReaderSnapshot } from './readerSnapshot'
import {
  downloadChaptersToOffline,
  getOfflineChaptersSet,
} from './offlineStorage'
import { splitIllustrationSegments, stripIllustrations } from './inlineIllustrations'
import type { IllustrationContext } from './inlineIllustrations'
import { IllustrationLightbox, InlineIllustration } from './ReaderIllustration'
import { isLocalBook } from './localBook'

export type OpenBook = { details: BookDetails; bookUrl: string; chapters: Chapter[]; progress?: ReadingProgress; bookKind?: string }

/**
 * 滚动排障用的渲染采样开关（localStorage: `legado-scroll-debug` = '1'）。
 */
const SCROLL_DEBUG_KEY = 'legado-scroll-debug'
/** 切回前台触发跨端最新进度检查的最小冷却间隔（ms）。 */
const FOREGROUND_PROGRESS_CHECK_COOLDOWN_MS = 15_000

type ReaderScreenProps = {
  openBook: OpenBook
  startIndex: number
  settings: ReaderSettings
  onSettingsChange: (next: ReaderSettings) => void
  onClose: () => void
  /**
   * 从「书签」页点进来时要跳到的位置（章内字符偏移）。
   *
   * 复用阅读器内部的「待落点」通道：`applyContent` 拿到正文长度后换算成滚动比例，
   * 再交给既有的恢复/对齐 effect（与 `jumpToBookmark` 同一条路径）。
   */
  startBookmark?: { chapterIndex: number; chapterPos: number }
}

function IconButton({ label, icon, onClick, className = '' }: { label: string; icon: Parameters<typeof Icon>[0]['name']; onClick: () => void; className?: string }) {
  return <button type="button" className={`reader-icon-button ${className}`} title={label} aria-label={label} onClick={onClick}><Icon name={icon} /></button>
}

function SettingRange({ label, value, min, max, step, onChange, display }: { label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void; display: string }) {
  return <label className="setting-range"><span>{label}</span><output>{display}</output><input type="range" min={min} max={max} step={step} value={value} onChange={event => onChange(Number(event.target.value))} /></label>
}

function ReaderSettingsControls({
  settings,
  onChange,
  onOpenReplaceRules,
}: {
  settings: ReaderSettings
  onChange: (next: ReaderSettings) => void
  onOpenReplaceRules?: () => void
}) {
  const { t } = useTranslation()
  const themes = [
    ['light', t('reader.themeLight', '晓白')],
    ['paper', t('reader.themePaper', '护眼')],
    ['dark', t('reader.themeDark', '夜读')],
  ] as const
  const update = (value: Partial<ReaderSettings>) => onChange({ ...settings, ...value })
  const presets = [
    { id: 'paper', label: t('reader.presetPaper', '纸页'), values: { theme: 'paper', fontSize: 19, lineHeight: 1.95, paragraphSpacing: 1.15, maxWidth: 760 } },
    { id: 'night', label: t('reader.themeDark', '夜读'), values: { theme: 'dark', fontSize: 19, lineHeight: 2.05, paragraphSpacing: 1.15, maxWidth: 760 } },
    { id: 'large', label: t('reader.presetLarge', '大字'), values: { fontSize: 26, lineHeight: 2.05, paragraphSpacing: 1.15, maxWidth: 860 } },
  ] as const
  return <div className="drawer-scroll-content">
    <section className="setting-section">
      <span className="setting-label">{t('reader.presets', '排版预设')}</span>
      <div className="page-modes reader-presets">{presets.map(({ id, label, values }) => {
        const selected = Object.entries(values).every(([key, value]) => settings[key as keyof ReaderSettings] === value)
        return <button key={id} type="button" className={selected ? 'selected' : ''} aria-pressed={selected} onClick={() => update(values)}>{label}</button>
      })}</div>
    </section>
    <section className="setting-section"><span className="setting-label">{t('reader.themeSection', '主题')}</span><div className="theme-grid">{themes.map(([theme, label]) => <button key={theme} className={`theme-choice theme-${theme} ${settings.theme === theme ? 'selected' : ''}`} onClick={() => update({ theme })}><i>{settings.theme === theme && <Icon name="check" />}</i><small>{label}</small></button>)}</div></section>
    <section className="setting-section">
      <span className="setting-label">{t('reader.fontSection', '字体')}</span>
      <label className="font-select">
        <select aria-label={t('reader.fontSection', '字体')} value={settings.font} onChange={event => update({ font: parseReaderFont(event.target.value) })}>
          <option value="song">{t('reader.fontSong', '思源宋体')}</option>
          <option value="source-han-sans-sc">{t('reader.fontSourceHanSans', '思源黑体')}</option>
          <option value="lxgw-neoxihei">{t('reader.fontNeoXiHei', '霞鹜新晰黑')}</option>
          <option value="ipaex-gothic">{t('reader.fontIpaex', 'IPAex 黑体（原版）')}</option>
          <option value="lxgw-wenkai">{t('reader.fontWenKai', '霞鹜文楷')}</option>
          <option value="hei">{t('reader.fontHei', '黑体 / 苹方')}</option>
          <option value="kai">{t('reader.fontKai', '华文楷体')}</option>
          <option value="fangsong">{t('reader.fontFangsong', '华文仿宋')}</option>
          <option value="system">{t('reader.fontSystem', '系统字体')}</option>
        </select>
        <Icon name="chevronDown" />
      </label>
      <small><a className="reader-font-license" href="/fonts/licenses.html#lxgw-neoxihei" target="_blank" rel="noreferrer">{t('reader.fontLicenses', '字体许可与 IPA 恢复说明')}</a></small>
    </section>
    <section className="setting-section compact-settings">
      <div className="font-stepper">
        <span>{t('reader.fontSize', '字号')}</span>
        <button
          type="button"
          className="subtle-button font-step-btn"
          aria-label={t('reader.decreaseFontSize', '减小字号')}
          onClick={() => update({ fontSize: Math.max(15, settings.fontSize - 1) })}
        >−</button>
        <output>{settings.fontSize}</output>
        <button
          type="button"
          className="subtle-button font-step-btn"
          aria-label={t('reader.increaseFontSize', '增大字号')}
          onClick={() => update({ fontSize: Math.min(28, settings.fontSize + 1) })}
        >+</button>
      </div>
    </section>
    <section className="setting-section">
      <span className="setting-label">{t('reader.preview', '排版预览')}</span>
      <div className="reader-type-preview">
        <p>{t('reader.previewFirst', '窗外落了细雨，远处的灯依次亮起。')}</p>
        <p>{t('reader.previewSecond', '她翻了一页，任夜色慢慢沉下来。')}</p>
      </div>
    </section>
    <details className="reader-advanced">
      <summary>{t('reader.advancedTypography', '高级排版')}</summary>
      <SettingRange label={t('reader.letterSpacing', '字间距')} value={settings.letterSpacing} min={-.25} max={1.5} step={.05} display={settings.letterSpacing.toFixed(2)} onChange={letterSpacing => update({ letterSpacing })} />
      <SettingRange label={t('reader.lineHeight', '行间距')} value={settings.lineHeight} min={1.45} max={2.4} step={.05} display={settings.lineHeight.toFixed(2)} onChange={lineHeight => update({ lineHeight })} />
      <SettingRange label={t('reader.paragraphSpacing', '段间距')} value={settings.paragraphSpacing} min={.7} max={2} step={.05} display={settings.paragraphSpacing.toFixed(2)} onChange={paragraphSpacing => update({ paragraphSpacing })} />
      <SettingRange label={t('reader.contentPadding', '左右边距')} value={settings.contentPadding} min={20} max={120} step={2} display={`${settings.contentPadding}`} onChange={contentPadding => update({ contentPadding })} />
      <SettingRange label={t('reader.maxWidth', '版心宽度')} value={settings.maxWidth} min={560} max={1400} step={20} display={`${settings.maxWidth}px`} onChange={maxWidth => update({ maxWidth })} />
    </details>
    <section className="setting-section"><span className="setting-label">{t('reader.pageMode', '翻页方式')}</span><div className="page-modes"><button className={settings.pageMode === 'scroll' ? 'selected' : ''} onClick={() => update({ pageMode: 'scroll' })}>{t('reader.pageScroll', '连续滚动')}</button><button className={settings.pageMode === 'paginate' ? 'selected' : ''} onClick={() => update({ pageMode: 'paginate' })}>{t('reader.pagePaginate', '平移分页')}</button></div><small className="setting-hint">{settings.pageMode === 'paginate' ? t('reader.pagePaginateHint', '左右轻扫或点击屏幕两侧平滑翻页') : t('reader.pageScrollHint', '垂直滚动阅读，点击上下可快速翻滚')}</small></section>
    <section className="setting-section"><span className="setting-label">{t('reader.columnMode', '分栏排版')}</span><div className="page-modes column-modes"><button className={settings.columnMode === 'auto' ? 'selected' : ''} onClick={() => update({ columnMode: 'auto' })}>{t('reader.columnAuto', '自适应')}</button><button className={settings.columnMode === 'single' ? 'selected' : ''} onClick={() => update({ columnMode: 'single' })}>{t('reader.columnSingle', '单栏')}</button><button className={settings.columnMode === 'double' ? 'selected' : ''} onClick={() => update({ columnMode: 'double' })}>{t('reader.columnDouble', '双栏')}</button></div><small className="setting-hint">{settings.columnMode === 'auto' ? t('reader.columnAutoHint', '宽屏 (≥800px) 自动开启双页分栏') : settings.columnMode === 'double' ? t('reader.columnDoubleHint', '固定双栏双页排版') : t('reader.columnSingleHint', '固定单栏排版')}</small></section>
    {onOpenReplaceRules && (
      <section className="setting-section">
        <span className="setting-label">{t('reader.contentPurify', '内容净化')}</span>
        <button
          type="button"
          className="rules-setting-btn"
          onClick={onOpenReplaceRules}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            padding: '10px 14px',
            border: '1px solid var(--line)',
            borderRadius: '8px',
            background: 'var(--surface-muted)',
            color: 'var(--ink)',
            cursor: 'pointer',
            fontSize: '14px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Icon name="edit" />
            <span>{t('reader.replaceRulesManage', '替换净化规则管理')}</span>
          </div>
          <Icon name="arrowRight" />
        </button>
        <small className="setting-hint">{t('reader.replaceRulesHint', '针对当前书籍/书源过滤广告与特定字符')}</small>
      </section>
    )}
    <button className="reset-settings" onClick={() => onChange({ ...defaultReaderSettings, theme: settings.theme })}>{t('reader.restoreDefaults', '恢复默认设置')}</button>
  </div>
}

function ReaderContentSkeleton() {
  const { t } = useTranslation()
  return (
    <div className="reader-loading-container" aria-label={t('reader.loadingChapter', '正在加载正文')}>
      <div className="reader-loading-badge">
        <span className="reader-loading-spinner-ring" />
        <span>{t('reader.fetchingContent', '正在从书源拉取正文...')}</span>
      </div>
      <div className="reader-skeleton-paragraphs">
        <div className="skeleton-line" style={{ width: '100%' }} />
        <div className="skeleton-line" style={{ width: '94%' }} />
        <div className="skeleton-line" style={{ width: '98%' }} />
        <div className="skeleton-line" style={{ width: '91%' }} />
        <div className="skeleton-line" style={{ width: '62%' }} />
        <div className="skeleton-gap" />
        <div className="skeleton-line" style={{ width: '100%' }} />
        <div className="skeleton-line" style={{ width: '96%' }} />
        <div className="skeleton-line" style={{ width: '92%' }} />
        <div className="skeleton-line" style={{ width: '48%' }} />
      </div>
    </div>
  )
}


export interface VirtualChapterListProps {
  chapters: Chapter[]
  activeChapterIndex: number
  cachedUrlsSet?: Set<string>
  onSelect: (index: number) => void
  itemHeight?: number
  overscan?: number
  className?: string
  autoScrollKey?: string | number
}

export function VirtualChapterList({
  chapters,
  activeChapterIndex,
  cachedUrlsSet,
  onSelect,
  itemHeight = 38,
  overscan = 8,
  className = '',
  autoScrollKey,
}: VirtualChapterListProps) {
  const { t } = useTranslation()
  const containerRef = useRef<HTMLElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [containerHeight, setContainerHeight] = useState(600)

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    setContainerHeight(el.clientHeight || 600)

    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setContainerHeight(entry.contentRect.height)
        }
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const scrollToActive = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = containerRef.current
    if (!el) return
    const targetIndex = chapters.findIndex(c => c.index === activeChapterIndex)
    if (targetIndex < 0) return

    const itemTop = targetIndex * itemHeight
    const targetScroll = Math.max(0, itemTop - (el.clientHeight - itemHeight) / 2)
    const maxScroll = Math.max(0, chapters.length * itemHeight - el.clientHeight)
    const finalScroll = Math.min(targetScroll, maxScroll)

    if (Math.abs(el.scrollTop - finalScroll) > 1) {
      el.scrollTo({ top: finalScroll, behavior })
    }
  }, [activeChapterIndex, chapters, itemHeight])

  useEffect(() => {
    const timer = window.requestAnimationFrame(() => {
      scrollToActive('auto')
    })
    return () => window.cancelAnimationFrame(timer)
  }, [scrollToActive, autoScrollKey])

  const handleScroll = useCallback((event: React.UIEvent<HTMLElement>) => {
    setScrollTop(event.currentTarget.scrollTop)
  }, [])

  const count = chapters.length
  const startIndex = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan)
  const endIndex = Math.min(count, Math.ceil((scrollTop + containerHeight) / itemHeight) + overscan)

  const topSpacer = startIndex * itemHeight
  const bottomSpacer = Math.max(0, (count - endIndex) * itemHeight)

  const visibleChapters = useMemo(() => {
    const items: Array<{ chapter: Chapter; index: number }> = []
    for (let i = startIndex; i < endIndex; i++) {
      if (chapters[i]) {
        items.push({ chapter: chapters[i], index: i })
      }
    }
    return items
  }, [chapters, startIndex, endIndex])

  return (
    <nav
      ref={containerRef}
      className={`reader-chapters ${className}`}
      aria-label={t('reader.catalog', '章节目录')}
      onScroll={handleScroll}
    >
      {topSpacer > 0 && <div style={{ height: topSpacer }} aria-hidden="true" />}
      {visibleChapters.map(({ chapter }) => {
        const isCached = cachedUrlsSet ? cachedUrlsSet.has(chapter.url) : false
        return (
          <button
            key={chapter.url}
            style={{ height: itemHeight }}
            className={`reader-chapter-item ${chapter.index === activeChapterIndex ? 'current' : ''} ${isCached ? 'cached' : ''}`}
            onClick={() => onSelect(chapter.index)}
            title={`${chapter.title}${isCached ? ' ' + t('reader.cachedBadgeParens', '(已离线缓存)') : ''}`}
          >
            <span className="reader-chapter-main">
              <i />
              <span className="reader-chapter-title">{chapter.title}</span>
              {chapter.wordCount && <span className="reader-chapter-word-count">{chapter.wordCount}</span>}
              {isCached && <span className="chapter-cached-badge" title={t('reader.cachedBadge', '已离线缓存')} />}
            </span>
            {chapter.tag && <span className="reader-chapter-tag">{chapter.tag}</span>}
          </button>
        )
      })}
      {bottomSpacer > 0 && <div style={{ height: bottomSpacer }} aria-hidden="true" />}
      {count === 0 && <p className="reader-status" style={{ padding: '24px 0' }}>{t('reader.noMatchingChapters', '无匹配章节')}</p>}
    </nav>
  )
}

export function ReaderScreen({ openBook, startIndex, settings, onSettingsChange, onClose, startBookmark }: ReaderScreenProps) {
  const { t } = useTranslation()
  const confirmDialog = useConfirm()
  const [currentBook, setCurrentBook] = useState<OpenBook>(openBook)
  const [chapterIndex, setChapterIndex] = useState(startIndex)
  const [content, setContent] = useState('')
  const [loadedChapterUrl, setLoadedChapterUrl] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [chapterQuery, setChapterQuery] = useState('')
  const deferredQuery = useDeferredValue(chapterQuery)
  const [activeDrawer, setActiveDrawer] = useState<'toc' | 'settings' | null>(null)
  const [refreshingChapter, setRefreshingChapter] = useState(false)
  const moreDialogRef = useRef<HTMLDialogElement>(null)
  const drawerOpenerRef = useRef<HTMLElement | null>(null)
  const openDrawer = (drawer: 'toc' | 'settings') => {
    drawerOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setActiveDrawer(drawer)
  }
  useLayoutEffect(() => {
    if (activeDrawer) {
      document.querySelector<HTMLElement>(`.reader-drawer-${activeDrawer === 'toc' ? 'left' : 'right'}.open .drawer-header button:not(.desktop-pin-btn)`)?.focus({ preventScroll: true })
    } else if (drawerOpenerRef.current) {
      drawerOpenerRef.current.focus({ preventScroll: true })
      drawerOpenerRef.current = null
    }
  }, [activeDrawer])
  const previousDayThemeRef = useRef<Exclude<ReaderSettings['theme'], 'dark'>>(settings.theme === 'dark' ? 'light' : settings.theme)
  useEffect(() => {
    if (settings.theme !== 'dark') previousDayThemeRef.current = settings.theme
  }, [settings.theme])
  const toggleNightMode = () => onSettingsChange({ ...settings, theme: settings.theme === 'dark' ? previousDayThemeRef.current : 'dark' })
  const [sliderChapterIndex, setSliderChapterIndex] = useState(chapterIndex)
  const [isDraggingSlider, setIsDraggingSlider] = useState(false)
  const [boundaryMessage, setBoundaryMessage] = useState('')
  /** 正在放大的插图（代理地址 + alt）。null = 灯箱关闭。 */
  const [illustrationLightbox, setIllustrationLightbox] = useState<{ src: string; alt: string } | null>(null)
  /**
   * 插图尺寸就绪的计数器。
   *
   * 插图是 `loading="lazy"` 的：图片落地后正文会变高，而滚动流的几何补偿只在
   * 若干 state 变化时才重跑。没有这个 tick，图片晚到会让读者眼前的文字**跳一下**
   * （`.reading-scroll-window` 上 `overflow-anchor: none`，浏览器的自动锚定被关掉了）。
   */
  const [illustrationLayoutTick, setIllustrationLayoutTick] = useState(0)
  const [inShelf, setInShelf] = useState(true)
  const [ttsActive, setTtsActive] = useState(false)
  const [ttsPlayState, setTtsPlayState] = useState<TtsPlayState>('idle')
  const [currentChunkIndex, setCurrentChunkIndex] = useState(0)
  const [sleepTimer, setSleepTimer] = useState<SleepTimerOption>('off')
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null)
  const [showTtsSettings, setShowTtsSettings] = useState(false)
  const [showSourceSwitch, setShowSourceSwitch] = useState(false)
  const [showReplaceRules, setShowReplaceRules] = useState(false)
  const [cachedChapterUrls, setCachedChapterUrls] = useState<Set<string>>(new Set())
  const [offlineStatsModal, setOfflineStatsModal] = useState(false)
  const [localSyncing, setLocalSyncing] = useState(false)
  const [localSyncProgress, setLocalSyncProgress] = useState({ current: 0, total: 0 })
  const localSyncAbortRef = useRef<AbortController | null>(null)
  const [customRangeOpen, setCustomRangeOpen] = useState(false)
  const [customRangeStart, setCustomRangeStart] = useState(1)
  const [customRangeEnd, setCustomRangeEnd] = useState(50)
  const [requestingRange, setRequestingRange] = useState<string | null>(null)
  const [offlineTtsConfirmOpen, setOfflineTtsConfirmOpen] = useState(false)
  /** 书签列表弹窗（顶栏「书签」按钮打开）。 */
  const [showBookmarks, setShowBookmarks] = useState(false)
  /**
   * 正文搜索弹窗（顶栏「目录」右边的搜索按钮打开）。
   *
   * 用户原话：「小说阅读器中在上方悬浮栏目录按钮右边添加搜索按钮，这个只是正文搜索」
   * ⇒ 复用书架页那个 `GlobalSearchModal`，但只给 `modes={['content']}` 并带上当前书，
   * 搜索范围天然收窄成"当前这本书已缓存的正文"。
   */
  const [showContentSearch, setShowContentSearch] = useState(false)
  /**
   * 书签跳转的「待落点」。
   *
   * 书签存的是**章内字符偏移**（与备份 `bookmark.json` 的 `chapterPos` 同语义），
   * 而跳转要的是**滚动比例**；本章正文长度只有正文到手那一刻才知道 ⇒
   * 目标章不是当前章时先把偏移挂在这里，由 `applyContent` 换算成比例后再走
   * 既有的「恢复进度」对齐通道（不另写一套定位逻辑）。
   *
   * 初值来自 `startBookmark`：从「书签」页点进来时，开屏就要落在那一屏（首章正文到手时换算）。
   */
  const pendingBookmarkJumpRef = useRef<{ chapterIndex: number; chapterPos: number } | null>(startBookmark ?? null)
  /** 同一章内跳书签时用来把定位 effect 重新跑一遍（内容没变，靠 tick 触发）。 */
  const [bookmarkJumpTick, setBookmarkJumpTick] = useState(0)

  const [cacheStatus, setCacheStatus] = useState<{ state: string; cached: number; total: number; error?: string }>({
    state: 'idle',
    cached: 0,
    total: openBook.chapters.length,
  })

  // Pagination states
  const [pageIndex, setPageIndex] = useState(0)
  const [pageCount, setPageCount] = useState(1)
  const [columnWidth, setColumnWidth] = useState(600)
  const [stride, setStride] = useState(640)
  const [isDoubleColumn, setIsDoubleColumn] = useState(false)
  const columnGap = 40

  /**
   * 跨章翻页的过渡阶段（`null` = 静止）。
   *
   * ⚠️ 旧实现的观感缺陷：章末翻页时 `changeChapter` 先把内容换掉、`pageIndex` 再由
   * 「本章最后一页」直接变成 `0`，而轨道带着 `.reader-paginated-track` 的 CSS 过渡，
   * 于是从 `-N*stride` **动画退回 `0`** —— 方向与手势相反，用户看到的是「弹回第一页」。
   *
   * 现在改为：跨章时**抑制轨道过渡**（瞬时归位，见 `.is-turning`），
   * 由外层 `.reader-chapter-turn` 播一段**沿手势方向**的滑入（向后翻从右进、向前翻从左进），
   * 观感就是「接着往下翻」。
   *
   * `pending` 表示已决定跨章、但新章内容还未就位（预加载命中时几乎同帧），
   * 此时不能开始动画 —— 否则滑入的会是**旧章**那一屏。
   */
  const [chapterTurn, setChapterTurn] = useState<ChapterTurnPhase | null>(null)
  const [chapterTurnDirection, setChapterTurnDirection] = useState<ChapterTurnDirection>('next')
  /** 用 ref 让 `measurePagination` 不必依赖 `chapterTurn` state（避免回调重建引发排版重跑）。 */
  const chapterTurnPendingRef = useRef(false)

  const currentRef = useRef<{ chapter: Chapter; position: number; chapterPos: number | null } | null>(null)
  const timerRef = useRef<number | null>(null)
  const snapshotTimerRef = useRef<number | null>(null)
  const restoredRef = useRef(false)
  const autoPlayNextChapterRef = useRef(false)
  const webSpeechEngineRef = useRef<WebSpeechEngine | null>(null)
  const httpAudioEngineRef = useRef<HttpAudioTtsEngine | null>(null)
  const wakeLockRef = useRef<WakeLockSentinel | null>(null)
  const preloadedContentRef = useRef(new Map<string, string>())
  /** 正在回源的章节正文（url → Promise），用于让并发请求共用同一次加载。 */
  const contentLoadsRef = useRef(new Map<string, Promise<string | null>>())
  const lastScrollYRef = useRef(0)
  const pointerStartRef = useRef<{ x: number; y: number; target: EventTarget | null } | null>(null)
  const boundaryTimerRef = useRef<number | null>(null)
  const targetInitialPageRef = useRef<'first' | 'last' | null>(null)
  const initialPagePositionRef = useRef<number | null>(null)
  const initialChapterPosRef = useRef<number | null>(null)
  const wheelTimerRef = useRef<number | null>(null)

  /**
   * 连续滚动流引擎状态（PROPOSAL-040 / ADR-039）：
   * - `scrollChapters`：已就绪章节的段落与原文字符区间索引；
   * - `scrollPlaceholders`：远离视口上方、已折叠为精确等高占位的已读章节集合；
   * - `scrollStream`：流起点 `head` 与流终点 `tail`（开书与显式跳章均重置为单章锚点起点）。
   */
  const [scrollChapters, setScrollChapters] = useState<Map<number, IndexedChapterContent>>(new Map())
  const [scrollPlaceholders, setScrollPlaceholders] = useState<Set<number>>(new Set())
  const [scrollStream, setScrollStream] = useState<{ head: number; tail: number }>(() =>
    initAnchorStream(chapterIndex, currentBook.chapters.length),
  )
  /** 收起正文前实测的精确浮点像素高度（下标 → px，不取整以消除高分屏亚像素累积误差）。 */
  const scrollHeightsRef = useRef<Map<number, number>>(new Map())
  /** 下方追加章节回源失败时的内联错误记录（chapterIndex → 错误提示）。 */
  const [scrollChapterErrors, setScrollChapterErrors] = useState<Map<number, string>>(new Map())
  /** 防止同一尾部章节并发重复触发追加。 */
  const appendingTailRef = useRef(false)
  /** 标记「本次换章来自连续流滚动自然跨越章界」：加载 effect 不清空正文、不触发重定位。 */
  const streamAdvanceRef = useRef(false)
  /** 流起点顶部显式「加载上一章」状态与下拉手势状态。 */
  const [prependingPrev, setPrependingPrev] = useState(false)
  const prependingPrevRef = useRef(false)
  const [topPullDistance, setTopPullDistance] = useState(0)
  const topTouchRef = useRef<{ startX: number; startY: number; startScrollY: number; rawDy: number; rawDx: number } | null>(null)
  const pendingPrependAnchorRef = useRef<{ anchorIndex: number; anchorTopBefore: number } | null>(null)
  /** 跨端最新进度轻量接力提示条。 */
  const [remoteProgressBanner, setRemoteProgressBanner] = useState<ReadingProgress | null>(null)
  const lastSyncedAtRef = useRef<number>(openBook.progress?.updatedAt || Date.now())
  const dismissedRemoteUpdatedAtRef = useRef<number | null>(null)
  const lastForegroundCheckAtRef = useRef<number>(0)
  /** 滚动窗口容器 ref（用于事件委托与宽度重排监听）。 */
  const scrollWindowRef = useRef<HTMLDivElement | null>(null)
  const lastScrollContainerWidthRef = useRef<number>(0)
  /** 各章节区块的 DOM 节点（判定当前章、测量真实高度、采样段落锚点）。 */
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
  // Ref to the latest playTtsChunk so that async onEnd callbacks always invoke the freshest version,
  // avoiding stale closure issues when cross-chapter auto-play triggers after chapter content reloads.
  const playTtsChunkRef = useRef<(idx: number, mode?: TtsSpeakMode) => void>(() => undefined)

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  // 章节下标先做越界钳制：目录可能被换源/刷新缩水，直接用 chapterIndex 会取到 undefined
  const safeChapterIndex = Math.max(0, Math.min(Math.max(0, currentBook.chapters.length - 1), chapterIndex))
  const chapter = currentBook.chapters[safeChapterIndex]
  const bookName = currentBook.details.name || t('reader.defaultBookName', '书籍正文')

  // 当章节数过少时（如历史旧缓存残留），自动从服务端对齐最新全量目录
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
  }, [currentBook.bookUrl, currentBook.chapters.length, currentBook.details.sourceId])

  // Sync cache status with bookshelf and local IndexedDB
  const syncCacheStatus = useCallback(async () => {
    try {
      const [shelf, cachedUrlsRes, localOfflineSet] = await Promise.all([
        api.bookshelf().catch(() => []),
        api.getCachedChapters(currentBook.details.sourceId, currentBook.bookUrl).catch(() => null),
        getOfflineChaptersSet(currentBook.details.sourceId, currentBook.bookUrl).catch(() => new Set<string>()),
      ])

      const mergedSet = new Set<string>(localOfflineSet)
      if (cachedUrlsRes?.cachedChapterUrls) {
        for (const u of cachedUrlsRes.cachedChapterUrls) {
          mergedSet.add(u)
        }
      }
      setCachedChapterUrls(mergedSet)

      const item = shelf.find(s => s.sourceId === currentBook.details.sourceId && s.bookUrl === currentBook.bookUrl)
      if (item) {
        setInShelf(true)
        setCacheStatus(prev => {
          // If state changed to ready or failed, show notification
          if (prev.state === 'caching' && item.cacheState === 'ready') {
            toast.success(t('reader.cacheCompleteToast', { name: bookName, count: item.cachedChapters, defaultValue: `《${bookName}》离线缓存完成（共 ${item.cachedChapters} 章）` }))
          } else if (prev.state === 'caching' && item.cacheState === 'failed') {
            toast.warning(t('reader.cacheInterruptedToast', { name: bookName, error: item.cacheError || t('reader.someChaptersFailed', '部分章节未下载'), defaultValue: `《${bookName}》缓存中断：${item.cacheError || '部分章节未下载'}` }))
          }
          return {
            state: item.cacheState,
            cached: Math.max(item.cachedChapters, mergedSet.size),
            total: item.totalChapters || currentBook.chapters.length,
            error: item.cacheError,
          }
        })
      } else {
        setInShelf(false)
      }
    } catch {
      // ignore
    }
  }, [bookName, currentBook.bookUrl, currentBook.chapters.length, currentBook.details.sourceId, t])

  useEffect(() => {
    void syncCacheStatus()
  }, [syncCacheStatus])

  useEffect(() => {
    if (cacheStatus.state !== 'caching') return
    const timer = window.setInterval(syncCacheStatus, 1200)
    return () => window.clearInterval(timer)
  }, [cacheStatus.state, syncCacheStatus])

  useEffect(() => {
    const title = chapter?.title ? `${bookName} - ${chapter.title} | ${t('reader.serverTitle', '阅读服务器')}` : `${bookName} | ${t('reader.serverTitle', '阅读服务器')}`
    document.title = title
    return () => {
      document.title = t('reader.serverTitle', '阅读服务器')
    }
  }, [bookName, chapter?.title, t])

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

  const isCurrentChapterLoaded = loadedChapterUrl === chapter?.url && !loading

  const indexedCurrentChapter = useMemo(() => {
    if (!content || !isCurrentChapterLoaded) return { paragraphs: [], totalLength: 0 }
    return indexChapterParagraphs(content)
  }, [content, isCurrentChapterLoaded])

  const paragraphs = useMemo(() => {
    if (!content || !isCurrentChapterLoaded) return []
    return splitParagraphs(content)
  }, [content, isCurrentChapterLoaded])

  /**
   * 连续流的渲染清单：从 `head` 到 `tail` 逐章列出「渲染正文」或「精确等高占位」。
   */
  const scrollEntries = useMemo(() => {
    const total = currentBook.chapters.length
    if (total === 0 || scrollStream.tail < scrollStream.head) return []
    const entries: Array<{
      index: number
      title: string
      paragraphs: string[] | null
      height: number
      needsDivider: boolean
      isCurrent: boolean
    }> = []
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

  /** 当前章在流里的段落（TTS / 高亮 / 点选的唯一权威）。 */
  const liveScrollParagraphs = useMemo(() => {
    const inStream = scrollChapters.get(chapterIndex)
    return inStream ? inStream.paragraphs.map(p => p.text) : paragraphs
  }, [scrollChapters, chapterIndex, paragraphs])

  /** 流里最靠下的一章是否已加载就绪（或存在下一章内联失败卡）。 */
  const nextFailedChapterIndex = scrollChapterErrors.has(scrollStream.tail + 1) ? scrollStream.tail + 1 : null
  const scrollTailLoaded = useMemo(() => {
    const tail = scrollStream.tail
    if (tail < 0) return false
    return scrollChapters.has(tail) || scrollPlaceholders.has(tail)
  }, [scrollStream.tail, scrollChapters, scrollPlaceholders])

  // 排障采样（默认关闭）：把每次 render 的关键状态记进 window.__scrollDebug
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

  /** 同步把内存最新进度写入 `sessionStorage` 快照，保障任意时刻 F5 刷新零丢位。 */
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
  }, [currentBook])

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
  }, [currentBook.bookKind, currentBook.bookUrl, currentBook.details.sourceId, syncSnapshotNow])

  /**
   * 关页（`pagehide`）、切后台（`visibilitychange: hidden`）或返回书架时的零丢失同步直通刷新。
   */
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
  }, [currentBook.bookKind, currentBook.bookUrl, currentBook.details.sourceId, syncSnapshotNow])

  const ttsData: TtsChapterData = useMemo(() => {
    // 正文里的插图标签必须从朗读文本里剔除（否则 TTS 会念 `img src=…`）；
    // 只删标签、不删段落 ⇒ 段落下标不变，高亮仍按 index 对齐。
    return processChapterForTts(chapter?.title || '', stripIllustrations(paragraphs), settings.ttsFilterSymbols)
  }, [chapter?.title, paragraphs, settings.ttsFilterSymbols])

  const currentChunk = ttsData.chunks[currentChunkIndex] ?? null
  const activeParagraphIndex = currentChunk ? currentChunk.paragraphIndex : -1
  const activeSentenceText = currentChunk?.text || ''

  const getTtsEngine = useCallback((type: TtsEngineType): ITtsEngine => {
    if (type === 'webSpeech') {
      if (!webSpeechEngineRef.current) {
        webSpeechEngineRef.current = new WebSpeechEngine()
      }
      return webSpeechEngineRef.current
    }
    if (!httpAudioEngineRef.current) {
      httpAudioEngineRef.current = new HttpAudioTtsEngine()
    }
    return httpAudioEngineRef.current
  }, [])

  const stopAllEngines = useCallback(() => {
    webSpeechEngineRef.current?.stop()
    httpAudioEngineRef.current?.stop()
  }, [])

  const stopTts = useCallback(() => {
    stopAllEngines()
    setTtsPlayState('idle')
    setTtsActive(false)
  }, [stopAllEngines])

  const pauseTts = useCallback(() => {
    const engine = getTtsEngine(settings.ttsEngine)
    engine.pause()
    setTtsPlayState('paused')
  }, [getTtsEngine, settings.ttsEngine])

  const resumeTts = useCallback(() => {
    const engine = getTtsEngine(settings.ttsEngine)
    engine.resume()
    setTtsPlayState('playing')
  }, [getTtsEngine, settings.ttsEngine])

  /**
   * 取一章的正文：优先用预加载缓存，未命中才回源。
   *
   * 同一章的并发加载**共用一个 Promise**：快速来回滚动时窗口会反复重建，
   * 若每次都独立回源就会对同一章发多份重复请求（参考实现的 `isLoading` + `loadedChapters` 也是这个用意）。
   */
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

  /** 将某章原文写入 `scrollChapters` 段落字符索引表（幂等）。 */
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

  /** 换书（例如切换书源）时彻底重置流区间与高度缓存。 */
  const streamBookRef = useRef(currentBook.bookUrl)
  useEffect(() => {
    if (streamBookRef.current === currentBook.bookUrl) return
    streamBookRef.current = currentBook.bookUrl
    setScrollStream(initAnchorStream(chapterIndex, currentBook.chapters.length))
    setScrollChapters(new Map())
    setScrollPlaceholders(new Set())
    setScrollChapterErrors(new Map())
    scrollHeightsRef.current.clear()
    appendingTailRef.current = false
  }, [chapterIndex, currentBook.bookUrl, currentBook.chapters.length])

  /**
   * 当前章正文就绪后立即同步写入连续流，并按优先级后台静默预取：
   *   1. `active + 1 .. +2`（保障向下无缝连滚零等待）
   *   2. `tail + 1`
   *   3. `head - 1`（保障滚至顶部点击/下拉「加载上一章」时 0ms 即刻挂载）
   */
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

  /**
   * 向下无感追加下一章（仅向流尾追加，上方 DOM 与滚动位置零变动）。
   *
   * 背压保证：只有当前 `tail` 本身已加载入 DOM 且其底边进入 `shouldAppendDownstream` 预看窗口时才推进 1 章，
   * 绝不会级联把整本书几百章一次性甩进 DOM；若上游取正文失败，停在该章并展示内联可重试卡片。
   */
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
  }, [currentBook.chapters, loadChapterText, scrollChapterErrors, scrollChapters, scrollPlaceholders, scrollStream.tail, settings.pageMode, t, upsertScrollChapter])

  /**
   * 首章为超短序言/感言（高度不足一屏，尚未产生滚动条）或刚追加完一章仍未填满预看区时，
   * 在布局完成后自动检查一次是否需要继续向下接上下一章。
   */
  useEffect(() => {
    if (settings.pageMode !== 'scroll') return
    const raf = window.requestAnimationFrame(() => {
      maybeAppendDownstream()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [maybeAppendDownstream, scrollChapters, scrollStream.tail, settings.pageMode])

  /**
   * 已读远端章节的精确等高占位折叠与向上滑回同步展开（零 `scrollTo` 补偿）。
   */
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
  }, [chapterIndex, currentBook.chapters, loadChapterText, scrollChapters, scrollPlaceholders, scrollStream.head, scrollStream.tail, settings.pageMode, upsertScrollChapter])

  useLayoutEffect(() => {
    syncScrollPlaceholders()
  }, [syncScrollPlaceholders, illustrationLayoutTick])

  const showBoundaryNotice = useCallback((msg: string) => {
    setBoundaryMessage(msg)
    if (boundaryTimerRef.current !== null) window.clearTimeout(boundaryTimerRef.current)
    boundaryTimerRef.current = window.setTimeout(() => {
      boundaryTimerRef.current = null
      setBoundaryMessage('')
    }, 1400)
  }, [])

  /**
   * 流起点上方显式触发「加载上一章」（仅在点击顶部按钮、键盘激活或触屏顶部下拉松手时运行，
   * 此时手势已结束、无活跃惯性滚动，同帧精确修正 `scrollY` 露出上一章结尾衔接段）。
   */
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

  /** 显式前插后的单帧绘制前同步滚动锚定。 */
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

  /**
   * 排版度量或视口宽度变化（改字号、行高、版心宽度、横竖屏旋转、固定侧边目录开关）时：
   * 裁剪掉上方已失效的旧像素高度占位块，并按当前句子的字符锚点 `chapterPos` 同帧重对齐。
   */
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
    setBookmarkJumpTick(tick => tick + 1)
  }, [loading, scrollChapters, scrollPlaceholders, settings.pageMode])

  const typographySignature = `${settings.fontSize}|${settings.lineHeight}|${settings.letterSpacing}|${settings.paragraphSpacing}|${settings.contentPadding}|${settings.maxWidth}|${settings.font}|${settings.sidebarPinned}|${settings.columnMode}`
  const prevTypographyRef = useRef(typographySignature)
  const stagePaginationReanchor = useCallback(() => {
    const cur = currentRef.current
    if (!cur || cur.chapter.url !== chapter?.url || loading || targetInitialPageRef.current !== null || initialChapterPosRef.current !== null || initialPagePositionRef.current !== null) return
    initialChapterPosRef.current = cur.chapterPos
    initialPagePositionRef.current = cur.position
  }, [chapter?.url, loading])

  useLayoutEffect(() => {
    if (prevTypographyRef.current === typographySignature) return
    prevTypographyRef.current = typographySignature
    if (settings.pageMode === 'paginate') stagePaginationReanchor()
    else triggerReflowReanchor()
  }, [settings.pageMode, stagePaginationReanchor, triggerReflowReanchor, typographySignature])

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

  /**
   * `连续滚动 ⇄ 平移分页` 切换时继承当前精确字符锚点 `chapterPos`，杜绝切模式跳回章首或流顶。
   */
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
      scrollHeightsRef.current.clear()
      setScrollPlaceholders(new Set())
      setScrollStream(initAnchorStream(cur.chapter.index, currentBook.chapters.length))
    }
    setBookmarkJumpTick(tick => tick + 1)
  }, [currentBook.chapters.length, settings.pageMode])


  const playTtsChunk = useCallback((idx: number, mode: TtsSpeakMode = 'replace') => {
    if (!ttsData.chunks || ttsData.chunks.length === 0) return
    if (idx < 0) idx = 0
    if (idx >= ttsData.chunks.length) {
      // Reached end of current chapter
      if (sleepTimer === 'chapter') {
        toast.info(t('reader.chapterFinishedSleep', '已读完本章，睡眠定时已触发'))
        stopTts()
        return
      }
      if (settings.ttsAutoNextChapter && chapterIndex < currentBook.chapters.length - 1) {
        persist()
        autoPlayNextChapterRef.current = true
        const nextIdx = chapterIndex + 1
        if (settings.pageMode === 'scroll' && scrollChapters.has(nextIdx)) {
          // 连续滚动模式下若下一章已在流中就绪，不重置流也不清屏，平滑演进当前章并连播
          streamAdvanceRef.current = true
          const nextChapter = currentBook.chapters[nextIdx]
          if (nextChapter) {
            currentRef.current = { chapter: nextChapter, position: 0, chapterPos: 0 }
          }
          setChapterIndex(nextIdx)
        } else {
          changeChapter(nextIdx)
        }
        return
      }
      stopTts()
      return
    }

    setCurrentChunkIndex(idx)
    setTtsPlayState('playing')

    const chunk = ttsData.chunks[idx]
    const engine = getTtsEngine(settings.ttsEngine)

    engine.speak(
      chunk.text,
      settings,
      () => {
        const nextIdx = idx + 1
        if (sleepTimer === 'paragraph') {
          const nextChunk = ttsData.chunks[nextIdx]
          if (!nextChunk || nextChunk.paragraphIndex !== chunk.paragraphIndex) {
            toast.info(t('reader.paragraphFinishedSleep', '当前段落已读完，睡眠定时已触发'))
            stopTts()
            return
          }
        }
        playTtsChunkRef.current(nextIdx, 'continue')
      },
      (err) => {
        if (isPlayInterruptedError(err)) return
        toast.warning(err.message || t('reader.ttsInterrupted', '朗读中断'))
        setTtsPlayState('paused')
      },
      mode,
      { chunkId: `${chapterIndex}:${chunk.globalIndex}`, chapterIndex, paragraphIndex: chunk.paragraphIndex },
    )
    if (settings.ttsEngine !== 'webSpeech') {
      const httpEngine = engine as HttpAudioTtsEngine
      for (let lookahead = 1; lookahead <= 5; lookahead++) {
        const nextIdx = idx + lookahead
        if (nextIdx < ttsData.chunks.length) {
          const nextChunk = ttsData.chunks[nextIdx]
          void httpEngine.prefetch(
            nextChunk.text,
            settings,
            { chunkId: `${chapterIndex}:${nextChunk.globalIndex}`, chapterIndex, paragraphIndex: nextChunk.paragraphIndex },
          )
        }
      }
    }
    if (settings.ttsAutoNextChapter && idx >= ttsData.chunks.length - 5) {
      preloadNextChapter(chapterIndex)
    }
  }, [ttsData, sleepTimer, settings, chapterIndex, currentBook.chapters.length, persist, stopTts, getTtsEngine, preloadNextChapter])

  playTtsChunkRef.current = playTtsChunk

  const getInitialTtsChunkIndex = useCallback((): number => {
    if (!ttsData.chunks || ttsData.chunks.length === 0) return 0

    const viewport = settings.pageMode === 'paginate' ? viewportRef.current : scrollWindowRef.current
    if (!viewport) return 0
    const viewportBounds: ViewportBounds = viewport.getBoundingClientRect()

    // 1. 仅在当前激活章节的容器内拾取标题与段落（避免连续流多章共存时误命中流首章 h1）
    const activeContainer: ParentNode | null = settings.pageMode === 'paginate'
      ? bodyRef.current
      : (scrollSectionRefs.current.get(chapterIndex)
        ?? document.querySelector<HTMLElement>(`.reading-scroll-window > .reading-content[data-chapter-index="${chapterIndex}"]`))

    const h1El = activeContainer?.querySelector('h1') as HTMLElement | null

    if (h1El) {
      const h1Rect = h1El.getBoundingClientRect()
      const isH1FullyVisible =
        h1Rect.top >= viewportBounds.top - 2 &&
        h1Rect.bottom <= viewportBounds.bottom + 2 &&
        h1Rect.left >= viewportBounds.left - 2 &&
        h1Rect.right <= viewportBounds.right + 2
      if (isH1FullyVisible) {
        const titleChunk = ttsData.chunks.find(c => c.paragraphIndex === -1)
        if (titleChunk) return titleChunk.globalIndex
      }
    }

    // 2. Query all paragraph elements with data-paragraph-index inside active chapter
    const paragraphEls = activeContainer
      ? Array.from(activeContainer.querySelectorAll<HTMLElement>('[data-paragraph-index]'))
      : []

    if (paragraphEls.length === 0) return 0

    const paragraphItems = paragraphEls.map(el => {
      const pIdx = parseInt(el.getAttribute('data-paragraph-index') || '0', 10)
      const r = el.getBoundingClientRect()
      return {
        index: pIdx,
        rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
      }
    })

    const targetPIndex = findFirstFullyVisibleParagraphIndex(paragraphItems, viewportBounds)

    const targetChunk = ttsData.chunks.find(c => c.paragraphIndex === targetPIndex)
    return targetChunk ? targetChunk.globalIndex : 0
  }, [chapterIndex, ttsData.chunks, settings.pageMode])

  const toggleTts = useCallback(() => {
    if (!ttsActive) {
      if (typeof navigator !== 'undefined' && !navigator.onLine && settings.ttsEngine !== 'webSpeech') {
        setOfflineTtsConfirmOpen(true)
        return
      }
      setTtsActive(true)
      const startIdx = getInitialTtsChunkIndex()
      playTtsChunk(startIdx)
    } else if (ttsPlayState === 'playing') {
      pauseTts()
    } else if (ttsPlayState === 'paused') {
      resumeTts()
    } else {
      playTtsChunk(currentChunkIndex)
    }
  }, [ttsActive, ttsPlayState, playTtsChunk, currentChunkIndex, pauseTts, resumeTts, getInitialTtsChunkIndex, settings.ttsEngine])

  const handleParagraphClick = useCallback((pIdx: number) => {
    // Only jump to paragraph if TTS is already active; don't auto-start reading on arbitrary clicks
    if (!ttsActive) return
    const targetChunk = ttsData.chunks.find(c => c.paragraphIndex === pIdx)
    if (targetChunk) {
      playTtsChunk(targetChunk.globalIndex)
    }
  }, [ttsData.chunks, ttsActive, playTtsChunk])

  const handlePrevChunk = useCallback(() => {
    const prevIdx = Math.max(0, currentChunkIndex - 1)
    playTtsChunk(prevIdx)
  }, [currentChunkIndex, playTtsChunk])

  const handleNextChunk = useCallback(() => {
    const nextIdx = Math.min(ttsData.chunks.length - 1, currentChunkIndex + 1)
    playTtsChunk(nextIdx)
  }, [currentChunkIndex, ttsData.chunks.length, playTtsChunk])

  const handlePrevChapterTts = useCallback(() => {
    if (chapterIndex > 0) {
      persist()
      autoPlayNextChapterRef.current = true
      changeChapter(chapterIndex - 1)
    }
  }, [chapterIndex, persist])

  const handleNextChapterTts = useCallback(() => {
    if (chapterIndex < currentBook.chapters.length - 1) {
      persist()
      autoPlayNextChapterRef.current = true
      changeChapter(chapterIndex + 1)
    }
  }, [chapterIndex, currentBook.chapters.length, persist])

  /**
   * 段落渲染：**文字 + 插图**。
   *
   * 正文里的插图是服务端保留的 `<img src="上游地址">`（独占一行）。这里把它重写成
   * **本站代理地址**后渲染成可点击的图片块（点开 = 灯箱），并把该行剩下的文字按原有
   * TTS 高亮规则渲染 —— 一行里"文字 + 图 + 文字"都能正确显示，且段落下标不变。
   *
   * @param chapterUrl 该段落**所属章节**的地址（滚动流的相邻章也要用它们自己的地址，
   *   否则代理会把图挂到错误的章节上、序号与落盘目录全错）
   */
  const renderParagraphLine = (rawLine: string, chapterUrl: string, chapterIndexForLine: number, pIndex: number, highlight = true) => {
    const segments = splitIllustrationSegments(rawLine)
    if (segments.length === 0) {
      // 没有插图 ⇒ 完全走原来的纯文本（含 TTS 高亮）路径，零行为变化
      return renderTextWithHighlight(rawLine, pIndex, highlight)
    }
    const context: IllustrationContext = {
      sourceId: currentBook.details.sourceId,
      bookUrl: currentBook.bookUrl,
      chapterUrl,
      chapterIndex: chapterIndexForLine,
    }
    return segments.map((segment, segmentIndex) => {
      if (segment.kind === 'image') {
        return (
          <InlineIllustration
            key={`illustration-${segmentIndex}-${segment.src}`}
            context={context}
            upstreamUrl={segment.src}
            alt={segment.alt}
            openLabel={t('reader.viewIllustration', '查看插图')}
            failedLabel={t('reader.illustrationFailed', '插图加载失败')}
            onOpen={(src, alt) => setIllustrationLightbox({ src, alt })}
            onSettled={() => setIllustrationLayoutTick(tick => tick + 1)}
          />
        )
      }
      return <React.Fragment key={`text-${segmentIndex}`}>{renderTextWithHighlight(segment.text, pIndex, highlight)}</React.Fragment>
    })
  }

  /** 纯文本段落（TTS 朗读中高亮当前句）。 */
  const renderTextWithHighlight = (rawLine: string, pIndex: number, highlight = true) => {
    if (!highlight || !ttsActive || activeParagraphIndex !== pIndex || !currentChunk) {
      return rawLine
    }
    const sentenceText = currentChunk.text
    const sIdx = rawLine.indexOf(sentenceText)
    if (sIdx >= 0) {
      const before = rawLine.slice(0, sIdx)
      const after = rawLine.slice(sIdx + sentenceText.length)
      return <>
        {before}
        <span className="tts-active-sentence">{sentenceText}</span>
        {after}
      </>
    }
    return rawLine
  }

  const changeChapter = useCallback((nextIndex: number, targetPage: 'first' | 'last' | 'auto' = 'auto') => {
    if (nextIndex < 0 || nextIndex >= currentBook.chapters.length || nextIndex === chapterIndex) {
      if (nextIndex < 0 || nextIndex >= currentBook.chapters.length) {
        showBoundaryNotice(nextIndex < 0 ? t('reader.firstChapter', '已是第一章') : t('reader.lastChapter', '已是最后一章'))
      }
      return
    }
    persist()
    if (!autoPlayNextChapterRef.current) {
      stopTts()
    } else if (settings.ttsEngine === 'webSpeech') {
      stopAllEngines()
    }
    targetInitialPageRef.current = targetPage === 'auto' ? null : targetPage
    initialChapterPosRef.current = targetPage === 'first' ? 0 : null
    // 显式跳章严格重置连续流为目标单章锚点起点，杜绝跨大跨度跳章时在中间挂载数百章空骨架
    scrollHeightsRef.current.clear()
    appendingTailRef.current = false
    setScrollPlaceholders(new Set())
    setScrollChapterErrors(new Map())
    setScrollStream(initAnchorStream(nextIndex, currentBook.chapters.length))
    setLoadedChapterUrl('')
    setContent('')
    setLoading(true)
    setChapterIndex(nextIndex)
    setActiveDrawer(null)
  }, [chapterIndex, currentBook.chapters.length, persist, settings.ttsEngine, showBoundaryNotice, stopTts, stopAllEngines, t])

  /**
   * 在**当前阅读位置**加一条书签。
   *
   * 落点用「当前章内比例 × 本章正文字符数」换算成**章内字符偏移**（开源阅读的 `chapterPos` 语义），
   * 这样同一条书签既能被手机端的 `bookmark.json` 认，也能在别的端按比例跳回来；
   * 摘要取书签位置起的一小段原文（对应备份里的 `bookText`）。
   */
  const addBookmarkHere = useCallback(async (): Promise<BookmarkRecord | null> => {
    if (!chapter || loading || !content) {
      toast.warning(t('reader.bookmarkNeedsContent', '正文还没加载完，稍后再加书签'))
      return null
    }
    const current = currentRef.current
    // `current` 只在正文章节上可信；换章瞬间它可能还是上一章 ⇒ 章节下标以 `chapter` 为准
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
  }, [bookName, chapter, content, currentBook.details.author, loading, t])

  /**
   * 跳到某条书签。
   *
   * 目标章按「章名优先、下标兜底」解析——换源或目录重排之后书签里的序号会漂，
   * 与换源用的是同一套匹配（`matchBestChapter`）。
   *
   * - 目标就是当前章：正文已在手里，直接按比例换算落点，再让对齐 effect 跑一遍；
   * - 目标是别的章：把字符偏移挂到 `pendingBookmarkJumpRef`，
   *   `applyContent` 拿到那一章正文后按真实长度换算，再交给既有的恢复/对齐通道。
   */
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
        setBookmarkJumpTick(tick => tick + 1)
      } else {
        // 本章正文还在路上：偏移交给 applyContent，等正文到手那一刻换算
        pendingBookmarkJumpRef.current = { chapterIndex: target, chapterPos: bookmark.chapterPos }
      }
      return
    }
    pendingBookmarkJumpRef.current = { chapterIndex: target, chapterPos: bookmark.chapterPos }
    changeChapter(target, 'auto')
  }, [changeChapter, chapterIndex, content, currentBook.chapters])

  // 本地导入书（`loc_book` / `local://`）：正文就在服务端本地库里，没有"下载/缓存"这一步。
  // 用户要求（issue #66）：「本地书根本不要有清除缓存的按钮」「缓存按钮也不该有」——
  // 因此目录抽屉里的**整个缓存区**（后 50/100 章、全本、自定义范围、下载到本设备）对它不渲染。
  const localBook = isLocalBook({ sourceId: currentBook.details.sourceId, bookUrl: currentBook.bookUrl })

  /** 刷新当前章节：绕过服务端正文缓存强制回源，成功后更新当前阅读内容与本地预载。 */
  const refreshCurrentChapter = async () => {
    if (!chapter || refreshingChapter) return
    setRefreshingChapter(true)
    try {
      const result = await api.content(currentBook.details.sourceId, chapter.url, currentBook.bookUrl, undefined, true)
      if (result?.content) {
        preloadedContentRef.current.set(chapter.url, result.content)
        setContent(result.content)
        setLoadedChapterUrl(chapter.url)
        toast.success(t('reader.refreshChapterDone', '当前章节已刷新'))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('reader.refreshChapterFailed', '刷新章节失败'))
    } finally {
      setRefreshingChapter(false)
    }
  }

  const toggleShelf = async () => {
    if (inShelf) {
      const ok = await confirmDialog({
        message: t('shelf.removeFromShelfConfirm', { name: bookName, defaultValue: `移出“${bookName}”将清除书架、阅读进度和缓存封面，确定继续吗？` }),
        tone: 'danger',
      })
      if (!ok) return
      await api.removeFromBookshelf(currentBook.details.sourceId, currentBook.bookUrl)
      setInShelf(false)
      toast.info(t('reader.removedFromShelfToast', { name: bookName, defaultValue: `《${bookName}》已移出书架` }))
      return
    }
    const fallbackCover = currentBook.details.coverUrl || currentBook.details.alternateSources?.find(s => s.coverUrl?.trim())?.coverUrl?.trim()
    await api.addToBookshelf({
      sourceId: currentBook.details.sourceId,
      bookUrl: currentBook.bookUrl,
      name: bookName,
      author: currentBook.details.author,
      tocUrl: currentBook.details.tocUrl,
      coverUrl: fallbackCover || undefined,
      alternateSources: currentBook.details.alternateSources,
      intro: currentBook.details.intro,
    })
    setInShelf(true)
    toast.success(t('reader.addedToShelfToast', { name: bookName, defaultValue: `《${bookName}》已加入书架` }))
  }

  const handleCacheBook = async () => {
    await handleCacheRange('all')
  }

  const handleCacheRange = async (mode: 'next50' | 'next100' | 'all' | 'custom', start?: number, end?: number) => {
    setRequestingRange(mode)
    let s = chapterIndex
    let count: number | undefined
    let e: number | undefined

    if (mode === 'next50') {
      count = 50
    } else if (mode === 'next100') {
      count = 100
    } else if (mode === 'all') {
      s = 0
      count = undefined
    } else if (mode === 'custom') {
      s = Math.max(0, (start ?? 1) - 1)
      e = Math.max(s, (end ?? currentBook.chapters.length) - 1)
      count = undefined
    }

    try {
      await api.cacheBookshelfRange({
        sourceId: currentBook.details.sourceId,
        bookUrl: currentBook.bookUrl,
        startIndex: s,
        endIndex: e,
        count,
      })
      toast.success(
        mode === 'all'
          ? t('shelf.addedToCacheQueueAll', '已加入全本离线缓存队列')
          : mode === 'next50'
          ? t('shelf.startedCacheNext50', '已开始缓存后续 50 章')
          : mode === 'next100'
          ? t('shelf.startedCacheNext100', '已开始缓存后续 100 章')
          : t('shelf.startedCacheRange', { start: s + 1, end: (e ?? 0) + 1, defaultValue: `已开始缓存第 ${s + 1} ~ ${(e ?? 0) + 1} 章` })
      )
      setCacheStatus(prev => ({ ...prev, state: 'caching', error: undefined }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.cannotStartCache', '发起缓存失败'))
    } finally {
      setRequestingRange(null)
    }
  }

  const handleSyncToLocal = async (rangeChapters?: Chapter[]) => {
    const targetChapters = rangeChapters || currentBook.chapters.slice(chapterIndex, chapterIndex + 50)
    localSyncAbortRef.current?.abort()
    const controller = new AbortController()
    localSyncAbortRef.current = controller

    setLocalSyncing(true)
    setLocalSyncProgress({ current: 0, total: targetChapters.length })

    try {
      const res = await downloadChaptersToOffline(
        currentBook.details.sourceId,
        currentBook.bookUrl,
        targetChapters,
        async (chUrl) => {
          return api.content(currentBook.details.sourceId, chUrl, currentBook.bookUrl, controller.signal)
        },
        (comp, tot) => {
          setLocalSyncProgress({ current: comp, total: tot })
        },
        controller.signal
      )
      if (!controller.signal.aborted) {
        toast.success(t('reader.offlineSyncSuccess', { success: res.successful, skipped: targetChapters.length - res.failed - res.successful, defaultValue: `离线同步完成：成功 ${res.successful} 章，跳过/已缓存 ${targetChapters.length - res.failed - res.successful} 章` }))
        const offlineSet = await getOfflineChaptersSet(currentBook.details.sourceId, currentBook.bookUrl)
        setCachedChapterUrls(offlineSet)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        toast.error(t('reader.offlineSyncInterrupted', '离线同步中断'))
      }
    } finally {
      if (!controller.signal.aborted) {
        setLocalSyncing(false)
      }
    }
  }

  const handleCancelCache = async () => {
    try {
      await api.cancelBookCache(currentBook.details.sourceId, currentBook.bookUrl)
      setCacheStatus(prev => ({ ...prev, state: 'failed', error: t('reader.cancelledCache', '已取消缓存') }))
      toast.info(t('reader.cancelledCacheToast', { name: bookName, defaultValue: `已取消《${bookName}》的离线缓存` }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('reader.cancelCacheFailed', '无法取消缓存'))
    }
  }

  /**
   * 换源：换源弹窗选定新源后的落地。
   *
   * 编排本身（重新解析新源详情 → 封面/书名/作者回退 → 写回书架）已抽到共享模块
   * `switchBookSource`，这里只做**小说自己的那部分**：把新的 `OpenBook` 灌进阅读器状态、
   * 把落点下标同步给分页/滚动流、清预加载缓存、更新 sessionStorage。
   *
   * 保留这段本地逻辑（而不是把阅读器状态机也搬进共享模块）是刻意的：三端阅读器的
   * 状态结构差异很大，硬抽只会得到一堆回调参数。
   */
  const handleSwitchSource = async (chosen: { result: SearchResult; chapters: Chapter[]; targetChapterIndex: number }) => {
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

    setCurrentBook(newOpenBook)
    setChapterIndex(chosen.targetChapterIndex)
    preloadedContentRef.current.clear()
    // 0 章不写快照：恢复时会被 `isRestorableReaderSnapshot` 拒绝，但留着坏快照没有意义。
    if (newOpenBook.chapters.length > 0) {
      writeReaderSnapshot({ book: newOpenBook, index: chosen.targetChapterIndex })
    }
  }

  // Load chapter content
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
      upsertScrollChapter(chapter.index, nextContent)

      if (seamlessShift) {
        // 连续流自然滚过章界：保留滚动采样器维护的实时位置，不触发任何重定位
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
        // 旧版纯比例记录兼容（无 chapterPos）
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
  }, [chapter, currentBook.bookUrl, currentBook.details.sourceId, currentBook.progress?.chapterPos, currentBook.progress?.scrollPosition, startIndex, t, upsertScrollChapter])

  /**
   * 连续滚动模式单次同步恢复/跳转落位（零 120 帧 rAF 抢锁循环）：
   * 由于开书与显式跳章均将流起点干净锚定在目标单章（`head = chapterIndex`），
   * 目标章上方不存在任何未测骨架块，正文入 DOM 后单次 `useLayoutEffect` 即可精准定位到目标字符行。
   */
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

    // 若目标落点贴近本章末尾、且下一章尚未向下接上导致当前文档总高暂时钳制了 scrollY，
    // 保留一次恢复目标待下一章立刻接上后补齐最后半屏；否则立即清空恢复目标，绝不与用户手势争抢滚动条。
    const clampedByUnappendedNext =
      scrollport.scrollTop + 4 < targetScroll &&
      chapterIndex < currentBook.chapters.length - 1 &&
      scrollStream.tail <= chapterIndex
    if (!clampedByUnappendedNext) {
      targetInitialPageRef.current = null
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
    }
  }, [bookmarkJumpTick, chapterIndex, content, loading, scrollStream, settings.pageMode])

  // Pagination measurement
  const measurePagination = useCallback(() => {
    const viewport = viewportRef.current
    const body = bodyRef.current
    if (!viewport || !body) return
    const w = viewport.clientWidth
    if (w <= 0) return
    if (loading || !content) return

    const totalScrollWidth = body.scrollWidth
    const layout = calculatePaginationLayout({
      viewportWidth: w,
      totalScrollWidth,
      columnGap,
      columnMode: settings.columnMode,
    })

    setColumnWidth(layout.columnWidth)
    setStride(layout.stride)
    setIsDoubleColumn(layout.isDoubleColumn)
    setPageCount(layout.pageCount)

    const startChapterTurnIn = () => {
      if (!chapterTurnPendingRef.current) return
      chapterTurnPendingRef.current = false
      setChapterTurn('in')
    }

    if (targetInitialPageRef.current === 'last') {
      targetInitialPageRef.current = null
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
      setPageIndex(layout.pageCount - 1)
      startChapterTurnIn()
    } else if (targetInitialPageRef.current === 'first') {
      targetInitialPageRef.current = null
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
      setPageIndex(0)
      startChapterTurnIn()
    } else if (initialChapterPosRef.current !== null && initialChapterPosRef.current > 0) {
      const charPos = initialChapterPosRef.current
      initialChapterPosRef.current = null
      initialPagePositionRef.current = null
      const indexed = indexChapterParagraphs(content)
      const { paragraphIndex } = locateParagraphByCharPos(indexed.paragraphs, charPos)
      const pEl = body.querySelector<HTMLElement>(`[data-paragraph-index="${paragraphIndex}"]`)
      if (pEl && layout.stride > 0) {
        const target = Math.min(layout.pageCount - 1, Math.max(0, Math.floor(pEl.offsetLeft / layout.stride)))
        setPageIndex(target)
      } else {
        const ratio = indexed.totalLength > 0 ? clampScrollPosition(charPos / indexed.totalLength) : 0
        setPageIndex(Math.min(layout.pageCount - 1, Math.max(0, Math.round(ratio * (layout.pageCount - 1)))))
      }
    } else if (initialPagePositionRef.current !== null) {
      const pos = initialPagePositionRef.current
      initialPagePositionRef.current = null
      initialChapterPosRef.current = null
      const target = Math.min(layout.pageCount - 1, Math.max(0, Math.round(pos * (layout.pageCount - 1))))
      setPageIndex(target)
    } else {
      setPageIndex(curr => Math.min(curr, layout.pageCount - 1))
    }
  }, [columnGap, content, loading, settings.columnMode])

  useLayoutEffect(() => {
    if (settings.pageMode !== 'paginate') return
    if (loading || !content) return
    measurePagination()
    const viewport = viewportRef.current
    if (!viewport) return
    const observer = new ResizeObserver(() => measurePagination())
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [
    settings.pageMode,
    content,
    loading,
    settings.fontSize,
    settings.lineHeight,
    settings.letterSpacing,
    settings.paragraphSpacing,
    settings.contentPadding,
    settings.maxWidth,
    settings.columnMode,
    settings.sidebarPinned,
    settings.font,
    measurePagination,
    bookmarkJumpTick,
  ])

  // With font-display: swap the first measurement can use fallback glyphs.
  // Measure again when the chosen face replaces them, against the reader's current anchor.
  useLayoutEffect(() => {
    if (!document.fonts || loading || !content) return
    const family = getReaderFontFamily(settings.font).split(',')[0].trim().replace(/^["']|["']$/g, '')
    const handleFontLoad = (event: FontFaceSetLoadEvent) => {
      if (!event.fontfaces.some(face => face.family.replace(/^["']|["']$/g, '') === family)) return
      if (settings.pageMode === 'paginate') {
        stagePaginationReanchor()
        measurePagination()
      } else {
        triggerReflowReanchor()
      }
    }
    document.fonts.addEventListener('loadingdone', handleFontLoad)
    return () => document.fonts.removeEventListener('loadingdone', handleFontLoad)
  }, [content, loading, measurePagination, settings.font, settings.pageMode, stagePaginationReanchor, triggerReflowReanchor])

  /**
   * 跨章过渡的兜底解除。
   *
   * 正常情况下由 `measurePagination` 推进到「滑入」、再由动画 `animationend` 收尾。
   * 但**新章内容取失败**（报错、超时）时排版永远不会发生，过渡会一直停在 `pending`，
   * 而 `pending` 期间轨道是「不带动画」的 —— 结果是从此每次翻页都不再有过渡。
   * 因此必须有一条不依赖内容成功的退路。
   */
  useEffect(() => {
    if (chapterTurn !== 'pending') return
    const timer = window.setTimeout(() => {
      chapterTurnPendingRef.current = false
      setChapterTurn(null)
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [chapterTurn])

  /**
   * 章末翻页时开启方向性过渡。
   *
   * 只置 `pending`：真正的滑入要等新章内容测量完成（见 [measurePagination]），
   * 否则动画滑进来的还是旧章那一屏。
   */
  const beginChapterTurn = useCallback((direction: ChapterTurnDirection) => {
    chapterTurnPendingRef.current = true
    setChapterTurnDirection(direction)
    setChapterTurn('pending')
  }, [])

  const goNextPage = useCallback(() => {
    if (pageIndex < pageCount - 1) {
      setPageIndex(p => p + 1)
    } else {
      // 章末向后翻：新章从右侧滑入（接着往下翻），而不是让轨道倒退回第一页
      if (chapterIndex < currentBook.chapters.length - 1) beginChapterTurn('next')
      changeChapter(chapterIndex + 1, 'first')
    }
  }, [beginChapterTurn, chapterIndex, changeChapter, currentBook.chapters.length, pageCount, pageIndex])

  const goPrevPage = useCallback(() => {
    if (pageIndex > 0) {
      setPageIndex(p => p - 1)
    } else {
      // 章首向前翻：新章从左侧滑入（与手势同向）
      if (chapterIndex > 0) beginChapterTurn('prev')
      changeChapter(chapterIndex - 1, 'last')
    }
  }, [beginChapterTurn, chapterIndex, changeChapter, pageIndex])

  // Sync scroll / page progress
  /**
  /**
   * 连续流里「当前章」自然演进到 `nextIndex`。
   *
   * 与旧的窗口平移最大的区别：**什么都不用动**。
   * 那一章的正文早就在文档里，视口只是滚到了它那里；这里只更新权威状态
   *（进度、标题、TTS 的当前章）。既没有 DOM 结构变化，也没有滚动补偿 ——
   * 因此不存在「章界那一帧」的任何风险。
   */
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
  }, [currentBook.chapters, settings.ttsEngine, stopAllEngines, stopTts])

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

        // 1. 先按阅读基准线确定当前激活章节（包含已折叠占位与已渲染区块，确保上下滑动切换单调准确）
        const slots: Array<{ index: number; top: number }> = []
        for (let idx = scrollStream.head; idx <= scrollStream.tail; idx++) {
          const el = scrollSectionRefs.current.get(idx)
          if (!el || !el.isConnected) continue
          slots.push({ index: idx, top: el.getBoundingClientRect().top })
        }

        const atTop = chapterIndexAtViewportTop(slots, viewportTopThreshold)
        if (atTop !== null && atTop !== currentRef.current.chapter.index) {
          // 只有滚动方向与章节变化方向一致时才更新当前章（scrollDelta === 0 的纯布局位移不算逆向）
          const movingBackward = atTop < currentRef.current.chapter.index
          const wrongDirection = (movingBackward && scrollDelta > 0) || (!movingBackward && scrollDelta < 0)
          if (!wrongDirection) advanceStreamChapter(atTop)
        }

        // 2. 在最新激活章节自身区块内采样双轨精确锚点（chapterPos + 校准后的 scrollPosition），杜绝跨章残留上一章 0.99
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

        // 3. 检查流尾背压追加与远端已读等高占位折叠（全程零 scrollTo 干预原生惯性）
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
  ])

  /**
   * 全生命周期零丢失持久化与切回前台跨端最新进度检测（覆盖 scroll 与 paginate 两种模式）：
   * - `visibilitychange: hidden` / `pagehide` / 组件卸载：立即同步写快照并发送 `keepalive: true` 直通请求；
   * - `visibilitychange: visible` / `focus`（带 15s 冷却）：静默查询服务端与 WebDAV 合并进度，
   *   若检测到其他设备推进到了更新位置，浮现轻量非侵入式接力提示条。
   */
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
      // 后台恢复检测失败一律静默，绝不打扰阅读
    }
  }, [currentBook.bookKind, currentBook.bookUrl, currentBook.chapters, currentBook.details.sourceId])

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

  useEffect(() => {
    if (!chapter) return
    const current = currentRef.current
    if (current?.chapter.index === chapter.index) return
    currentRef.current = { chapter, position: 0, chapterPos: 0 }
    syncSnapshotNow()
  }, [chapter, syncSnapshotNow])

  useEffect(() => {
    if (settings.pageMode !== 'paginate') return
    const position = pageCount > 1 ? pageIndex / (pageCount - 1) : 0
    const current = currentRef.current
    if (current && chapter) {
      current.position = position
      if (pageIndex === 0) {
        current.chapterPos = 0
      } else if (viewportRef.current && bodyRef.current && indexedCurrentChapter.paragraphs.length > 0) {
        const vRect = viewportRef.current.getBoundingClientRect()
        const pEls = Array.from(bodyRef.current.querySelectorAll<HTMLElement>('[data-paragraph-index]'))
        const pItems = pEls.map(el => {
          const idx = parseInt(el.getAttribute('data-paragraph-index') || '0', 10)
          const r = el.getBoundingClientRect()
          return { index: idx, rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right } }
        })
        const firstIdx = findFirstFullyVisibleParagraphIndex(pItems, {
          top: vRect.top,
          bottom: vRect.bottom,
          left: vRect.left,
          right: vRect.right,
        })
        const hitPara = indexedCurrentChapter.paragraphs[firstIdx]
        if (hitPara) current.chapterPos = hitPara.charStart
      }
      scheduleSnapshotSync()
      if (position >= 0.7) {
        preloadNextChapter(chapter.index)
      } else if (position <= 0.3) {
        preloadPrevChapter(chapter.index)
      }
      if (timerRef.current === null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          persist()
        }, 1200)
      }
    }
  }, [chapter, indexedCurrentChapter.paragraphs, pageCount, pageIndex, persist, preloadNextChapter, preloadPrevChapter, scheduleSnapshotSync, settings.pageMode])

  // Stop TTS on unmount
  useEffect(() => () => {
    stopAllEngines()
  }, [stopAllEngines])

  // Chapter content load effect for auto continuous next chapter
  useEffect(() => {
    if (!content || loading || loadedChapterUrl !== chapter?.url) return
    if (autoPlayNextChapterRef.current) {
      autoPlayNextChapterRef.current = false
      setTtsActive(true)
      playTtsChunkRef.current(0, 'continue')
    }
  }, [content, loading, loadedChapterUrl, chapter?.url])

  // Sleep Timer countdown effect
  useEffect(() => {
    if (sleepTimer === 'off' || sleepTimer === 'chapter' || sleepTimer === 'paragraph') {
      setRemainingSeconds(null)
      return
    }
    const totalSecs = parseInt(sleepTimer, 10) * 60
    setRemainingSeconds(totalSecs)
    const timer = window.setInterval(() => {
      setRemainingSeconds(prev => {
        if (prev === null || prev <= 1) {
          window.clearInterval(timer)
          toast.info(t('reader.sleepTimerEnded', '睡眠定时时间到，已停止朗读'))
          stopTts()
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [sleepTimer, stopTts, t])

  // MediaSession API integration
  useEffect(() => {
    if (!('mediaSession' in navigator) || !ttsActive) return
    try {
      const artworkSrc = imageCandidates(currentBook.details.coverUrl)[0]
      navigator.mediaSession.metadata = new MediaMetadata({
        title: chapter?.title || t('reader.listen', '正文朗读'),
        artist: currentBook.details.author || currentBook.details.name,
        album: bookName,
        artwork: artworkSrc ? [{ src: artworkSrc }] : undefined,
      })
      navigator.mediaSession.playbackState = ttsPlayState === 'playing' ? 'playing' : 'paused'

      navigator.mediaSession.setActionHandler('play', () => resumeTts())
      navigator.mediaSession.setActionHandler('pause', () => pauseTts())
      navigator.mediaSession.setActionHandler('previoustrack', () => handlePrevChunk())
      navigator.mediaSession.setActionHandler('nexttrack', () => handleNextChunk())
    } catch {
      // Ignore mediaSession errors
    }
  }, [ttsActive, ttsPlayState, chapter?.title, bookName, currentBook.details.author, currentBook.details.coverUrl, resumeTts, pauseTts, handlePrevChunk, handleNextChunk])

  // Wake Lock API integration
  useEffect(() => {
    if (!('wakeLock' in navigator)) return
    if (ttsActive && ttsPlayState === 'playing') {
      navigator.wakeLock.request('screen').then(lock => {
        wakeLockRef.current = lock
      }).catch(() => undefined)
    } else {
      wakeLockRef.current?.release().catch(() => undefined)
      wakeLockRef.current = null
    }
    return () => {
      wakeLockRef.current?.release().catch(() => undefined)
      wakeLockRef.current = null
    }
  }, [ttsActive, ttsPlayState])

  // Auto-scroll / highlight follower effect
  useEffect(() => {
    if (!ttsActive || activeParagraphIndex < 0) return

    if (settings.pageMode === 'scroll') {
      const sectionEl = scrollSectionRefs.current.get(chapterIndex)
        ?? document.querySelector(`.reading-scroll-window > .reading-content[data-chapter-index="${chapterIndex}"]`)
      const el = sectionEl?.querySelector(`[data-paragraph-index="${activeParagraphIndex}"]`)
      const scrollport = scrollWindowRef.current
      if (el && scrollport) {
        const rect = el.getBoundingClientRect()
        const offset = rect.top - scrollport.getBoundingClientRect().top
        scrollport.scrollBy({ top: offset - Math.max(0, (scrollport.clientHeight - rect.height) / 2), behavior: 'smooth' })
      }
    } else if (settings.pageMode === 'paginate') {
      const el = bodyRef.current?.querySelector(`[data-paragraph-index="${activeParagraphIndex}"]`) as HTMLElement | null
      if (el && stride > 0) {
        const targetPage = Math.min(pageCount - 1, Math.max(0, Math.floor(el.offsetLeft / stride)))
        setPageIndex(targetPage)
      }
    }
  }, [activeParagraphIndex, ttsActive, settings.pageMode, stride, pageCount])

  useEffect(() => () => { if (boundaryTimerRef.current !== null) window.clearTimeout(boundaryTimerRef.current) }, [])

  /**
   * 插图灯箱的 Esc 关闭（**捕获阶段**监听）。
   *
   * 为什么单独一条：下面的通用键盘处理会在焦点位于 `button` 上时直接 return，
   * 而"点开插图"恰好把焦点留在了插图按钮上 ⇒ Esc 会失效。
   */
  useEffect(() => {
    if (!illustrationLightbox) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setIllustrationLightbox(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [illustrationLightbox])

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.defaultPrevented || moreDialogRef.current?.open || showSourceSwitch || showBookmarks || showContentSearch || showTtsSettings || showReplaceRules || offlineStatsModal || offlineTtsConfirmOpen || illustrationLightbox) return
      if (activeDrawer) {
        if (event.key === 'Escape') {
          event.preventDefault()
          setActiveDrawer(null)
        }
        return
      }
      if (target?.closest('input, textarea, select, button, summary') || window.getSelection()?.toString()) return
      if (settings.pageMode === 'paginate') {
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault()
          goPrevPage()
        } else if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
          event.preventDefault()
          goNextPage()
        }
      } else {
        if (event.key === 'ArrowLeft') { event.preventDefault(); changeChapter(chapterIndex - 1, 'last') }
        if (event.key === 'ArrowRight') { event.preventDefault(); changeChapter(chapterIndex + 1, 'first') }
        const scrollport = scrollWindowRef.current
        if (!scrollport) return
        if (event.key === 'PageDown' || event.key === ' ') {
          event.preventDefault()
          if (isAtBottomBoundary(scrollport.scrollTop, scrollport.scrollHeight, scrollport.clientHeight)) {
            if (scrollStream.tail < currentBook.chapters.length - 1) {
              maybeAppendDownstream(scrollStream.tail + 1)
            } else {
              showBoundaryNotice(t('reader.lastChapter', '已是最后一章'))
            }
          } else {
            scrollport.scrollBy({ top: scrollport.clientHeight * 0.85, behavior: 'smooth' })
          }
        }
        if (event.key === 'PageUp') {
          event.preventDefault()
          if (isAtTopBoundary(scrollport.scrollTop)) {
            void handlePrependPrevChapter()
          } else {
            scrollport.scrollBy({ top: -scrollport.clientHeight * 0.85, behavior: 'smooth' })
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeDrawer, chapterIndex, changeChapter, currentBook.chapters.length, goNextPage, goPrevPage, handlePrependPrevChapter, maybeAppendDownstream, scrollStream.tail, settings.pageMode, showBoundaryNotice, showSourceSwitch, showBookmarks, showContentSearch, showTtsSettings, showReplaceRules, offlineStatsModal, offlineTtsConfirmOpen, illustrationLightbox, t])

  const readerStyle = {
    '--reader-font-size': `${settings.fontSize}px`,
    '--reader-line-height': settings.lineHeight,
    '--reader-letter-spacing': `${settings.letterSpacing}px`,
    '--reader-paragraph-spacing': `${settings.paragraphSpacing}em`,
    '--reader-content-padding': `${settings.contentPadding}px`,
    '--reader-max-width': `${settings.maxWidth}px`,
    '--reader-font-family': getReaderFontFamily(settings.font),
  } as CSSProperties

  // Pointer & Gesture interactions
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (loading || activeDrawer || isInteractiveReaderTarget(event.target)) return
    pointerStartRef.current = { x: event.clientX, y: event.clientY, target: event.target }
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const start = pointerStartRef.current
    pointerStartRef.current = null
    if (!start || loading || isInteractiveReaderTarget(event.target) || isInteractiveReaderTarget(start.target) || window.getSelection()?.toString()) return

    if (activeDrawer) {
      setActiveDrawer(null)
      return
    }

    if (settings.pageMode === 'paginate') {
      const swipe = swipeDirection(start.x, start.y, event.clientX, event.clientY)
      if (swipe === 'left') {
        goNextPage()
        return
      }
      if (swipe === 'right') {
        goPrevPage()
        return
      }
      if (isTapGesture(start.x, start.y, event.clientX, event.clientY)) {
        const viewport = event.currentTarget.getBoundingClientRect()
        const zone = paginateTapZone(event.clientX - viewport.left, viewport.width)
        if (zone === 'previous') goPrevPage()
        else if (zone === 'next') goNextPage()
      }
    } else {
      if (isTapGesture(start.x, start.y, event.clientX, event.clientY)) {
        const scrollport = scrollWindowRef.current
        if (!scrollport) return
        const zone = scrollTapZone(event.clientY - scrollport.getBoundingClientRect().top, scrollport.clientHeight)
        if (zone === 'previous') {
          if (isAtTopBoundary(scrollport.scrollTop)) {
            void handlePrependPrevChapter()
          } else {
            scrollport.scrollBy({ top: -scrollport.clientHeight * 0.85, behavior: 'smooth' })
          }
        } else if (zone === 'next') {
          if (isAtBottomBoundary(scrollport.scrollTop, scrollport.scrollHeight, scrollport.clientHeight)) {
            if (scrollStream.tail < currentBook.chapters.length - 1) {
              maybeAppendDownstream(scrollStream.tail + 1)
            } else {
              showBoundaryNotice(t('reader.lastChapter', '已是最后一章'))
            }
          } else {
            scrollport.scrollBy({ top: scrollport.clientHeight * 0.85, behavior: 'smooth' })
          }
        }
      }
    }
  }

  // 触屏在流起点顶部（scrollY <= 4）继续下拉松手时，显式触发「加载上一章」
  const onScrollWindowTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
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
  }

  const onScrollWindowTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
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
  }

  const onScrollWindowTouchEnd = () => {
    const tracker = topTouchRef.current
    topTouchRef.current = null
    if (topPullDistance !== 0) setTopPullDistance(0)
    if (!tracker) return
    if (isTopPullPrependGesture(tracker.startScrollY, tracker.rawDy, tracker.rawDx)) {
      void handlePrependPrevChapter()
    }
  }

  const handleJumpToRemoteProgress = () => {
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
      setBookmarkJumpTick(tick => tick + 1)
      return
    }
    if (targetCharPos !== null) {
      pendingBookmarkJumpRef.current = { chapterIndex: target, chapterPos: targetCharPos }
    }
    changeChapter(target, 'auto')
    if (targetCharPos === null) {
      initialPagePositionRef.current = targetRatio
    }
  }

  const onWheelPaginate = (event: React.WheelEvent) => {
    if (settings.pageMode !== 'paginate' || activeDrawer || wheelTimerRef.current !== null) return
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (Math.abs(delta) < 25) return
    wheelTimerRef.current = window.setTimeout(() => { wheelTimerRef.current = null }, 220)
    if (delta > 0) goNextPage()
    else goPrevPage()
  }

  useEffect(() => {
    if (!isDraggingSlider) {
      setSliderChapterIndex(chapterIndex)
    }
  }, [chapterIndex, isDraggingSlider])

  const totalChapters = currentBook.chapters.length
  const displayChapterIndex = isDraggingSlider ? sliderChapterIndex : chapterIndex
  const displayChapterTitle = currentBook.chapters[displayChapterIndex]?.title || ''

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value, 10)
    if (!isNaN(val)) {
      setSliderChapterIndex(val)
    }
  }

  const handleSliderCommit = () => {
    setIsDraggingSlider(false)
    if (sliderChapterIndex !== chapterIndex && sliderChapterIndex >= 0 && sliderChapterIndex < totalChapters) {
      changeChapter(sliderChapterIndex, 'first')
    }
  }

  const cachePercent = Math.min(100, Math.round((cacheStatus.cached / Math.max(1, cacheStatus.total || currentBook.chapters.length)) * 100))

  // 目录为空时的兜底界面：绝不能让阅读器带着 undefined 的 chapter 往下渲染（见加载 effect 的说明）。
  if (!chapter) {
    return (
      <main className={`reader-workspace theme-${settings.theme}`} style={readerStyle}>
        <div style={{ padding: '56px 24px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
          <h2 style={{ fontSize: '18px', fontWeight: 600 }}>{t('reader.emptyChapters', '目录为空')}</h2>
          <p style={{ color: 'var(--muted, #888)', fontSize: '14px', lineHeight: 1.6, maxWidth: '460px' }}>
            {t('reader.emptyChaptersHint', '没有拿到这本书的章节列表，通常是书源规则或目录缓存出了问题。返回书架重试一次，仍不行就换一个书源。')}
          </p>
          <button
            type="button"
            className="primary-button"
            style={{ padding: '8px 18px', cursor: 'pointer' }}
            onClick={() => { stopTts(); onClose() }}
          >
            {t('reader.backToShelf', '返回书架')}
          </button>
        </div>
      </main>
    )
  }

  return <main className={`reader-workspace reader-workspace-docked theme-${settings.theme} ${settings.sidebarPinned ? 'sidebar-pinned' : ''}`} style={readerStyle}>
    <header className="reader-header" inert={activeDrawer !== null}>
      <div className="reader-header-left">
        <IconButton label={t('reader.backToShelf', '返回书架')} icon="arrowLeft" onClick={() => { flushProgressNow(); stopTts(); onClose() }} />
        <IconButton
          className="reader-desktop-action"
          label={t('reader.catalog', '目录')}
          icon="list"
          onClick={() => {
            if (settings.sidebarPinned) {
              onSettingsChange({ ...settings, sidebarPinned: false })
              setActiveDrawer(null)
            } else {
              openDrawer('toc')
            }
          }}
        />
        {/* 「目录」右边：正文搜索（只搜当前书已缓存的正文） */}
        <IconButton
          label={t('search.content', '正文搜索')}
          icon="search"
          onClick={() => setShowContentSearch(true)}
        />
      </div>
      <strong className="reader-header-title" title={bookName}>{bookName}</strong>
      <div className="reader-header-actions">
        <IconButton className={`reader-desktop-action${refreshingChapter ? ' refreshing' : ''}`} label={t('reader.refreshChapter', '刷新当前章节')} icon="refresh" onClick={() => void refreshCurrentChapter()} />
        <IconButton className="reader-desktop-action" label={t('reader.switchSource', '切换书源')} icon="sliders" onClick={() => setShowSourceSwitch(true)} />
        <IconButton className="reader-desktop-action" label={t('reader.bookmarks', '书签')} icon="bookmark" onClick={() => setShowBookmarks(true)} />
        <IconButton className="reader-desktop-action" label={t('reader.settings', '阅读设置')} icon="settings" onClick={() => openDrawer('settings')} />
        <IconButton
          label={!ttsActive ? t('reader.readChapter', '朗读本章') : ttsPlayState === 'playing' ? t('reader.pauseReading', '暂停朗读') : t('reader.resumeReading', '继续朗读')}
          icon={ttsActive && ttsPlayState === 'playing' ? 'pause' : 'volume2'}
          onClick={toggleTts}
        />
        <IconButton className="reader-desktop-action" label={t('common.more', '更多')} icon="more" onClick={() => moreDialogRef.current?.showModal()} />
      </div>
    </header>

    {/* TOC Drawer (Left) */}
    <aside className={`reader-drawer reader-drawer-left ${activeDrawer === 'toc' ? 'open' : ''} ${settings.sidebarPinned ? 'pinned' : ''}`} aria-label={t('reader.tocDrawer', '目录抽屉')}>
      <header className="drawer-header">
        <div className="drawer-title"><Icon name="list" /><strong>{t('reader.toc', '目录')}</strong><small>{t('reader.totalChapters', { count: currentBook.chapters.length, defaultValue: `共 ${currentBook.chapters.length} 章` })}</small></div>
        <div className="drawer-header-actions">
          <IconButton
            className={`desktop-pin-btn ${settings.sidebarPinned ? 'pinned' : ''}`}
            label={settings.sidebarPinned ? t('reader.unpinSidebar', '取消固定目录') : t('reader.pinSidebar', '固定目录到侧边栏')}
            icon={settings.sidebarPinned ? 'pinOff' : 'pin'}
            onClick={() => {
              const sidebarPinned = !settings.sidebarPinned
              onSettingsChange({ ...settings, sidebarPinned })
              setActiveDrawer(sidebarPinned ? null : 'toc')
            }}
          />
          <IconButton
            label={t('reader.closeToc', '关闭目录')}
            icon="close"
            onClick={() => {
              if (settings.sidebarPinned) {
                onSettingsChange({ ...settings, sidebarPinned: false })
              }
              setActiveDrawer(null)
            }}
          />
        </div>
      </header>
      <div className="chapter-search">
        <Icon name="search" />
        <input value={chapterQuery} onChange={event => setChapterQuery(event.target.value)} placeholder={t('reader.searchChapter', '搜索章节')} />
      </div>
      <VirtualChapterList
        chapters={filteredChapters}
        activeChapterIndex={chapterIndex}
        cachedUrlsSet={cachedChapterUrls}
        onSelect={index => {
          changeChapter(index)
          setActiveDrawer(null)
        }}
        itemHeight={currentBook.chapters.some(chapter => Boolean(chapter.tag)) ? 58 : 40}
        overscan={8}
        autoScrollKey={activeDrawer === 'toc' || settings.sidebarPinned ? 1 : 0}
      />
      <footer className="drawer-footer">
        {/* Cache Control Section
            本地书（`loc_book` / `local://`）**整段不渲染**（issue #66 用户原话：「缓存按钮也不该有」）：
            它的正文本来就已在本机/本地库，缓存区里 4 个范围按钮与「下载到本设备」全是空动作。
            隐藏范围只有这一段，换源 / 加书架等其它 footer 动作保持原样。 */}
        {!localBook && (
        <div className="drawer-cache-section">
          {cacheStatus.state === 'caching' ? (
            <div className="drawer-cache-progress">
              <div className="cache-progress-text">
                <span>{t('reader.serverCaching', '正在服务端缓存')}</span>
                <strong>{cachePercent}% ({cacheStatus.cached}/{cacheStatus.total || currentBook.chapters.length}{t('reader.cacheCustomUnit', '章')})</strong>
              </div>
              <div className="cache-progress-bar-track">
                <div className="cache-progress-bar-fill" style={{ width: `${cachePercent}%` }} />
              </div>
              <button className="cache-cancel-btn" onClick={() => void handleCancelCache()}>{t('reader.cancelCache', '取消缓存')}</button>
            </div>
          ) : localSyncing ? (
            <div className="drawer-cache-progress">
              <div className="cache-progress-text">
                <span>{t('reader.localDownloading', '正在下载到本设备 (PWA)')}</span>
                <strong>{localSyncProgress.current} / {localSyncProgress.total} {t('reader.cacheCustomUnit', '章')}</strong>
              </div>
              <div className="cache-progress-bar-track">
                <div
                  className="cache-progress-bar-fill"
                  style={{ width: `${Math.min(100, Math.round((localSyncProgress.current / Math.max(1, localSyncProgress.total)) * 100))}%` }}
                />
              </div>
              <button className="cache-cancel-btn" onClick={() => { localSyncAbortRef.current?.abort(); setLocalSyncing(false) }}>{t('reader.cancelLocalDownload', '取消本地下载')}</button>
            </div>
          ) : (
            <div className="drawer-cache-idle">
              <div className="cache-range-btn-grid">
                    <button
                      type="button"
                      className="cache-range-btn"
                      disabled={requestingRange !== null}
                      aria-busy={requestingRange === 'next50'}
                      title={t('reader.cacheNext50Title', '缓存当前章节后续 50 章')}
                      onClick={() => void handleCacheRange('next50')}
                    >
                      {requestingRange === 'next50' && <ButtonSpinner size={12} />}
                      {t('reader.cacheNext50', '后 50 章')}
                    </button>
                    <button
                      type="button"
                      className="cache-range-btn"
                      disabled={requestingRange !== null}
                      aria-busy={requestingRange === 'next100'}
                      title={t('reader.cacheNext100Title', '缓存当前章节后续 100 章')}
                      onClick={() => void handleCacheRange('next100')}
                    >
                      {requestingRange === 'next100' && <ButtonSpinner size={12} />}
                      {t('reader.cacheNext100', '后 100 章')}
                    </button>
                    <button
                      type="button"
                      className="cache-range-btn"
                      disabled={requestingRange !== null}
                      aria-busy={requestingRange === 'all'}
                      title={t('reader.cacheAllTitle', '缓存全本小说')}
                      onClick={() => void handleCacheRange('all')}
                    >
                      {requestingRange === 'all' && <ButtonSpinner size={12} />}
                      {t('reader.cacheAll', '全本缓存')}
                    </button>
                    <button
                      type="button"
                      className="cache-range-btn"
                      disabled={requestingRange !== null}
                      title={t('reader.cacheCustomTitle', '自定义章节范围')}
                      onClick={() => setCustomRangeOpen(prev => !prev)}
                    >
                      {t('reader.cacheCustom', '自定义...')}
                    </button>
                  </div>

                  {customRangeOpen && (
                    <div className="cache-custom-range-box">
                      <div className="range-inputs">
                        <span>{t('reader.cacheCustomFrom', '第')}</span>
                        <input
                          type="number"
                          min={1}
                          max={currentBook.chapters.length}
                          value={customRangeStart}
                          onChange={e => setCustomRangeStart(Number(e.target.value))}
                        />
                        <span>{t('reader.cacheCustomTo', '至')}</span>
                        <input
                          type="number"
                          min={customRangeStart}
                          max={currentBook.chapters.length}
                          value={customRangeEnd}
                          onChange={e => setCustomRangeEnd(Number(e.target.value))}
                        />
                        <span>{t('reader.cacheCustomUnit', '章')}</span>
                      </div>
                      <button
                        type="button"
                        className={`primary-button range-start-btn ${requestingRange === 'custom' ? 'is-loading' : ''}`}
                        disabled={requestingRange !== null}
                        aria-busy={requestingRange === 'custom'}
                        onClick={() => {
                          setCustomRangeOpen(false)
                          void handleCacheRange('custom', customRangeStart, customRangeEnd)
                        }}
                      >
                        {requestingRange === 'custom' && <ButtonSpinner size={12} />}
                        {t('reader.startCache', '开始缓存')}
                      </button>
                    </div>
                  )}

              <div className="cache-local-sync-row">
                <button
                  type="button"
                  className="cache-sync-btn"
                  onClick={() => void handleSyncToLocal()}
                  title={t('reader.downloadToDeviceTitle', '将已缓存章节下载到手机或电脑本地，断网脱机可读')}
                >
                  <Icon name="download" />
                  <span>{t('reader.downloadToDevice', '下载到本设备 (离线脱机)')}</span>
                </button>
                <button
                  type="button"
                  className="cache-manage-btn"
                  onClick={() => setOfflineStatsModal(true)}
                  title={t('reader.manageOfflineCache', '管理本设备离线缓存')}
                >
                  <Icon name="sliders" />
                </button>
              </div>
            </div>
          )}
        </div>
        )}

        {/* Action Buttons */}
        <div className="drawer-footer-actions">
          <button className="shelf-button switch-source-btn" onClick={() => { setActiveDrawer(null); setShowSourceSwitch(true) }}>
            <Icon name="sliders" />{t('reader.switchSource', '换源')}
          </button>
          <button className="shelf-button" onClick={() => void toggleShelf()}>
            <Icon name={inShelf ? 'check' : 'plus'} />{inShelf ? t('reader.inShelf', '已在书架') : t('reader.addToShelf', '加书架')}
          </button>
        </div>
      </footer>
    </aside>

    {/* Settings Drawer (Right) */}
    <aside className={`reader-drawer reader-drawer-right ${activeDrawer === 'settings' ? 'open' : ''}`} inert={activeDrawer !== 'settings'} aria-label={t('reader.settingsDrawer', '阅读设置')}>
      <header className="drawer-header">
        <div className="drawer-title"><Icon name="settings" /><strong>{t('reader.settingsDrawer', '阅读设置')}</strong></div>
        <IconButton label={t('reader.closeSettings', '关闭设置')} icon="close" onClick={() => setActiveDrawer(null)} />
      </header>
      <ReaderSettingsControls
        settings={settings}
        onChange={onSettingsChange}
        onOpenReplaceRules={() => setShowReplaceRules(true)}
      />
    </aside>

    {/* Backdrop for Drawers */}
    {activeDrawer && (
      <div className="reader-drawer-backdrop" onClick={() => setActiveDrawer(null)} aria-hidden="true" />
    )}

    {/* Central Reading Canvas */}
    <section className="reader-main" inert={activeDrawer !== null}>
      {settings.pageMode === 'paginate' ? (
        <div className="reader-paginated-wrap" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onWheel={onWheelPaginate}>
          <div ref={viewportRef} className={`reader-paginated-viewport ${isDoubleColumn ? 'is-double-column' : ''}`}>
            {/*
              跨章过渡层：分页位移仍由内层 track 负责，本层只播「沿手势方向滑入」。
              `chapterTurn` 非空期间内层 track 抑制过渡（`.is-turning`），
              否则跨章时 `pageIndex` 由「本章最后一页」变 `0` 会动画**倒退**（弹回第一页）。
            */}
            <div
              className={chapterTurnClassName(chapterTurn, chapterTurnDirection)}
              onAnimationEnd={event => {
                // 只认「滑入」动画；`animationName` 用来避开子元素动画冒泡上来的事件
                if (event.animationName === 'reader-turn-in-next' || event.animationName === 'reader-turn-in-prev') {
                  setChapterTurn(null)
                }
              }}
            >
              <div className={`reader-paginated-track ${chapterTurn ? 'is-turning' : ''}`} style={{ transform: `translateX(-${pageIndex * stride}px)` }}>
                <article ref={bodyRef} className={`reader-paginated-column-body font-${settings.font}`} style={{ columnWidth: `${columnWidth}px`, columnGap: `${columnGap}px` }}>
                  <h1>{chapter?.title}</h1>
                  {loading && <ReaderContentSkeleton />}
                  {message && <p className="reader-error">{message}</p>}
                  {paragraphs.map((line, index) => (
                    <p
                      key={index}
                      data-paragraph-index={index}
                      className={`reader-paragraph ${ttsActive && activeParagraphIndex === index ? 'tts-active-paragraph' : ''}`}
                      onClick={() => { if (ttsActive) handleParagraphClick(index) }}
                    >
                      {renderParagraphLine(line, chapter?.url ?? '', chapterIndex, index)}
                    </p>
                  ))}
                </article>
              </div>
            </div>
          </div>
          <footer className="reader-paginated-footer">
            <span>{chapter?.title || ''}</span>
            <span>{pageIndex + 1} / {pageCount}</span>
          </footer>
        </div>
      ) : (
        /*
         * 滚动模式：流起点锚定 + 向下无感追加 + 已读等高占位 + 流顶显式前插（PROPOSAL-040 / ADR-039）。
         *
         * 指针手势统一委托在 `.reading-scroll-window` 上，按正文可视区划分点击翻页区域；
         * 可视相邻章不标 `aria-hidden="true"`，仅等高占位块与骨架修饰节点隐藏于无障碍树。
         */
        <div
          ref={scrollWindowRef}
          className="reading-scroll-window"
          tabIndex={0}
          role="region"
          aria-label={t('reader.readingContent', '正文')}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onTouchStart={onScrollWindowTouchStart}
          onTouchMove={onScrollWindowTouchMove}
          onTouchEnd={onScrollWindowTouchEnd}
          onTouchCancel={onScrollWindowTouchEnd}
        >
          {scrollStream.head > 0 && (
            <div
              className="reader-stream-prepend-zone"
              style={topPullDistance > 0 ? { transform: `translateY(${Math.round(topPullDistance * 0.35)}px)` } : undefined}
            >
              <button
                type="button"
                className={`reader-stream-prepend-btn ${topPullDistance >= Math.round(TOP_PULL_PREPEND_THRESHOLD_PX * 0.5) ? 'is-armed' : ''}`}
                disabled={prependingPrev}
                onClick={() => void handlePrependPrevChapter()}
              >
                {prependingPrev ? (
                  <>
                    <ButtonSpinner size={12} />
                    <span className="prepend-label">{t('reader.loadingPrevChapter', '正在加载上一章...')}</span>
                  </>
                ) : (
                  <>
                    <i className="reader-stream-prepend-arrow" aria-hidden="true">↑</i>
                    <span className="prepend-label">
                      {topPullDistance >= Math.round(TOP_PULL_PREPEND_THRESHOLD_PX * 0.5)
                        ? t('reader.releaseToLoadPrevChapter', {
                            title: currentBook.chapters[scrollStream.head - 1]?.title || '',
                            defaultValue: `松开加载上一章：${currentBook.chapters[scrollStream.head - 1]?.title || ''}`,
                          })
                        : t('reader.pullToLoadPrevChapter', {
                            title: currentBook.chapters[scrollStream.head - 1]?.title || '',
                            defaultValue: `下拉或点击加载上一章：${currentBook.chapters[scrollStream.head - 1]?.title || ''}`,
                          })}
                    </span>
                  </>
                )}
              </button>
            </div>
          )}
          {scrollEntries.map(entry => {
            if (entry.paragraphs === null) {
              if (entry.height <= 0) {
                return (
                  <article
                    key={scrollSectionKey(entry.index)}
                    data-chapter-index={entry.index}
                    className={`reading-content is-scroll-neighbor font-${settings.font}`}
                    ref={getScrollSectionRef(entry.index)}
                  >
                    {entry.needsDivider && (
                      <div className="reader-chapter-stream-divider" aria-hidden="true">
                        <span className="divider-line" />
                        <span className="divider-badge">{entry.title}</span>
                        <span className="divider-line" />
                      </div>
                    )}
                    <h1>{entry.title}</h1>
                    {entry.isCurrent && message ? <p className="reader-error">{message}</p> : <ReaderContentSkeleton />}
                  </article>
                )
              }
              return (
                <div
                  key={scrollSectionKey(entry.index)}
                  data-chapter-index={entry.index}
                  data-scroll-placeholder="true"
                  className="reading-scroll-placeholder"
                  ref={getScrollSectionRef(entry.index)}
                  style={{
                    height: `${entry.height}px`,
                    containIntrinsicSize: `${entry.height}px`,
                  }}
                  aria-hidden="true"
                />
              )
            }
            return (
              <article
                data-chapter-index={entry.index}
                key={scrollSectionKey(entry.index)}
                className={`reading-content font-${settings.font}${entry.isCurrent ? '' : ' is-scroll-neighbor'}`}
                ref={getScrollSectionRef(entry.index)}
              >
                {entry.needsDivider && (
                  <div className="reader-chapter-stream-divider" aria-hidden="true">
                    <span className="divider-line" />
                    <span className="divider-badge">{entry.title}</span>
                    <span className="divider-line" />
                  </div>
                )}
                <h1>{entry.title}</h1>
                {entry.isCurrent && loading && !content && liveScrollParagraphs.length === 0 && <ReaderContentSkeleton />}
                {entry.isCurrent && message && <p className="reader-error">{message}</p>}
                {entry.isCurrent
                  ? liveScrollParagraphs.map((line, index) => (
                    <p
                      key={index}
                      data-paragraph-index={index}
                      className={`reader-paragraph ${ttsActive && activeParagraphIndex === index ? 'tts-active-paragraph' : ''}`}
                      onClick={() => { if (ttsActive) handleParagraphClick(index) }}
                    >
                      {renderParagraphLine(line, chapter?.url ?? '', chapterIndex, index)}
                    </p>
                  ))
                  : entry.paragraphs.map((line, index) => (
                    <p key={index} data-paragraph-index={index} className="reader-paragraph">
                      {/* 相邻章：用**它自己的**章节地址拼代理（否则图会被挂到当前章上）+ 不做朗读高亮 */}
                      {renderParagraphLine(
                        line,
                        currentBook.chapters[entry.index]?.url ?? '',
                        entry.index,
                        index,
                        false,
                      )}
                    </p>
                  ))}
              </article>
            )
          })}
          {nextFailedChapterIndex !== null ? (
            <div className="reader-stream-error-card" role="alert">
              <div className="reader-stream-error-text">
                <strong>
                  {t('reader.streamChapterLoadFailed', {
                    title: currentBook.chapters[nextFailedChapterIndex]?.title || '',
                    defaultValue: `《${currentBook.chapters[nextFailedChapterIndex]?.title || ''}》正文加载失败`,
                  })}
                </strong>
                <small>{scrollChapterErrors.get(nextFailedChapterIndex)}</small>
              </div>
              <div className="reader-stream-error-actions">
                <button
                  type="button"
                  className="subtle-button"
                  onClick={() => setShowSourceSwitch(true)}
                >
                  {t('reader.switchSource', '换源')}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => maybeAppendDownstream(nextFailedChapterIndex)}
                >
                  {t('reader.retryLoadChapter', '重新加载')}
                </button>
              </div>
            </div>
          ) : !scrollTailLoaded ? (
            <div className="reader-stream-bottom-loader" role="status">
              <span className="reader-loading-spinner-ring" />
              <span>{t('reader.loadingNextChapter', '正在加载下一章...')}</span>
            </div>
          ) : scrollStream.tail >= currentBook.chapters.length - 1 ? (
            <div className="reader-stream-end-notice" role="status">
              <span>{t('reader.lastChapterNotice', '— 全书完 · 已读至最后一章 —')}</span>
            </div>
          ) : null}
        </div>
      )}
      {remoteProgressBanner && (
        <div className="reader-remote-progress-banner" role="status">
          <span className="reader-remote-progress-text">
            {t('reader.remoteProgressDetected', {
              title:
                remoteProgressBanner.chapterTitle ||
                currentBook.chapters[remoteProgressBanner.chapterIndex]?.title ||
                `#${remoteProgressBanner.chapterIndex + 1}`,
              defaultValue: `检测到其他设备已读至《${
                remoteProgressBanner.chapterTitle ||
                currentBook.chapters[remoteProgressBanner.chapterIndex]?.title ||
                `#${remoteProgressBanner.chapterIndex + 1}`
              }》`,
            })}
          </span>
          <div className="reader-remote-progress-actions">
            <button
              type="button"
              className="subtle-button"
              onClick={() => {
                dismissedRemoteUpdatedAtRef.current = remoteProgressBanner.updatedAt
                setRemoteProgressBanner(null)
              }}
            >
              {t('reader.stayHere', '留在此处')}
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={handleJumpToRemoteProgress}
            >
              {t('reader.jumpToRemoteProgress', '跳转过去')}
            </button>
          </div>
        </div>
      )}
      {boundaryMessage && <p className="reader-boundary-message" role="status">{boundaryMessage}</p>}
    </section>

    {/* Desktop chapter bar + mobile navigation */}
    <footer className="reader-floating-footer" inert={activeDrawer !== null} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
      <div className="reader-chapter-control-bar">
        <button
          type="button"
          className="reader-chapter-btn prev"
          disabled={chapterIndex === 0 || loading}
          onClick={() => changeChapter(chapterIndex - 1, 'first')}
          title={t('reader.prevChapter', '上一章')}
        >
          <Icon name="arrowLeft" />
          <span>{t('reader.prevChapter', '上一章')}</span>
        </button>

        <div className="reader-chapter-slider-wrap">
          <div className="reader-chapter-info">
            <span className="chapter-num">{displayChapterIndex + 1} / {Math.max(1, totalChapters)}</span>
            {displayChapterTitle && <span className="chapter-name" title={displayChapterTitle}>{displayChapterTitle}</span>}
          </div>
          <input
            type="range"
            className="reader-chapter-slider"
            min={0}
            max={Math.max(0, totalChapters - 1)}
            value={displayChapterIndex}
            disabled={totalChapters <= 1 || loading}
            onPointerDown={() => setIsDraggingSlider(true)}
            onChange={handleSliderChange}
            onPointerUp={handleSliderCommit}
            onTouchEnd={handleSliderCommit}
            onKeyUp={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                handleSliderCommit()
              }
            }}
            aria-label={t('reader.chapterProgress', '章节进度')}
            style={{
              '--slider-percent': `${totalChapters > 1 ? (displayChapterIndex / (totalChapters - 1)) * 100 : 100}%`
            } as React.CSSProperties}
          />
        </div>

        <button
          type="button"
          className="reader-chapter-btn next"
          disabled={chapterIndex >= totalChapters - 1 || loading}
          onClick={() => changeChapter(chapterIndex + 1, 'first')}
          title={t('reader.nextChapter', '下一章')}
        >
          <span>{t('reader.nextChapter', '下一章')}</span>
          <Icon name="arrowRight" />
        </button>
      </div>

      <nav className="mobile-reader-nav" aria-label={t('reader.readingTools', '阅读工具')}>
        <button type="button" className="subtle-button mobile-nav-btn" onClick={() => openDrawer('toc')}><Icon name="list" /><span>{t('reader.catalog', '目录')}</span></button>
        <button type="button" className="subtle-button mobile-nav-btn" onClick={() => openDrawer('settings')}><span className="aa" aria-hidden="true">Aa</span><span>{t('reader.typography', '排版')}</span></button>
        <button type="button" className="subtle-button mobile-nav-btn" aria-pressed={settings.theme === 'dark'} onClick={toggleNightMode}><Icon name="moon" /><span>{t('reader.themeDark', '夜读')}</span></button>
        <button type="button" className="subtle-button mobile-nav-btn" aria-haspopup="dialog" onClick={() => moreDialogRef.current?.showModal()}><Icon name="more" /><span>{t('common.more', '更多')}</span></button>
      </nav>
    </footer>

    <dialog ref={moreDialogRef} className="reader-more-dialog" aria-labelledby="reader-more-title" onClick={event => {
      if (event.target === event.currentTarget) event.currentTarget.close()
    }}>
      <div className="reader-more-content">
        <header className="drawer-header"><strong id="reader-more-title">{t('reader.readingTools', '阅读工具')}</strong><IconButton label={t('common.close', '关闭')} icon="close" onClick={() => moreDialogRef.current?.close()} /></header>
        <div className="reader-more-actions">
          {([
            ['bookmark', t('reader.addBookmark', '添加书签'), () => void addBookmarkHere()],
            ['list', t('reader.bookmarks', '书签'), () => setShowBookmarks(true)],
            ['sliders', t('reader.switchSource', '切换书源'), () => setShowSourceSwitch(true)],
            ['refresh', t('reader.refreshChapter', '刷新当前章节'), () => void refreshCurrentChapter(), refreshingChapter],
            ['download', t('reader.manageOfflineCache', '管理本设备离线缓存'), () => setOfflineStatsModal(true)],
          ] as const).map(([icon, label, action, disabled]) => <button key={label} type="button" className="subtle-button" disabled={disabled} onClick={() => {
            moreDialogRef.current?.close()
            action()
          }}><Icon name={icon} />{label}</button>)}
        </div>
      </div>
    </dialog>

    {/* In-reader Source Switch Modal */}
    {showSourceSwitch && (
      <SourceSwitchModal
        bookName={bookName}
        author={currentBook.details.author}
        currentSourceId={currentBook.details.sourceId}
        currentBookUrl={currentBook.bookUrl}
        currentChapterTitle={chapter?.title}
        currentChapterIndex={chapterIndex}
        knownAlternateSources={currentBook.details.alternateSources}
        onSwitch={handleSwitchSource}
        onClose={() => setShowSourceSwitch(false)}
      />
    )}

    {/* Bookmark List Modal（顶栏「书签」按钮打开；添加/跳转/编辑/删除都在这里面） */}
    {showBookmarks && (
      <BookmarkListModal
        bookName={bookName}
        bookAuthor={currentBook.details.author}
        chapters={currentBook.chapters}
        currentChapterIndex={chapterIndex}
        onAddHere={addBookmarkHere}
        onJump={jumpToBookmark}
        onClose={() => setShowBookmarks(false)}
      />
    )}

    {/* 正文搜索弹窗（顶栏「目录」右边的搜索按钮）：
        同一套组件、只给 content 模式，并用 scope 收窄到当前这本书。
        点结果 ⇒ 按「章名优先、下标兜底」定位后走既有 changeChapter 跳章。 */}
    {showContentSearch && (
      <GlobalSearchModal
        theme={settings.theme}
        modes={['content']}
        scope={{ sourceId: currentBook.details.sourceId, bookUrl: currentBook.bookUrl }}
        onPick={hit => {
          const target = matchBestChapter(
            currentBook.chapters,
            hit.chapterTitle ?? undefined,
            typeof hit.chapterIndex === 'number' ? hit.chapterIndex : 0,
          ).index
          changeChapter(target, 'first')
        }}
        onClose={() => setShowContentSearch(false)}
      />
    )}

    {/* TTS Floating Player Bar */}
    {ttsActive && (
      <TtsPlayerBar
        playState={ttsPlayState}
        currentParagraphIndex={activeParagraphIndex}
        totalParagraphs={paragraphs.length}
        currentChunkIndex={currentChunkIndex}
        totalChunks={ttsData.chunks.length}
        activeSentenceText={activeSentenceText}
        sleepTimer={sleepTimer}
        remainingSeconds={remainingSeconds}
        onTogglePlay={toggleTts}
        onPrevChunk={handlePrevChunk}
        onNextChunk={handleNextChunk}
        onPrevChapter={handlePrevChapterTts}
        onNextChapter={handleNextChapterTts}
        onOpenSettings={() => setShowTtsSettings(true)}
        onClose={stopTts}
      />
    )}

    {/* TTS Settings Modal */}
    {showTtsSettings && (
      <TtsSettingsModal
        settings={settings}
        onChange={onSettingsChange}
        sleepTimer={sleepTimer}
        onSleepTimerChange={setSleepTimer}
        remainingSeconds={remainingSeconds}
        onClose={() => setShowTtsSettings(false)}
      />
    )}

    {/* Replace Rules Modal */}
    {showReplaceRules && (
      <ReplaceRulesModal
        isOpen={showReplaceRules}
        onClose={() => setShowReplaceRules(false)}
        currentBookName={bookName}
        currentSourceUrl={currentBook.details.sourceId}
        onRulesChanged={() => {
          if (chapter) {
            const savedCharPos = currentRef.current?.chapter.index === chapter.index ? currentRef.current.chapterPos : null
            const savedRatio = currentRef.current?.chapter.index === chapter.index ? currentRef.current.position : 0
            preloadedContentRef.current.clear()
            scrollHeightsRef.current.clear()
            setScrollChapters(new Map())
            setScrollPlaceholders(new Set())
            setScrollChapterErrors(new Map())
            setScrollStream(initAnchorStream(chapter.index, currentBook.chapters.length))
            setLoadedChapterUrl('')
            setContent('')
            setLoading(true)
            api.content(currentBook.details.sourceId, chapter.url, currentBook.bookUrl)
              .then(res => {
                preloadedContentRef.current.set(chapter.url, res.content)
                upsertScrollChapter(chapter.index, res.content)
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
          }
        }}
      />
    )}

    {/* Offline Cache Stats Modal */}
    {offlineStatsModal && (
      <OfflineCacheModal
        onClose={() => {
          setOfflineStatsModal(false)
          void syncCacheStatus()
        }}
      />
    )}

    {/* Offline TTS Fallback Confirmation Dialog */}
    {offlineTtsConfirmOpen && (
      <div className="modal-backdrop" onClick={() => setOfflineTtsConfirmOpen(false)}>
        <div
          className="source-login-modal"
          style={{ maxWidth: '420px' }}
          onClick={e => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label={t('reader.offlineTtsTitle', '离线语音提示')}
        >
          <header className="source-login-header">
            <div className="source-login-title">
              <span className="source-login-icon"><Icon name="volume2" /></span>
              <div className="source-login-heading">
                <h2>{t('reader.offlineTtsTitle', '离线语音提示')}</h2>
                <small>{t('reader.offlineTtsDesc', '当前设备处于离线状态')}</small>
              </div>
            </div>
            <button type="button" className="subtle-button close-btn" onClick={() => setOfflineTtsConfirmOpen(false)} aria-label={t('common.close', '关闭')}>
              <Icon name="close" />
            </button>
          </header>
          <div className="source-login-body">
            <p style={{ margin: '8px 0', fontSize: '14px', lineHeight: '1.6', color: 'var(--ink)' }}>
              {t('reader.offlineTtsMessage', '当前未连接到互联网，云端 Edge-TTS 朗读不可用。是否切换使用设备本地自带的系统语音 (Web Speech) 进行脱机朗读？')}
            </p>
          </div>
          <footer className="source-login-footer">
            <button type="button" className="subtle-button" onClick={() => setOfflineTtsConfirmOpen(false)}>
              {t('common.cancel', '取消')}
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setOfflineTtsConfirmOpen(false)
                onSettingsChange({ ...settings, ttsEngine: 'webSpeech' })
                setTtsActive(true)
                const startIdx = getInitialTtsChunkIndex()
                playTtsChunk(startIdx)
              }}
            >
              {t('reader.useOfflineVoice', '使用系统离线语音')}
            </button>
          </footer>
        </div>
      </div>
    )}
    {/* 正文插图灯箱（点击正文里的插图打开；点空白/关闭按钮/Esc 关闭） */}
    {illustrationLightbox && (
      <IllustrationLightbox
        src={illustrationLightbox.src}
        alt={illustrationLightbox.alt}
        closeLabel={t('reader.closeIllustration', '关闭插图')}
        onClose={() => setIllustrationLightbox(null)}
      />
    )}
  </main>
}

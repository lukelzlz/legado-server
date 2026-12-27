import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type AudioCacheStats, type AudioTrackItem, type Chapter, type SearchResult } from './api'
import { clearAudioManifests, getAudioManifest, putAudioManifest, warmChapterAudio } from './audioOffline'
import { BookCover } from './BookCover'
import { Icon } from './icons'
import { imageCandidates } from './imageUrls'
import { isLocalBook } from './localBook'
import { OfflineCacheModal } from './OfflineCacheModal'
import { type OpenBook, VirtualChapterList } from './ReaderScreen'
import type { ReaderTheme } from './readerSettings'
import { SourceSwitchModal, notifySourceSwitchFallback, remapChapterAfterSourceSwitch, switchBookSource } from './sourceSwitch'
import { toast } from './Toast'
import { useConfirm } from './ui/ConfirmDialog'
import { Dialog } from './ui/Dialog'
import { ReaderDrawer, ReaderDrawerBackdrop } from './features/reader/shared/ReaderDrawer'
import { ReaderHeader, ReaderIconButton } from './features/reader/shared/ReaderHeader'
import { CacheProgressView, TocCacheFooter } from './features/reader/shared/TocCacheFooter'
import { useReaderChrome } from './features/reader/shared/useReaderChrome'

type AudiobookPlayerScreenProps = {
  openBook: OpenBook
  startIndex: number
  onClose: () => void
  theme: ReaderTheme
}

type AudioUiSettings = {
  rate: number
  autoNextChapter: boolean
  skipSeconds: number
}

const UI_SETTINGS_KEY = 'legado_audiobook_ui'
const PROGRESS_SAVE_INTERVAL_MS = 4000
const NEXT_CHAPTER_PREFETCH_RATIO = 0.7
const SLEEP_MINUTES = [15, 30, 45, 60, 90]
const RATE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2]

function loadUiSettings(): AudioUiSettings {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(UI_SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AudioUiSettings>
      const rate = typeof parsed.rate === 'number' && parsed.rate >= 0.5 && parsed.rate <= 3 ? parsed.rate : 1
      return {
        rate,
        autoNextChapter: parsed.autoNextChapter !== false,
        skipSeconds: parsed.skipSeconds === 30 ? 30 : 15,
      }
    }
  } catch {
    // ignore storage errors
  }
  return { rate: 1, autoNextChapter: true, skipSeconds: 15 }
}

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00'
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

/**
 * Pure renderer for server caching progress (delegates to shared `CacheProgressView`).
 */
export function audiobookCacheProgressMarkup(props: {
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

export function AudiobookPlayerScreen({ openBook, startIndex, onClose, theme }: AudiobookPlayerScreenProps) {
  const { t } = useTranslation()
  const confirmDialog = useConfirm()

  const [activeBook, setActiveBook] = useState<OpenBook>(openBook)
  const chapters = activeBook.chapters
  const [chapterIndex, setChapterIndex] = useState(() => Math.max(0, Math.min(startIndex, Math.max(0, chapters.length - 1))))
  const [retryNonce, setRetryNonce] = useState(0)
  const [tracks, setTracks] = useState<AudioTrackItem[]>([])
  const [trackIndex, setTrackIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState(false)
  const [buffering, setBuffering] = useState(false)
  const [currentMs, setCurrentMs] = useState(0)
  const [durationMs, setDurationMs] = useState(0)
  const [settings, setSettings] = useState<AudioUiSettings>(loadUiSettings)
  const [showSourceSwitch, setShowSourceSwitch] = useState(false)
  const [speedOpen, setSpeedOpen] = useState(false)
  const [chapterQuery, setChapterQuery] = useState('')
  const [cachedChapters, setCachedChapters] = useState<Set<string>>(() => new Set())
  const [offlineSnapshot, setOfflineSnapshot] = useState(false)
  const [stats, setStats] = useState<AudioCacheStats | null>(null)
  const [caching, setCaching] = useState(false)
  const [prefetchProgress, setPrefetchProgress] = useState<{ done: number; planned: number } | null>(null)
  const [offlineStatsModal, setOfflineStatsModal] = useState(false)
  const [inShelf, setInShelf] = useState(true)
  const [prefetchFailure, setPrefetchFailure] = useState<{ failed: number; reason: string } | null>(null)
  const [sleepRemainingMs, setSleepRemainingMs] = useState(0)
  const [stopAtChapterEnd, setStopAtChapterEnd] = useState(false)
  const [failedKeys, setFailedKeys] = useState<Set<string>>(() => new Set())

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const pendingSeekRef = useRef<number | null>(null)
  const restoredRef = useRef(false)
  const lastSavedRef = useRef(0)
  const prefetchedNextRef = useRef<Set<number>>(new Set())
  const playingIntentRef = useRef(false)

  const chapter = chapters[chapterIndex]
  const currentTrack = tracks[Math.min(trackIndex, Math.max(0, tracks.length - 1))]
  const progressPercent = durationMs > 0 ? Math.min(100, Math.max(0, (currentMs / durationMs) * 100)) : 0
  const chapterBookTotal = tracks.length
  const chapterReady = tracks.filter(item => item.status === 'ready').length
  const localBook = isLocalBook({ sourceId: activeBook.details.sourceId, bookUrl: activeBook.bookUrl })

  const chrome = useReaderChrome({
    bookName: activeBook.details.name,
    chapterTitle: chapter?.title,
    serverTitle: t('reader.serverTitle', '阅读服务器'),
    docked: true,
    disableEsc: showSourceSwitch || speedOpen || offlineStatsModal,
  })
  const { activeDrawer, setActiveDrawer } = chrome

  const bookStats = useMemo(
    () => stats?.books.find(item => item.sourceId === activeBook.details.sourceId && item.bookUrl === activeBook.bookUrl) ?? null,
    [stats, activeBook.details.sourceId, activeBook.bookUrl],
  )

  const prefetchPercent = prefetchProgress && prefetchProgress.planned > 0
    ? Math.min(100, Math.round((prefetchProgress.done / prefetchProgress.planned) * 100))
    : 0

  const filteredChapters = useMemo(() => {
    const query = chapterQuery.trim()
    if (!query) return chapters
    return chapters.filter(item => item.title.includes(query))
  }, [chapters, chapterQuery])

  const updateSettings = useCallback((patch: Partial<AudioUiSettings>) => {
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

  // Progress semantics: `position_ms` is sole authority; `scrollPosition` stays 0
  const persist = useCallback((index: number, positionMs: number) => {
    const target = chapters[index]
    if (!target) return
    lastSavedRef.current = Date.now()
    void api.saveProgress(
      activeBook.details.sourceId,
      activeBook.bookUrl,
      target.url,
      target.index,
      0,
      target.title,
      Math.max(0, Math.round(positionMs)),
      activeBook.bookKind ?? 'audio',
    ).catch(() => undefined)
  }, [chapters, activeBook.bookUrl, activeBook.bookKind, activeBook.details.sourceId])

  // Load chapter audio manifest (re-runs on chapterIndex OR retryNonce — Bug #2 fix)
  useEffect(() => {
    const target = chapters[chapterIndex]
    if (!target) {
      setTracks([])
      setError(t('audiobook.noChapters', '本书没有可播放的章节'))
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setTracks([])
    setTrackIndex(0)
    setFailedKeys(new Set())
    setCurrentMs(0)
    setDurationMs(0)
    restoredRef.current = false
    pendingSeekRef.current = null
    void api.audioManifest(activeBook.details.sourceId, target.url, activeBook.bookUrl, target.index, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        const list = result?.tracks ?? []
        setTracks(list)
        setOfflineSnapshot(false)
        setFailedKeys(new Set(list.filter(item => item.status === 'failed').map(item => item.key)))
        if (list.length === 0) {
          setError(t('audiobook.emptyManifest', '音频规则未提取到任何地址，请检查该书源的正文规则'))
        } else {
          const progress = openBook.progress
          if (progress && progress.chapterUrl === target.url && (progress.positionMs ?? 0) > 0) {
            pendingSeekRef.current = progress.positionMs ?? 0
          }
          void putAudioManifest({
            sourceId: activeBook.details.sourceId,
            bookUrl: activeBook.bookUrl,
            chapterUrl: target.url,
            chapterIndex: target.index,
            tracks: list,
          })
          void warmChapterAudio(list.filter(item => item.status !== 'failed').map(item => item.key), { signal: controller.signal })
          void api.audioPrefetch(activeBook.details.sourceId, activeBook.bookUrl, target.index, 0).catch(() => undefined)
        }
      })
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return
        const snapshot = await getAudioManifest(activeBook.details.sourceId, target.url)
        if (controller.signal.aborted) return
        if (snapshot && snapshot.tracks.length > 0) {
          setTracks(snapshot.tracks)
          setOfflineSnapshot(true)
          setError('')
          setFailedKeys(new Set())
          return
        }
        setTracks([])
        setOfflineSnapshot(false)
        setError(err instanceof Error ? err.message : t('audiobook.loadFailed', '音频清单加载失败'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [chapterIndex, retryNonce, chapters, activeBook.details.sourceId, activeBook.bookUrl, openBook.progress, t])

  const refreshCachedChapters = useCallback(() => {
    void api.getCachedChapters(activeBook.details.sourceId, activeBook.bookUrl)
      .then(result => setCachedChapters(new Set(result?.cachedChapterUrls ?? [])))
      .catch(() => undefined)
  }, [activeBook.details.sourceId, activeBook.bookUrl])

  useEffect(() => {
    refreshCachedChapters()
    void api.audioCacheStats().then(setStats).catch(() => undefined)
  }, [refreshCachedChapters])

  // Single polling loop while caching is active
  useEffect(() => {
    if (!caching) return
    const timer = window.setInterval(() => {
      refreshCachedChapters()
      void api.audioCacheStats().then(setStats).catch(() => undefined)
      void api.audioPrefetchStatus()
        .then(list => {
          const mine = (list ?? []).find(item => item.sourceId === activeBook.details.sourceId && item.bookUrl === activeBook.bookUrl)
          if (mine) {
            setPrefetchProgress({ done: mine.done, planned: mine.planned })
            const failedCount = Number(mine.failed ?? 0)
            setPrefetchFailure(failedCount > 0 ? { failed: failedCount, reason: mine.lastError ?? '' } : null)
          } else {
            setCaching(false)
            setPrefetchProgress(null)
          }
        })
        .catch(() => undefined)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [caching, refreshCachedChapters, activeBook.details.sourceId, activeBook.bookUrl])

  // One-shot initial status alignment (uses activeBook — Bug #1 fix)
  useEffect(() => {
    let cancelled = false
    void api.audioPrefetchStatus()
      .then(list => {
        if (cancelled) return
        const mine = (list ?? []).find(item => item.sourceId === activeBook.details.sourceId && item.bookUrl === activeBook.bookUrl)
        if (mine) {
          setCaching(true)
          setPrefetchProgress({ done: mine.done, planned: mine.planned })
        }
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [activeBook.details.sourceId, activeBook.bookUrl])

  // Bookshelf state & toggle (uses activeBook — Bug #1 fix)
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

  const requestCache = useCallback((ahead: number, from = chapterIndex) => {
    const remaining = chapters.length - 1 - from
    const span = Math.min(ahead, Math.max(0, remaining))
    const whole = span >= remaining
    void api.audioPrefetch(activeBook.details.sourceId, activeBook.bookUrl, Math.max(0, from), span, whole)
      .then(result => {
        if (result?.queued) {
          setCaching(true)
          setPrefetchProgress(null)
          setPrefetchFailure(null)
          toast.success(
            whole
              ? t('audiobook.cacheQueuedAll', '已加入整本离线队列（后台缓存，可继续播放）')
              : t('audiobook.cacheQueued', { count: span + 1, defaultValue: `已加入离线队列（共 ${span + 1} 章）` }),
          )
        } else {
          toast.info(t('audiobook.cacheNothing', '没有需要缓存的内容'))
        }
      })
      .catch(() => toast.error(t('audiobook.cacheFailed', '离线缓存请求失败')))
  }, [chapters.length, chapterIndex, activeBook.details.sourceId, activeBook.bookUrl, t])

  const handleSwitchSource = useCallback(async (chosen: { result: SearchResult; chapters: Chapter[]; targetChapterIndex: number }) => {
    const switched = await switchBookSource(activeBook, chosen, t('common.unknown', '未知书名'))
    const { sourceId, bookUrl } = switched.previous

    playingIntentRef.current = false
    setPlaying(false)
    setBuffering(false)
    audioRef.current?.pause()

    setActiveBook(prev => ({ ...prev, ...switched.book }))
    setChapterIndex(switched.targetChapterIndex)
    setTracks([])
    setTrackIndex(0)
    setCaching(false)
    prefetchedNextRef.current.clear()

    void api.clearAudioCache(sourceId, bookUrl).catch(() => undefined)
    void clearAudioManifests(sourceId, bookUrl).catch(() => undefined)

    notifySourceSwitchFallback(
      remapChapterAfterSourceSwitch(chosen.chapters, chapters[chapterIndex]?.title, chapterIndex),
      t,
    )
  }, [activeBook, chapters, chapterIndex, t])

  const requestCacheRange = useCallback((fromChapter: number, toChapter: number) => {
    const totalCount = chapters.length
    if (totalCount === 0) return
    const from = Math.min(Math.max(1, Math.floor(fromChapter) || 1), totalCount)
    const to = Math.min(Math.max(from, Math.floor(toChapter) || from), totalCount)
    requestCache(to - from, from - 1)
  }, [chapters.length, requestCache])

  // Cancel prefetch without deleting cached audio (uses activeBook — Bug #1 fix)
  const cancelCache = useCallback(async () => {
    try {
      await api.cancelAudioPrefetch(activeBook.details.sourceId, activeBook.bookUrl)
      setCaching(false)
      setPrefetchProgress(null)
      toast.info(t('reader.cancelledCacheToast', { name: activeBook.details.name, defaultValue: `已取消《${activeBook.details.name}》的离线缓存` }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('reader.cancelCacheFailed', '无法取消缓存'))
    }
  }, [activeBook.details.sourceId, activeBook.bookUrl, activeBook.details.name, t])

  const downloadToDevice = useCallback(() => {
    requestCache(chapters.length, 0)
  }, [chapters.length, requestCache])

  const safePlay = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    playingIntentRef.current = true
    const result = audio.play()
    if (result && typeof result.catch === 'function') {
      result.catch((err: unknown) => {
        const name = (err as { name?: string } | null)?.name ?? ''
        if (name === 'AbortError' || name === 'NotAllowedError') return
        playingIntentRef.current = false
        setPlaying(false)
      })
    }
  }, [])

  const togglePlay = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) safePlay()
    else {
      playingIntentRef.current = false
      audio.pause()
    }
  }, [safePlay])

  const seekTo = useCallback((ms: number) => {
    const audio = audioRef.current
    if (!audio || !Number.isFinite(ms)) return
    const seconds = Math.max(0, ms / 1000)
    try {
      audio.currentTime = seconds
    } catch {
      pendingSeekRef.current = ms
    }
    setCurrentMs(Math.max(0, ms))
  }, [])

  const skip = useCallback((deltaSeconds: number) => {
    const audio = audioRef.current
    const base = (audio?.currentTime ?? currentMs / 1000) * 1000
    seekTo(Math.max(0, Math.min(durationMs > 0 ? durationMs : Number.MAX_SAFE_INTEGER, base + deltaSeconds * 1000)))
  }, [currentMs, durationMs, seekTo])

  const changeChapter = useCallback((next: number, keepPlaying = false) => {
    if (next < 0 || next >= chapters.length || next === chapterIndex) return
    const audio = audioRef.current
    persist(chapterIndex, (audio?.currentTime ?? 0) * 1000)
    setChapterIndex(next)
    if (keepPlaying) playingIntentRef.current = true
  }, [chapters.length, chapterIndex, persist])

  const goTrack = useCallback((next: number, autoPlay: boolean) => {
    if (next < 0 || next >= tracks.length) return
    setTrackIndex(next)
    if (autoPlay) playingIntentRef.current = true
  }, [tracks.length])

  const handleLoadedMetadata = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    const ms = Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0
    setDurationMs(ms)
    setBuffering(false)
    if (!restoredRef.current && pendingSeekRef.current != null) {
      const target = Math.max(0, Math.min(pendingSeekRef.current, ms > 0 ? ms - 1000 : pendingSeekRef.current))
      restoredRef.current = true
      try {
        audio.currentTime = target / 1000
      } catch {
        // ignore seek fallback
      }
      setCurrentMs(Math.max(0, target))
      pendingSeekRef.current = null
    }
    if (playingIntentRef.current) safePlay()
    if (currentTrack && ms > 0) {
      void api.audioDuration(currentTrack.key, ms, Math.round(audio.currentTime * 1000)).catch(() => undefined)
    }
  }, [currentTrack, safePlay])

  const handleTimeUpdate = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    const ms = audio.currentTime * 1000
    setCurrentMs(ms)
    if (Date.now() - lastSavedRef.current > PROGRESS_SAVE_INTERVAL_MS) persist(chapterIndex, ms)
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration * 1000 : durationMs
    if (total > 0 && ms / total >= NEXT_CHAPTER_PREFETCH_RATIO && !prefetchedNextRef.current.has(chapterIndex)) {
      prefetchedNextRef.current.add(chapterIndex)
      if (chapters[chapterIndex + 1]) {
        void api.audioPrefetch(activeBook.details.sourceId, activeBook.bookUrl, chapterIndex + 1, 0).catch(() => undefined)
      }
    }
  }, [chapterIndex, chapters, durationMs, activeBook.details.sourceId, activeBook.bookUrl, persist])

  const handleEnded = useCallback(() => {
    if (trackIndex < tracks.length - 1) {
      goTrack(trackIndex + 1, true)
      return
    }
    persist(chapterIndex, durationMs)
    if (stopAtChapterEnd) {
      setStopAtChapterEnd(false)
      playingIntentRef.current = false
      setPlaying(false)
      return
    }
    if (settings.autoNextChapter && chapters[chapterIndex + 1]) {
      changeChapter(chapterIndex + 1, true)
      return
    }
    playingIntentRef.current = false
    setPlaying(false)
  }, [trackIndex, tracks.length, durationMs, stopAtChapterEnd, settings.autoNextChapter, chapters, chapterIndex, goTrack, persist, changeChapter])

  const handleTrackError = useCallback((key: string) => {
    setFailedKeys(prev => new Set(prev).add(key))
    setBuffering(false)
  }, [])

  // MediaSession integration
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    const session = navigator.mediaSession
    try {
      const artworkSrc = imageCandidates(activeBook.details.coverUrl)[0]
      const artwork = artworkSrc ? [{ src: artworkSrc }] : []
      if (typeof MediaMetadata !== 'undefined') {
        session.metadata = new MediaMetadata({
          title: chapter?.title ?? activeBook.details.name,
          artist: activeBook.details.name,
          album: activeBook.details.author ?? '',
          artwork,
        })
      }
    } catch {
      // ignore
    }
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      ['play', () => safePlay()],
      ['pause', () => { playingIntentRef.current = false; audioRef.current?.pause() }],
      ['seekbackward', details => skip(-(details.seekOffset ?? settings.skipSeconds))],
      ['seekforward', details => skip(details.seekOffset ?? settings.skipSeconds)],
      ['previoustrack', () => (trackIndex > 0 ? goTrack(trackIndex - 1, true) : changeChapter(chapterIndex - 1, true))],
      ['nexttrack', () => (trackIndex < tracks.length - 1 ? goTrack(trackIndex + 1, true) : changeChapter(chapterIndex + 1, true))],
      ['seekto', details => { if (typeof details.seekTime === 'number') seekTo(details.seekTime * 1000) }],
    ]
    handlers.forEach(([action, handler]) => {
      try { session.setActionHandler(action, handler) } catch { /* ignore */ }
    })
    return () => {
      handlers.forEach(([action]) => {
        try { session.setActionHandler(action, null) } catch { /* ignore */ }
      })
    }
  }, [chapter?.title, activeBook.details.name, activeBook.details.author, activeBook.details.coverUrl, safePlay, skip, settings.skipSeconds, trackIndex, tracks.length, chapterIndex, goTrack, changeChapter, seekTo])

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    if (durationMs <= 0 || typeof navigator.mediaSession.setPositionState !== 'function') return
    try {
      navigator.mediaSession.setPositionState({
        duration: durationMs / 1000,
        position: Math.min(Math.max(currentMs / 1000, 0), durationMs / 1000),
        playbackRate: settings.rate,
      })
    } catch {
      // ignore
    }
  }, [currentMs, durationMs, settings.rate])

  useEffect(() => {
    const audio = audioRef.current
    if (audio) audio.playbackRate = settings.rate
  }, [settings.rate, trackIndex])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    audio.playbackRate = settings.rate
    if (playingIntentRef.current) safePlay()
  }, [trackIndex, chapterIndex, currentTrack?.key, safePlay, settings.rate])

  useEffect(() => {
    if (sleepRemainingMs <= 0) return
    const timer = window.setInterval(() => {
      setSleepRemainingMs(prev => {
        const next = prev - 1000
        if (next <= 0) {
          playingIntentRef.current = false
          audioRef.current?.pause()
          return 0
        }
        return next
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [sleepRemainingMs])

  useEffect(() => {
    return () => {
      const audio = audioRef.current
      if (audio) {
        persist(chapterIndex, audio.currentTime * 1000)
        audio.pause()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleClose = useCallback(() => {
    persist(chapterIndex, (audioRef.current?.currentTime ?? 0) * 1000)
    onClose()
  }, [chapterIndex, persist, onClose])

  const coverUrl = activeBook.details.coverUrl
  const coverCandidate = imageCandidates(coverUrl)[0]
  const rateLabel = `${Number.isInteger(settings.rate) ? settings.rate.toFixed(1) : settings.rate}x`
  const sleepLabel = sleepRemainingMs > 0 ? formatTime(sleepRemainingMs) : stopAtChapterEnd ? t('audiobook.sleepChapterShort', '本章') : ''

  return (
    <main className={`audiobook-workspace theme-${theme}`}>
      {/* Independent filter: blur() backdrop — NEVER backdrop-filter */}
      {coverCandidate && (
        <div className="audiobook-backdrop" aria-hidden="true">
          <img src={coverCandidate} alt="" />
        </div>
      )}

      <ReaderHeader
        className="audiobook-header"
        inert={activeDrawer !== null}
        title={activeBook.details.name}
        titleTooltip={activeBook.details.name}
        left={
          <>
            <ReaderIconButton label={t('audiobook.back', '返回')} icon="arrowLeft" onClick={handleClose} />
            <ReaderIconButton label={t('reader.catalog', '目录')} icon="list" onClick={() => chrome.toggleDrawer('toc')} />
          </>
        }
        right={
          <ReaderIconButton label={t('reader.settings', '播放设置')} icon="settings" onClick={() => chrome.toggleDrawer('settings')} />
        }
      />

      {offlineSnapshot && (
        <div className="manga-offline-banner audiobook-offline-banner" role="status">
          <Icon name="cloudDownload" />
          <span>{t('audiobook.offlineBanner', '离线播放：本章用的是本机已缓存的音频，缺失分段会明确标出')}</span>
        </div>
      )}

      <section className="audiobook-body" inert={activeDrawer !== null}>
        <div className="audiobook-cover-section">
          <div className="audiobook-cover-wrapper">
            <BookCover
              coverUrl={coverUrl}
              name={activeBook.details.name}
              className="audiobook-cover"
              fallbackClassName="audiobook-cover audiobook-cover-fallback"
            />
            <div className="audiobook-cover-overlay" />
            <div className={`audiobook-playing ${playing ? 'active' : ''}`} aria-hidden="true">
              <i className="bar" /><i className="bar" /><i className="bar" /><i className="bar" />
            </div>
          </div>
        </div>

        <div className="audiobook-content">
          <div className="audiobook-info">
            <p className="audiobook-episode-title">{chapter?.title ?? t('audiobook.noChapterTitle', '未命名章节')}</p>
            <p className="audiobook-book-title">
              {activeBook.details.author ? `${activeBook.details.name} · ${activeBook.details.author}` : activeBook.details.name}
            </p>
            <p className="audiobook-track-info">
              {t('audiobook.trackInfo', {
                current: trackIndex + 1,
                total: Math.max(1, chapterBookTotal),
                ready: chapterReady,
                defaultValue: `第 ${trackIndex + 1}/${Math.max(1, chapterBookTotal)} 段 · 已缓存 ${chapterReady} 段`,
              })}
            </p>
          </div>

          {loading && (
            <div className="reader-loading-container" aria-label={t('audiobook.loading', '正在解析音频地址')}>
              <div className="reader-loading-badge"><span className="reader-loading-spinner-ring" />{t('audiobook.loading', '正在解析音频地址')}</div>
            </div>
          )}

          {!loading && error && (
            <div className="manga-error-box audiobook-error-box">
              <p className="reader-error">{error}</p>
              <div className="manga-error-actions">
                <button type="button" className="subtle-button" onClick={() => setRetryNonce(n => n + 1)}>
                  {t('audiobook.retry', '重试')}
                </button>
                <button type="button" className="subtle-button" onClick={() => changeChapter(chapterIndex + 1)} disabled={chapterIndex >= chapters.length - 1}>
                  {t('audiobook.nextChapter', '下一章')}
                </button>
              </div>
            </div>
          )}

          {!error && (
            <>
              <div className="audiobook-progress-section">
                <div className="audiobook-progress-row">
                  <input
                    type="range"
                    className="audiobook-progress"
                    min={0}
                    max={durationMs > 0 ? durationMs : 100}
                    step={200}
                    value={durationMs > 0 ? Math.min(currentMs, durationMs) : 0}
                    disabled={loading || !currentTrack}
                    onChange={event => seekTo(Number(event.target.value))}
                    aria-label={t('audiobook.progress', '播放进度')}
                    style={{ ['--audiobook-progress' as string]: `${progressPercent}%` }}
                  />
                </div>
                <div className="audiobook-time-display">
                  <span>{formatTime(currentMs)}</span>
                  <span>{durationMs > 0 ? formatTime(durationMs) : '--:--'}</span>
                </div>
              </div>

              <div className="audiobook-controls">
                <button
                  type="button"
                  className="audiobook-control small"
                  disabled={loading}
                  onClick={() => (trackIndex > 0 ? goTrack(trackIndex - 1, true) : changeChapter(chapterIndex - 1, true))}
                  aria-label={t('audiobook.prev', '上一章')}
                >
                  <Icon name="skipBack" />
                </button>
                <button
                  type="button"
                  className="audiobook-control small audiobook-skip"
                  disabled={loading}
                  onClick={() => skip(-settings.skipSeconds)}
                  aria-label={t('audiobook.skipBack', { seconds: settings.skipSeconds, defaultValue: `快退 ${settings.skipSeconds} 秒` })}
                >
                  <span className="audiobook-skip-value">{settings.skipSeconds}</span>
                  <Icon name="refresh" />
                </button>
                <button
                  type="button"
                  className="audiobook-control main"
                  disabled={loading || !currentTrack}
                  onClick={togglePlay}
                  aria-label={playing ? t('audiobook.pause', '暂停') : t('audiobook.play', '播放')}
                >
                  <Icon name={playing ? 'pause' : 'play'} />
                </button>
                <button
                  type="button"
                  className="audiobook-control small audiobook-skip forward"
                  disabled={loading}
                  onClick={() => skip(settings.skipSeconds)}
                  aria-label={t('audiobook.skipForward', { seconds: settings.skipSeconds, defaultValue: `快进 ${settings.skipSeconds} 秒` })}
                >
                  <span className="audiobook-skip-value">{settings.skipSeconds}</span>
                  <Icon name="refresh" />
                </button>
                <button
                  type="button"
                  className="audiobook-control small"
                  disabled={loading}
                  onClick={() => (trackIndex < tracks.length - 1 ? goTrack(trackIndex + 1, true) : changeChapter(chapterIndex + 1, true))}
                  aria-label={t('audiobook.nextChapter', '下一章')}
                >
                  <Icon name="skipForward" />
                </button>
              </div>

              {buffering && <p className="audiobook-status">{t('audiobook.buffering', '缓冲中…（首次播放需要服务端抓取并缓存）')}</p>}

              {currentTrack && failedKeys.has(currentTrack.key) && (
                <div className="audiobook-track-failed" role="alert">
                  <Icon name="volumeX" />
                  <span>{offlineSnapshot
                    ? t('audiobook.trackMissingOffline', '这一段没有缓存到本机（离线状态下拉不到）。联网后重试即可补上。')
                    : t('audiobook.trackFailed', '这一段抓取失败：服务端已带书源的 Referer/Cookie 代抓；反复失败通常意味着该源需要登录或链接已失效')}</span>
                </div>
              )}

              {currentTrack && (
                <audio
                  ref={audioRef}
                  className="audiobook-audio"
                  src={api.audioUrl(currentTrack.key)}
                  preload="metadata"
                  playsInline
                  onLoadedMetadata={handleLoadedMetadata}
                  onTimeUpdate={handleTimeUpdate}
                  onPlay={() => { setPlaying(true); playingIntentRef.current = true }}
                  onPause={() => setPlaying(false)}
                  onWaiting={() => setBuffering(true)}
                  onPlaying={() => setBuffering(false)}
                  onStalled={() => {
                    setBuffering(true)
                    if (playingIntentRef.current) window.setTimeout(() => { if (playingIntentRef.current) safePlay() }, 600)
                  }}
                  onEnded={handleEnded}
                  onError={() => handleTrackError(currentTrack.key)}
                />
              )}
            </>
          )}
        </div>
      </section>

      <footer className="audiobook-bottom-controls">
        <button type="button" className="audiobook-feature" onClick={() => setSpeedOpen(true)}>
          <span className="audiobook-feature-value">{rateLabel}</span>
          <span>{t('audiobook.speed', '倍速')}</span>
        </button>
        <button
          type="button"
          className={`audiobook-feature ${sleepRemainingMs > 0 || stopAtChapterEnd ? 'active' : ''}`}
          onClick={() => chrome.toggleDrawer('settings')}
        >
          <span className="audiobook-feature-value">{sleepLabel || <Icon name="clock" />}</span>
          <span>{t('audiobook.sleepTimer', '定时')}</span>
        </button>
        <button type="button" className="audiobook-feature" onClick={() => chrome.toggleDrawer('toc')}>
          <span className="audiobook-feature-value"><Icon name="list" /></span>
          <span>{t('reader.toc', '目录')}</span>
        </button>
        <button type="button" className="audiobook-feature" onClick={() => chrome.toggleDrawer('settings')}>
          <span className="audiobook-feature-value"><Icon name="settings" /></span>
          <span>{t('reader.settings', '设置')}</span>
        </button>
      </footer>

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
          onSelect={index => { changeChapter(index, playing); setActiveDrawer(null) }}
          itemHeight={40}
          overscan={8}
          autoScrollKey={activeDrawer === 'toc' ? 1 : 0}
          cachedUrlsSet={cachedChapters}
        />
        <TocCacheFooter
          cacheTarget="server"
          isLocal={localBook}
          totalChapters={chapters.length}
          serverCaching={caching}
          serverPercent={prefetchPercent}
          serverDone={prefetchProgress?.done ?? 0}
          serverPlanned={prefetchProgress?.planned ?? 0}
          onCancelServerCache={() => void cancelCache()}
          includeCurrentButton
          currentButtonLabel={t('audiobook.cacheCurrent', '本章')}
          currentButtonTitle={t('audiobook.cacheCurrentTitle', '缓存当前这一章的全部音频')}
          onCacheCurrent={() => requestCache(0)}
          allButtonTitle={t('audiobook.cacheAllTitle', '缓存整本有声书（GC 永不自动淘汰）')}
          onCacheNext50={() => requestCache(50)}
          onCacheNext100={() => requestCache(100)}
          onCacheAll={() => requestCache(chapters.length)}
          onCacheCustomRange={(from, to) => requestCacheRange(from, to)}
          rangeDisabled={caching}
          onPrimaryCacheAction={downloadToDevice}
          onOpenManageCache={() => setOfflineStatsModal(true)}
          hint={
            caching
              ? t('audiobook.cacheRunning', '正在后台缓存，目录里绿点表示该章已可离线播放')
              : t('audiobook.cacheHint', {
                chapters: cachedChapters.size,
                tracks: bookStats?.trackCount ?? 0,
                size: bookStats ? `${Math.round(bookStats.totalBytes / 1024 / 1024)} MB` : '0 MB',
                defaultValue: `已离线 ${cachedChapters.size} 章 · 服务端缓存 ${bookStats?.trackCount ?? 0} 段（${bookStats ? `${Math.round(bookStats.totalBytes / 1024 / 1024)} MB` : '0 MB'}）`,
              })
          }
          failureHint={
            prefetchFailure
              ? t('reader.cacheFailedTracks', {
                count: prefetchFailure.failed,
                reason: prefetchFailure.reason || t('common.unknownReason', '未知原因'),
                defaultValue: `${prefetchFailure.failed} 段音频缓存失败（最近：${prefetchFailure.reason || '未知原因'}），可稍后重试`,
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
        ariaLabel={t('audiobook.settingsDrawer', '播放设置抽屉')}
        icon="settings"
        title={t('audiobook.settings', '播放设置')}
        closeLabel={t('common.close', '关闭')}
      >
        <div className="drawer-scroll-content">
          <section className="setting-section">
            <span className="setting-label">{t('audiobook.sleepTimer', '定时关闭')}</span>
            <div className="cache-range-btn-grid">
              {SLEEP_MINUTES.map(minutes => (
                <button
                  key={minutes}
                  type="button"
                  className={`cache-range-btn ${sleepRemainingMs > 0 && Math.abs(sleepRemainingMs - minutes * 60000) < 1000 ? 'selected' : ''}`}
                  onClick={() => { setStopAtChapterEnd(false); setSleepRemainingMs(minutes * 60000) }}
                >
                  {t('audiobook.sleepMinutes', { count: minutes, defaultValue: `${minutes} 分钟` })}
                </button>
              ))}
              <button
                type="button"
                className={`cache-range-btn ${stopAtChapterEnd ? 'selected' : ''}`}
                onClick={() => { setSleepRemainingMs(0); setStopAtChapterEnd(true) }}
              >
                {t('audiobook.sleepChapter', '播完本章')}
              </button>
              <button
                type="button"
                className="cache-range-btn"
                onClick={() => { setSleepRemainingMs(0); setStopAtChapterEnd(false) }}
              >
                {t('audiobook.sleepCancel', '取消定时')}
              </button>
            </div>
            <small className="setting-hint">
              {sleepRemainingMs > 0
                ? t('audiobook.sleepRemaining', { time: formatTime(sleepRemainingMs), defaultValue: `剩余 ${formatTime(sleepRemainingMs)} 后自动暂停` })
                : stopAtChapterEnd
                  ? t('audiobook.sleepChapterHint', '本章播完后自动暂停')
                  : t('audiobook.sleepHint', '到点自动暂停，避免睡着后一直放')}
            </small>
          </section>

          <section className="setting-section">
            <span className="setting-label">{t('audiobook.skipSeconds', '快进/快退')}</span>
            <div className="page-modes">
              <button
                type="button"
                className={settings.skipSeconds === 15 ? 'selected' : ''}
                aria-pressed={settings.skipSeconds === 15}
                onClick={() => updateSettings({ skipSeconds: 15 })}
              >
                15s
              </button>
              <button
                type="button"
                className={settings.skipSeconds === 30 ? 'selected' : ''}
                aria-pressed={settings.skipSeconds === 30}
                onClick={() => updateSettings({ skipSeconds: 30 })}
              >
                30s
              </button>
            </div>
            <small className="setting-hint">{t('audiobook.skipHint', '控制条上两个圆形按钮的步长（锁屏/耳机的快进快退同样生效）')}</small>
          </section>

          <section className="setting-section">
            <span className="setting-label">{t('audiobook.continuous', '连续播放')}</span>
            <div className="page-modes">
              <button
                type="button"
                className={settings.autoNextChapter ? 'selected' : ''}
                aria-pressed={settings.autoNextChapter}
                onClick={() => updateSettings({ autoNextChapter: true })}
              >
                {t('audiobook.continuousOn', '本章完自动下一章')}
              </button>
              <button
                type="button"
                className={!settings.autoNextChapter ? 'selected' : ''}
                aria-pressed={!settings.autoNextChapter}
                onClick={() => updateSettings({ autoNextChapter: false })}
              >
                {t('audiobook.continuousOff', '本章完停止')}
              </button>
            </div>
            <small className="setting-hint">{t('audiobook.continuousHint', '一章可能有多个音频分段，分段之间总是连续播放')}</small>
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

      {speedOpen && (
        <Dialog
          open={speedOpen}
          onClose={() => setSpeedOpen(false)}
          size="sm"
          theme={theme}
          title={t('audiobook.speedTitle', '播放速度')}
          closeLabel={t('common.close', '关闭')}
          className="audiobook-speed-dialog"
        >
          <div className="audiobook-modal-body">
            <p className="audiobook-rate-value">{settings.rate.toFixed(2)}x</p>
            <input
              type="range"
              className="audiobook-rate-slider"
              min={0.5}
              max={3}
              step={0.05}
              value={settings.rate}
              onChange={event => updateSettings({ rate: Number(event.target.value) })}
              aria-label={t('audiobook.speed', '倍速')}
            />
            <div className="audiobook-rate-presets">
              {RATE_PRESETS.map(rate => (
                <button
                  key={rate}
                  type="button"
                  className={`cache-range-btn ${Math.abs(settings.rate - rate) < 0.001 ? 'selected' : ''}`}
                  onClick={() => updateSettings({ rate })}
                >
                  {rate}x
                </button>
              ))}
            </div>
            <button type="button" className="subtle-button audiobook-rate-reset" onClick={() => updateSettings({ rate: 1 })}>
              {t('audiobook.speedReset', '恢复 1.0x')}
            </button>
          </div>
        </Dialog>
      )}

      {offlineStatsModal && (
        <OfflineCacheModal
          onClose={() => {
            setOfflineStatsModal(false)
            refreshCachedChapters()
            void api.audioCacheStats().then(setStats).catch(() => undefined)
          }}
        />
      )}
    </main>
  )
}

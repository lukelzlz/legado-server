import React, { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import Hls from 'hls.js'
import { api } from './api'
import { Icon } from './icons'
import { imageCandidates } from './imageUrls'
import { VirtualChapterList, type OpenBook } from './ReaderScreen'
import type { ReaderTheme } from './readerSettings'
import './videoPlayer.css'

/**
 * 视频类书源播放器（`bookSourceType=4`），界面与目录语义对齐阅读 Sigma（legado-E）：
 * - 上方播放器，中部封面/书名/作者/简介，底部「卷 / 线路」与「剧集」两行横向选集 + 目录抽屉；
 * - 播放地址沿用书源 `ruleContent`（正文规则）输出：m3u8/mp4 直链或 `<MPD>` DASH 文本，
 *   统一经 `/api/video/stream`（或 `/api/video/manifest`）鉴权代理回源；
 * - 支持全屏、倍速、长按倍速、锁屏、全屏底部进度条、弹幕开关与播放设置。
 */
type VideoPlayerScreenProps = {
  openBook: OpenBook
  startIndex: number
  onClose: () => void
  theme: ReaderTheme
}

type VideoStream = { streamUrl: string; url: string; type: string; danmakuUrl?: string | null }
type VideoConfig = {
  autoPlay: boolean
  startFull: boolean
  fullBottomProgressBar: boolean
  longPressSpeed: number
  danmakuShow: boolean
}
type DanmakuItem = { time: number; text: string; color: string; key: string }
type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void
  msRequestFullscreen?: () => Promise<void> | void
}
type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null
  msFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
  msExitFullscreen?: () => Promise<void> | void
}

const PROGRESS_SAVE_INTERVAL_MS = 5000
const CONFIG_KEY = 'legado-video-config'
const DEFAULT_CONFIG: VideoConfig = {
  autoPlay: true,
  startFull: false,
  fullBottomProgressBar: true,
  longPressSpeed: 3,
  danmakuShow: true,
}
const SPEEDS = [1, 1.25, 1.5, 2, 0.75]

function loadConfig(): VideoConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY)
    if (!raw) return DEFAULT_CONFIG
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) }
  } catch {
    return DEFAULT_CONFIG
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function parseDanmaku(raw: string): DanmakuItem[] {
  const items: DanmakuItem[] = []
  const trimmed = raw.trim()
  if (trimmed.startsWith('<')) {
    const re = /<d\s+p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/gi
    let m: RegExpExecArray | null
    let i = 0
    while ((m = re.exec(trimmed)) !== null) {
      const parts = m[1].split(',')
      const time = Number(parts[0])
      if (!Number.isFinite(time)) continue
      const colorNum = Number(parts[3])
      const color = Number.isFinite(colorNum) ? `#${colorNum.toString(16).padStart(6, '0')}` : '#ffffff'
      items.push({ time, text: decodeXmlEntities(m[2].trim()), color, key: `x${i++}` })
    }
    return items
  }
  try {
    const data = JSON.parse(trimmed)
    const list = Array.isArray(data) ? data : (data?.data?.elems ?? data?.elems ?? data?.data ?? [])
    if (Array.isArray(list)) {
      list.forEach((e: unknown, i: number) => {
        const o = e as Record<string, unknown>
        const time = Number(o?.time ?? o?.t ?? 0)
        const text = String(o?.text ?? o?.content ?? '')
        if (!text) return
        const c = o?.color ?? o?.colorHex
        const color = typeof c === 'number'
          ? `#${c.toString(16).padStart(6, '0')}`
          : typeof c === 'string' && c.startsWith('#') ? c : '#ffffff'
        items.push({ time, text, color, key: `j${i}` })
      })
    }
  } catch {
    // 弹幕解析失败不影响播放
  }
  return items
}

export function VideoPlayerScreen({ openBook, startIndex, onClose, theme }: VideoPlayerScreenProps) {
  const { t } = useTranslation()
  const [activeBook] = useState<OpenBook>(openBook)
  const chapters = activeBook.chapters
  const [chapterIndex, setChapterIndex] = useState(() => {
    const clamped = Math.max(0, Math.min(startIndex, Math.max(0, chapters.length - 1)))
    if (!chapters[clamped]?.isVolume) return clamped
    const after = chapters.slice(clamped + 1).find(c => !c.isVolume)
    const fallback = after ?? chapters.find(c => !c.isVolume)
    return fallback ? fallback.index : clamped
  })
  const volumes = useMemo(() => chapters.filter(c => c.isVolume), [chapters])
  const [volumeIdx, setVolumeIdx] = useState(() => {
    if (!volumes.length) return -1
    for (let i = 0; i < volumes.length; i++) {
      const end = volumes[i + 1]?.index ?? chapters.length
      if (startIndex >= volumes[i].index && startIndex < end) return i
    }
    return 0
  })
  const episodes = useMemo(() => {
    const start = volumeIdx >= 0 ? (volumes[volumeIdx]?.index ?? -1) + 1 : 0
    const end = volumeIdx >= 0 ? (volumes[volumeIdx + 1]?.index ?? chapters.length) : chapters.length
    return chapters.slice(start, end).filter(c => !c.isVolume)
  }, [chapters, volumes, volumeIdx])

  const [config, setConfig] = useState<VideoConfig>(loadConfig)
  const [source, setSource] = useState<VideoStream | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tocOpen, setTocOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [introOpen, setIntroOpen] = useState(false)
  const [chapterQuery, setChapterQuery] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)
  const [isFullScreen, setIsFullScreen] = useState(false)
  const [locked, setLocked] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [longPressActive, setLongPressActive] = useState(false)
  const [infoTip, setInfoTip] = useState('')
  const [danmakus, setDanmakus] = useState<DanmakuItem[]>([])
  const [timeTick, setTimeTick] = useState(0)
  /** 当前视频真实宽高比（w/h）；竖屏短剧据此把播放器改成竖屏容器，避免画面被压成中间一小条 */
  const [videoRatio, setVideoRatio] = useState<number | null>(null)
  const stageRef = useRef<HTMLElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  const lastSavedRef = useRef(0)
  const pendingSeekRef = useRef<number | null>(null)
  const initialSeekConsumedRef = useRef(false)
  const longPressTimerRef = useRef<number | null>(null)
  const tipTimerRef = useRef<number | null>(null)

  const chapter = chapters[chapterIndex]
  const filteredChapters = useMemo(() => {
    const q = chapterQuery.trim().toLowerCase()
    if (!q) return chapters
    return chapters.filter(c => !c.isVolume && c.title.toLowerCase().includes(q))
  }, [chapters, chapterQuery])

  const updateConfig = useCallback((patch: Partial<VideoConfig>) => {
    setConfig(prev => {
      const next = { ...prev, ...patch }
      try { localStorage.setItem(CONFIG_KEY, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }, [])

  const showTip = useCallback((msg: string) => {
    setInfoTip(msg)
    if (tipTimerRef.current) window.clearTimeout(tipTimerRef.current)
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null
      setInfoTip(cur => (cur === msg ? '' : cur))
    }, 1800)
  }, [])

  const persist = useCallback(() => {
    const target = chapters[chapterIndex]
    const video = videoRef.current
    if (!target || target.isVolume || !video) return
    lastSavedRef.current = Date.now()
    const ms = Number.isFinite(video.currentTime) ? Math.round(video.currentTime * 1000) : 0
    void api.saveProgress(
      activeBook.details.sourceId,
      activeBook.bookUrl,
      target.url,
      target.index,
      0,
      target.title,
      Math.max(0, ms),
      activeBook.bookKind ?? 'video',
    ).catch(() => undefined)
  }, [chapters, chapterIndex, activeBook])

  const handleClose = useCallback(() => {
    persist()
    onClose()
  }, [persist, onClose])

  // 解析当前章的视频地址（与阅读 Sigma 相同：正文规则输出播放地址）
  useEffect(() => {
    const target = chapters[chapterIndex]
    if (!target || target.isVolume) {
      setSource(null)
      setError(t('video.noChapters', '本书没有可播放的剧集'))
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setSource(null)
    setDanmakus([])
    setVideoRatio(null)
    pendingSeekRef.current = null
    if (!initialSeekConsumedRef.current) {
      initialSeekConsumedRef.current = true
      const progress = openBook.progress
      if (progress && progress.chapterUrl === target.url && (progress.positionMs ?? 0) > 0) {
        pendingSeekRef.current = progress.positionMs ?? 0
      }
    }
    void api.resolveVideo(activeBook.details.sourceId, target.url, activeBook.bookUrl)
      .then(res => {
        if (controller.signal.aborted) return
        if (res.error || !res.streamUrl) {
          setError(res.error || t('video.noStream', '未找到可播放的视频地址，请检查该书源的正文规则'))
          setLoading(false)
          return
        }
        setSource({ streamUrl: res.streamUrl, url: res.url, type: res.type, danmakuUrl: res.danmakuUrl })
        setLoading(false)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setError(`${t('video.resolveFailed', '视频地址解析失败')}：${err?.message || err}`)
        setLoading(false)
      })
    return () => controller.abort()
  }, [activeBook, chapters, chapterIndex, reloadSeq, openBook.progress, t])

  // 拉取弹幕
  useEffect(() => {
    const url = source?.danmakuUrl
    if (!url) { setDanmakus([]); return }
    const controller = new AbortController()
    void fetch(url, { signal: controller.signal })
      .then(r => (r.ok ? r.text() : ''))
      .then(text => { if (!controller.signal.aborted) setDanmakus(parseDanmaku(text)) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [source?.danmakuUrl])

  // 挂载 hls.js / 原生播放器
  useEffect(() => {
    const video = videoRef.current
    if (!video || !source) return
    hlsRef.current?.destroy()
    hlsRef.current = null
    video.playbackRate = speed
    const isHls = source.type === 'm3u8' || source.streamUrl.toLowerCase().includes('m3u8') || source.url.toLowerCase().includes('m3u8')
    if (source.type === 'mpd') {
      video.src = source.streamUrl
    } else if (isHls && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true })
      hlsRef.current = hls
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) setError(`${t('video.playFailed', '视频加载失败')}：${data.details || data.type}`)
      })
      hls.loadSource(source.streamUrl)
      hls.attachMedia(video)
    } else {
      video.src = source.streamUrl
    }
    const onLoaded = () => {
      const seekMs = pendingSeekRef.current
      pendingSeekRef.current = null
      if (seekMs && Number.isFinite(video.duration) && seekMs / 1000 < video.duration - 1) {
        video.currentTime = seekMs / 1000
      }
      if (config.autoPlay) void video.play().catch(() => undefined)
      if (config.startFull && config.autoPlay) void enterFullScreen()
    }
    const onError = () => {
      if (source.type === 'mpd') {
        setError(t('video.dashUnsupported', '该线路为 DASH/MPD 格式，当前浏览器暂不支持，请换一个线路或浏览器'))
      } else if (!Hls.isSupported() && isHls) {
        setError(t('video.hlsUnsupported', '当前浏览器不支持 HLS 播放，请换用 Safari 或其他线路'))
      }
    }
    video.addEventListener('loadedmetadata', onLoaded)
    video.addEventListener('error', onError)
    return () => {
      video.removeEventListener('loadedmetadata', onLoaded)
      video.removeEventListener('error', onError)
      hlsRef.current?.destroy()
      hlsRef.current = null
      video.removeAttribute('src')
      video.load()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, t])

  // 弹幕刷新节拍 / 全屏底部进度条
  useEffect(() => {
    if ((!danmakus.length || !config.danmakuShow) && !isFullScreen) return
    const id = window.setInterval(() => {
      setTimeTick(videoRef.current?.currentTime ?? 0)
    }, danmakus.length && config.danmakuShow ? 250 : 1000)
    return () => window.clearInterval(id)
  }, [danmakus.length, config.danmakuShow, isFullScreen])

  useEffect(() => {
    const onChange = () => {
      const doc = document as FullscreenDocument
      const active = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? doc.msFullscreenElement
      setIsFullScreen(Boolean(active))
      if (!active) setLocked(false)
    }
    const events = ['fullscreenchange', 'webkitfullscreenchange', 'MSFullscreenChange']
    events.forEach(ev => document.addEventListener(ev, onChange))
    return () => events.forEach(ev => document.removeEventListener(ev, onChange))
  }, [])

  const enterFullScreen = useCallback(async () => {
    const stage = stageRef.current as FullscreenElement | null
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    let entered = false
    try {
      const req = stage?.requestFullscreen ?? stage?.webkitRequestFullscreen ?? stage?.msRequestFullscreen
      if (req && stage) {
        await req.call(stage)
        entered = true
      }
    } catch { /* 标准/前缀全屏被拒，继续尝试原生视频全屏 */ }
    if (!entered) {
      try {
        video?.webkitEnterFullscreen?.()
        entered = Boolean(video?.webkitEnterFullscreen)
      } catch { /* ignore */ }
    }
    if (!entered) {
      showTip(t('video.fullscreenUnsupported', '当前浏览器不支持全屏，请用播放器自带全屏按钮'))
      return
    }
    try { await (screen.orientation as unknown as { lock?: (o: string) => Promise<void> })?.lock?.('landscape') } catch { /* ignore */ }
  }, [showTip, t])

  const toggleFullScreen = useCallback(() => {
    const doc = document as FullscreenDocument
    const active = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? doc.msFullscreenElement
    if (active) {
      const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen ?? doc.msExitFullscreen
      try { void exit?.call(doc) } catch { /* ignore */ }
    } else {
      void enterFullScreen()
    }
  }, [enterFullScreen])

  const goChapter = useCallback((index: number) => {
    if (index < 0 || index >= chapters.length || chapters[index]?.isVolume) return
    persist()
    setChapterIndex(index)
    setTocOpen(false)
  }, [chapters, persist])

  const selectVolume = useCallback((idx: number) => {
    if (idx === volumeIdx) return
    const start = volumes[idx].index + 1
    const end = volumes[idx + 1]?.index ?? chapters.length
    const first = chapters.slice(start, end).find(c => !c.isVolume)
    persist()
    setVolumeIdx(idx)
    if (first) setChapterIndex(first.index)
  }, [volumeIdx, volumes, chapters, persist])

  const nextEpisode = useCallback(() => {
    const pos = episodes.findIndex(c => c.index === chapterIndex)
    if (pos >= 0 && pos < episodes.length - 1) { goChapter(episodes[pos + 1].index); return }
    if (volumeIdx >= 0 && volumeIdx < volumes.length - 1) {
      const start = volumes[volumeIdx + 1].index + 1
      const end = volumes[volumeIdx + 2]?.index ?? chapters.length
      const first = chapters.slice(start, end).find(c => !c.isVolume)
      if (first) { persist(); setVolumeIdx(volumeIdx + 1); setChapterIndex(first.index) }
    }
  }, [episodes, chapterIndex, goChapter, volumeIdx, volumes, chapters, persist])

  const prevEpisode = useCallback(() => {
    const pos = episodes.findIndex(c => c.index === chapterIndex)
    if (pos > 0) { goChapter(episodes[pos - 1].index); return }
    if (volumeIdx > 0) {
      const start = volumes[volumeIdx - 1].index + 1
      const end = volumes[volumeIdx].index
      const last = [...chapters.slice(start, end)].reverse().find(c => !c.isVolume)
      if (last) { persist(); setVolumeIdx(volumeIdx - 1); setChapterIndex(last.index) }
    }
  }, [episodes, chapterIndex, goChapter, volumeIdx, volumes, chapters, persist])

  const cycleSpeed = useCallback(() => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]
    setSpeed(next)
    if (videoRef.current) videoRef.current.playbackRate = next
    showTip(`${next}x`)
  }, [speed, showTip])

  const startLongPress = useCallback(() => {
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = window.setTimeout(() => {
      if (videoRef.current) videoRef.current.playbackRate = config.longPressSpeed
      setLongPressActive(true)
    }, 450)
  }, [config.longPressSpeed])

  const endLongPress = useCallback(() => {
    if (longPressTimerRef.current) { window.clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null }
    if (longPressActive && videoRef.current) videoRef.current.playbackRate = speed
    setLongPressActive(false)
  }, [longPressActive, speed])

  useEffect(() => () => {
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current)
    if (tipTimerRef.current) window.clearTimeout(tipTimerRef.current)
  }, [])

  const activeDanmaku = useMemo(() => {
    if (!config.danmakuShow || !danmakus.length) return []
    return danmakus
      .filter(d => d.time >= timeTick - 0.3 && d.time <= timeTick + 0.8)
      .slice(0, 8)
  }, [danmakus, timeTick, config.danmakuShow])

  const episodeIndexInList = episodes.findIndex(c => c.index === chapterIndex)

  return (
    <main className={`video-workspace theme-${theme}`}>
      <header className="reader-header video-header">
        <div className="reader-header-left">
          <button type="button" className="reader-icon-button" aria-label={t('audiobook.back', '返回')} title={t('audiobook.back', '返回')} onClick={handleClose}>
            <Icon name="arrowLeft" />
          </button>
          <button type="button" className="reader-icon-button" aria-label={t('reader.catalog', '目录')} title={t('reader.catalog', '目录')} onClick={() => setTocOpen(true)}>
            <Icon name="list" />
          </button>
        </div>
        <strong className="reader-header-title" title={activeBook.details.name}>{activeBook.details.name}</strong>
        <div className="reader-header-actions">
          <button type="button" className="reader-icon-button" aria-label={t('video.settings', '播放设置')} title={t('video.settings', '播放设置')} onClick={() => setSettingsOpen(true)}>
            <Icon name="settings" />
          </button>
          <button type="button" className="reader-icon-button" aria-label={t('common.more', '更多')} title={t('common.more', '更多')} onClick={() => setMenuOpen(v => !v)}>
            <Icon name="more" />
          </button>
          {menuOpen && (
            <div className="video-more-menu" onClick={() => setMenuOpen(false)}>
              <button type="button" disabled={!source?.url} onClick={() => {
                if (source?.url) void navigator.clipboard?.writeText(source.url).then(() => showTip(t('video.urlCopied', '已复制播放地址'))).catch(() => undefined)
              }}>{t('video.copyUrl', '复制播放地址')}</button>
              <button type="button" disabled={!source?.url} onClick={() => {
                if (source?.url) window.open(source.url, '_blank', 'noopener,noreferrer')
              }}>{t('video.openExternal', '用其他播放器打开')}</button>
              <button type="button" disabled={!source} onClick={() => {
                const v = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }) | null
                void v?.requestPictureInPicture?.().catch(() => showTip(t('video.pipUnsupported', '当前浏览器不支持画中画')))
              }}>{t('video.pip', '悬浮小窗播放')}</button>
              <button type="button" onClick={() => setReloadSeq(n => n + 1)}>{t('audiobook.retry', '重新加载')}</button>
            </div>
          )}
        </div>
      </header>

      <div className="video-scroll">
        <section
          ref={stageRef}
          className={`video-stage ${videoRatio !== null && videoRatio < 1 ? 'is-portrait' : ''} ${isFullScreen ? 'is-fullscreen' : ''} ${locked ? 'is-locked' : ''}`}
          style={!isFullScreen && videoRatio ? ({ '--video-ratio': String(videoRatio) } as CSSProperties) : undefined}
          onPointerDown={startLongPress}
          onPointerUp={endLongPress}
          onPointerLeave={endLongPress}
          onPointerCancel={endLongPress}
        >
          {loading && (
            <div className="video-placeholder">
              <div className="reader-loading-badge">
                <span className="reader-loading-spinner-ring" />
                {t('video.loading', '正在解析视频地址')}
              </div>
            </div>
          )}
          {!loading && error && (
            <div className="video-placeholder video-error-box" role="alert">
              <p className="reader-error">{error}</p>
              <div className="manga-error-actions">
                <button type="button" className="subtle-button" onClick={() => setReloadSeq(n => n + 1)}>{t('audiobook.retry', '重试')}</button>
                <button type="button" className="subtle-button" onClick={nextEpisode}>{t('video.nextEpisode', '下一集')}</button>
              </div>
            </div>
          )}
          {!loading && !error && source && (
            <video
              ref={videoRef}
              className="video-element"
              controls={!isFullScreen || !locked}
              playsInline
              preload="metadata"
              onLoadedMetadata={e => {
                const v = e.currentTarget
                if (v.videoWidth > 0 && v.videoHeight > 0) setVideoRatio(v.videoWidth / v.videoHeight)
              }}
              onTimeUpdate={() => {
                if (Date.now() - lastSavedRef.current >= PROGRESS_SAVE_INTERVAL_MS) persist()
              }}
              onPause={persist}
              onEnded={() => { persist(); nextEpisode() }}
            />
          )}
          {config.danmakuShow && danmakus.length > 0 && !loading && !error && (
            <div className="video-danmaku-layer" aria-hidden>
              {activeDanmaku.map((d, i) => (
                <span
                  key={`${d.key}-${Math.floor(d.time)}`}
                  className="video-danmaku-item"
                  style={{ top: `${8 + (i % 6) * 13}%`, color: d.color, animationDelay: `${(i % 3) * 0.12}s` }}
                >{d.text}</span>
              ))}
            </div>
          )}
          {infoTip && <div className="video-tip">{infoTip}</div>}
          {isFullScreen && !locked && (
            <div className="video-fullscreen-toolbar">
              <button type="button" className="video-tool-btn" onClick={prevEpisode} title={t('reader.prevChapter', '上一章')}><Icon name="skipBack" /></button>
              <button type="button" className="video-tool-btn" onClick={cycleSpeed} title={t('video.speed', '倍速')}>{speed}x</button>
              {danmakus.length > 0 && (
                <button type="button" className="video-tool-btn" onClick={() => updateConfig({ danmakuShow: !config.danmakuShow })} title={t('video.danmaku', '弹幕')}>
                  <Icon name={config.danmakuShow ? 'eye' : 'eyeOff'} />
                </button>
              )}
              <button type="button" className="video-tool-btn" onClick={() => setLocked(true)} title={t('video.lockScreen', '锁屏')}><Icon name="lock" /></button>
              <button type="button" className="video-tool-btn" onClick={toggleFullScreen} title={t('video.exitFullscreen', '退出全屏')}><Icon name="close" /></button>
            </div>
          )}
          {isFullScreen && locked && (
            <button type="button" className="video-unlock-btn" onClick={() => setLocked(false)} title={t('video.unlockScreen', '解锁')}>
              <Icon name="lock" />
            </button>
          )}
          {isFullScreen && config.fullBottomProgressBar && (
            <div className="video-bottom-progress"><span style={{ width: `${Math.min(100, (videoRef.current?.duration ? (timeTick / videoRef.current.duration) * 100 : 0)).toFixed(1)}%` }} /></div>
          )}
        </section>

        {!isFullScreen && (
          <>
            <section className="video-info-card">
              {activeBook.details.coverUrl && (
                <img
                  className="video-cover"
                  src={imageCandidates(activeBook.details.coverUrl)[0]}
                  alt={activeBook.details.name}
                  loading="lazy"
                  onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                />
              )}
              <div className="video-info-body">
                <div className="video-info-title">{activeBook.details.name}</div>
                {activeBook.details.author && <div className="video-info-author">{activeBook.details.author}</div>}
                {activeBook.details.intro && (
                  <>
                    <div className={`video-info-intro ${introOpen ? 'expanded' : ''}`}>{activeBook.details.intro}</div>
                    <button type="button" className="video-intro-toggle" onClick={() => setIntroOpen(v => !v)}>
                      {introOpen ? t('video.collapseIntro', '收起简介') : t('video.expandIntro', '展开简介')}
                    </button>
                  </>
                )}
              </div>
            </section>

            <section className="video-episode-section">
              {volumes.length > 0 && (
                <div className="video-volume-row">
                  {volumes.map((v, idx) => (
                    <button
                      key={v.index}
                      type="button"
                      className={`video-chip video-chip-volume ${idx === volumeIdx ? 'active' : ''}`}
                      onClick={() => selectVolume(idx)}
                      title={v.title}
                    >{v.title}</button>
                  ))}
                </div>
              )}
              <div className="video-episode-row">
                <div className="video-episode-scroller">
                  {episodes.map((c, idx) => (
                    <button
                      key={c.index}
                      type="button"
                      className={`video-chip ${idx === episodeIndexInList ? 'active' : ''}`}
                      onClick={() => goChapter(c.index)}
                      title={c.title}
                    >{c.title}</button>
                  ))}
                </div>
                <button type="button" className="video-toc-trigger" onClick={() => setTocOpen(true)} title={t('reader.catalog', '目录')}>
                  <Icon name="list" /> <span>{t('reader.catalog', '目录')}</span>
                </button>
              </div>
              <div className="video-control-row">
                <button type="button" className="subtle-button" disabled={episodeIndexInList <= 0 && volumeIdx <= 0} onClick={prevEpisode}>
                  <Icon name="arrowLeft" /> {t('video.prevEpisode', '上一集')}
                </button>
                <span className="video-chapter-title" title={chapter?.title ?? ''}>{chapter?.title ?? ''}</span>
                <button type="button" className="subtle-button" disabled={!source} onClick={cycleSpeed} title={t('video.speed', '倍速')}>{speed}x</button>
                <button type="button" className="subtle-button" onClick={toggleFullScreen} title={t('video.fullscreen', '全屏')}><Icon name="share" /> {t('video.fullscreen', '全屏')}</button>
                <button type="button" className="subtle-button" disabled={episodeIndexInList < 0 || episodeIndexInList >= episodes.length - 1} onClick={nextEpisode}>
                  {t('video.nextEpisode', '下一集')} <Icon name="arrowRight" />
                </button>
              </div>
            </section>
          </>
        )}
      </div>

      {settingsOpen && (
        <div className="drawer-overlay" onClick={() => setSettingsOpen(false)}>
          <section className="video-settings-dialog" onClick={e => e.stopPropagation()}>
            <header className="drawer-header">
              <div className="drawer-title">{t('video.settings', '播放设置')}</div>
              <button type="button" className="reader-icon-button" aria-label={t('common.close', '关闭')} onClick={() => setSettingsOpen(false)}><Icon name="close" /></button>
            </header>
            <label className="video-setting-row">
              <span>{t('video.autoPlay', '自动播放')}</span>
              <input type="checkbox" checked={config.autoPlay} onChange={e => updateConfig({ autoPlay: e.target.checked })} />
            </label>
            <label className="video-setting-row">
              <span>{t('video.startFull', '直接全屏（需开启自动播放）')}</span>
              <input type="checkbox" disabled={!config.autoPlay} checked={config.startFull} onChange={e => updateConfig({ startFull: e.target.checked })} />
            </label>
            <label className="video-setting-row">
              <span>{t('video.fullBottomProgressBar', '全屏底部进度条')}</span>
              <input type="checkbox" checked={config.fullBottomProgressBar} onChange={e => updateConfig({ fullBottomProgressBar: e.target.checked })} />
            </label>
            <label className="video-setting-row">
              <span>{t('video.longPressSpeed', '长按倍速')}</span>
              <select value={config.longPressSpeed} onChange={e => updateConfig({ longPressSpeed: Number(e.target.value) })}>
                {[2, 3, 4, 5].map(v => <option key={v} value={v}>{v}x</option>)}
              </select>
            </label>
            {danmakus.length > 0 && (
              <label className="video-setting-row">
                <span>{t('video.danmaku', '弹幕')}</span>
                <input type="checkbox" checked={config.danmakuShow} onChange={e => updateConfig({ danmakuShow: e.target.checked })} />
              </label>
            )}
          </section>
        </div>
      )}

      {tocOpen && (
        <div className="drawer-overlay" onClick={() => setTocOpen(false)}>
          <aside className="drawer-panel" onClick={e => e.stopPropagation()}>
            <header className="drawer-header">
              <div className="drawer-title">{t('reader.catalog', '目录')} ({episodes.length})</div>
              <div className="drawer-header-actions">
                <button type="button" className="reader-icon-button" aria-label={t('common.close', '关闭')} onClick={() => setTocOpen(false)}>
                  <Icon name="close" />
                </button>
              </div>
            </header>
            <div className="chapter-search">
              <input value={chapterQuery} onChange={e => setChapterQuery(e.target.value)} placeholder={t('video.searchChapters', '搜索章节')} />
            </div>
            <VirtualChapterList
              chapters={filteredChapters}
              activeChapterIndex={chapterIndex}
              onSelect={index => goChapter(index)}
            />
          </aside>
        </div>
      )}
    </main>
  )
}

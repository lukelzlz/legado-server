import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { Chapter } from '../../../../api'
import { imageCandidates } from '../../../../imageUrls'
import { stripIllustrations } from '../../../../inlineIllustrations'
import { findFirstFullyVisibleParagraphIndex, type ViewportBounds } from '../../../../readerInteractions'
import type { IndexedChapterContent } from '../../../../readerProgressAnchor'
import type { ReaderSettings, TtsEngineType } from '../../../../readerSettings'
import { toast } from '../../../../Toast'
import {
  HttpAudioTtsEngine,
  isPlayInterruptedError,
  WebSpeechEngine,
  type ITtsEngine,
  type TtsPlayState,
  type TtsSpeakMode,
} from '../../../../ttsEngine'
import type { SleepTimerOption } from '../../../../TtsSettingsModal'
import { processChapterForTts, type TtsChapterData } from '../../../../ttsTextProcessor'
import type { CurrentReadingPosition, OpenBook } from '../types'

export interface UseReaderTtsOptions {
  currentBook: OpenBook
  bookName: string
  chapter: Chapter | undefined
  chapterIndex: number
  setChapterIndex: Dispatch<SetStateAction<number>>
  settings: ReaderSettings
  onSettingsChange: (next: ReaderSettings) => void
  content: string
  loading: boolean
  loadedChapterUrl: string
  paragraphs: string[]
  scrollChapters: Map<number, IndexedChapterContent>
  scrollWindowRef: MutableRefObject<HTMLDivElement | null>
  scrollSectionRefs: MutableRefObject<Map<number, HTMLElement>>
  viewportRef: MutableRefObject<HTMLDivElement | null>
  bodyRef: MutableRefObject<HTMLDivElement | null>
  stride: number
  pageCount: number
  setPageIndex: Dispatch<SetStateAction<number>>
  currentRef: MutableRefObject<CurrentReadingPosition | null>
  streamAdvanceRef: MutableRefObject<boolean>
  autoPlayNextChapterRef: MutableRefObject<boolean>
  persist: () => void
  changeChapter: (nextIndex: number, targetPage?: 'first' | 'last' | 'auto') => void
  preloadNextChapter: (index: number) => void
}

/**
 * Headless TTS controller for Novel Reader:
 * - Strips illustrations before TTS chunking (`stripIllustrations(paragraphs)`)
 * - Strictly guards paragraph click (`if (!ttsActive) return`)
 * - Silences `AbortError` (`isPlayInterruptedError`)
 * - Strictly checks `loadedChapterUrl === chapter?.url` before auto-playing next chapter
 * - 5-chunk lookahead prefetch + MediaSession + Wake Lock + Offline Web Speech fallback
 */
export function useReaderTts({
  currentBook,
  bookName,
  chapter,
  chapterIndex,
  setChapterIndex,
  settings,
  onSettingsChange,
  content,
  loading,
  loadedChapterUrl,
  paragraphs,
  scrollChapters,
  scrollWindowRef,
  scrollSectionRefs,
  viewportRef,
  bodyRef,
  stride,
  pageCount,
  setPageIndex,
  currentRef,
  streamAdvanceRef,
  autoPlayNextChapterRef,
  persist,
  changeChapter,
  preloadNextChapter,
}: UseReaderTtsOptions) {
  const { t } = useTranslation()

  const [ttsActive, setTtsActive] = useState(false)
  const [ttsPlayState, setTtsPlayState] = useState<TtsPlayState>('idle')
  const [currentChunkIndex, setCurrentChunkIndex] = useState(0)
  const [sleepTimer, setSleepTimer] = useState<SleepTimerOption>('off')
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null)
  const [offlineTtsConfirmOpen, setOfflineTtsConfirmOpen] = useState(false)

  const webSpeechEngineRef = useRef<WebSpeechEngine | null>(null)
  const httpAudioEngineRef = useRef<HttpAudioTtsEngine | null>(null)
  const wakeLockRef = useRef<WakeLockSentinel | null>(null)
  const playTtsChunkRef = useRef<(idx: number, mode?: TtsSpeakMode) => void>(() => undefined)

  const ttsData: TtsChapterData = useMemo(() => {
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

  const playTtsChunk = useCallback((idx: number, mode: TtsSpeakMode = 'replace') => {
    if (!ttsData.chunks || ttsData.chunks.length === 0) return
    if (idx < 0) idx = 0
    if (idx >= ttsData.chunks.length) {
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
      err => {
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
  }, [
    autoPlayNextChapterRef,
    changeChapter,
    chapterIndex,
    currentBook.chapters,
    currentRef,
    getTtsEngine,
    persist,
    preloadNextChapter,
    scrollChapters,
    setChapterIndex,
    settings,
    sleepTimer,
    stopTts,
    streamAdvanceRef,
    t,
    ttsData,
  ])

  playTtsChunkRef.current = playTtsChunk

  const getInitialTtsChunkIndex = useCallback((): number => {
    if (!ttsData.chunks || ttsData.chunks.length === 0) return 0

    const viewport = settings.pageMode === 'paginate' ? viewportRef.current : scrollWindowRef.current
    if (!viewport) return 0
    const viewportBounds: ViewportBounds = viewport.getBoundingClientRect()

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
  }, [bodyRef, chapterIndex, scrollSectionRefs, scrollWindowRef, settings.pageMode, ttsData.chunks, viewportRef])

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

  const confirmOfflineWebSpeech = useCallback(() => {
    setOfflineTtsConfirmOpen(false)
    onSettingsChange({ ...settings, ttsEngine: 'webSpeech' })
    setTtsActive(true)
    const startIdx = getInitialTtsChunkIndex()
    playTtsChunk(startIdx)
  }, [getInitialTtsChunkIndex, onSettingsChange, playTtsChunk, settings])

  const handleParagraphClick = useCallback((pIdx: number) => {
    if (!ttsActive) return
    const targetChunk = ttsData.chunks.find(c => c.paragraphIndex === pIdx)
    if (targetChunk) {
      playTtsChunk(targetChunk.globalIndex)
    }
  }, [ttsData.chunks, ttsActive, playTtsChunk])

  const handlePrevChunk = useCallback(() => {
    playTtsChunk(Math.max(0, currentChunkIndex - 1))
  }, [currentChunkIndex, playTtsChunk])

  const handleNextChunk = useCallback(() => {
    playTtsChunk(Math.min(ttsData.chunks.length - 1, currentChunkIndex + 1))
  }, [currentChunkIndex, ttsData.chunks.length, playTtsChunk])

  const handlePrevChapterTts = useCallback(() => {
    if (chapterIndex > 0) {
      persist()
      autoPlayNextChapterRef.current = true
      changeChapter(chapterIndex - 1)
    }
  }, [autoPlayNextChapterRef, changeChapter, chapterIndex, persist])

  const handleNextChapterTts = useCallback(() => {
    if (chapterIndex < currentBook.chapters.length - 1) {
      persist()
      autoPlayNextChapterRef.current = true
      changeChapter(chapterIndex + 1)
    }
  }, [autoPlayNextChapterRef, changeChapter, chapterIndex, currentBook.chapters.length, persist])

  // Stop TTS on unmount
  useEffect(() => () => {
    stopAllEngines()
  }, [stopAllEngines])

  // Auto-play next chapter only when loadedChapterUrl strictly matches chapter?.url
  useEffect(() => {
    if (!content || loading || loadedChapterUrl !== chapter?.url) return
    if (autoPlayNextChapterRef.current) {
      autoPlayNextChapterRef.current = false
      setTtsActive(true)
      playTtsChunkRef.current(0, 'continue')
    }
  }, [autoPlayNextChapterRef, content, loading, loadedChapterUrl, chapter?.url])

  // Sleep timer countdown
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
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !ttsActive) return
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
  }, [
    ttsActive,
    ttsPlayState,
    chapter?.title,
    bookName,
    currentBook.details.author,
    currentBook.details.name,
    currentBook.details.coverUrl,
    resumeTts,
    pauseTts,
    handlePrevChunk,
    handleNextChunk,
    t,
  ])

  // Wake Lock API integration
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return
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

  // Auto-scroll / highlight follower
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
  }, [activeParagraphIndex, bodyRef, chapterIndex, pageCount, scrollSectionRefs, scrollWindowRef, setPageIndex, settings.pageMode, stride, ttsActive])

  return {
    ttsActive,
    ttsPlayState,
    ttsData,
    currentChunk,
    currentChunkIndex,
    activeParagraphIndex,
    activeSentenceText,
    sleepTimer,
    setSleepTimer,
    remainingSeconds,
    offlineTtsConfirmOpen,
    setOfflineTtsConfirmOpen,
    stopAllEngines,
    stopTts,
    toggleTts,
    confirmOfflineWebSpeech,
    handleParagraphClick,
    handlePrevChunk,
    handleNextChunk,
    handlePrevChapterTts,
    handleNextChapterTts,
  }
}

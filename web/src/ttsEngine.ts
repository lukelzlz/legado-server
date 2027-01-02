import { api, TtsSpeakRequest } from './api'
import { ensureValidTtsSettings, ReaderSettings } from './readerSettings'

export type TtsPlayState = 'idle' | 'buffering' | 'playing' | 'paused'
export type TtsSpeakMode = 'replace' | 'continue'
export type TtsChunkContext = {
  chunkId?: string
  chapterIndex?: number
  paragraphIndex?: number
}

/**
 * Guard: returns true only if the text has >= 1 meaningful character after stripping
 * punctuation, quotes, and brackets. Prevents sending bare quotes/punctuation like `"` or `。`
 * to the TTS backend (which would return 0-byte audio), while still speaking single-character
 * interjections like `唔...` or `呕”`.
 */
function isEffectiveText(text: string): boolean {
  if (!text) return false
  // Strip all punctuation, CJK brackets, quotes, whitespace
  const stripped = text.replace(
    /[\s\u0000-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u00BF\u2000-\u206F\u2018\u2019\u201C\u201D\u3000-\u303F\uFF00-\uFFEF]/g,
    '',
  )
  return stripped.length >= 1
}

export interface ITtsEngine {
  speak(
    text: string,
    settings: ReaderSettings,
    onEnd: () => void,
    onError: (err: Error) => void,
    mode?: TtsSpeakMode,
    context?: TtsChunkContext,
  ): void
  pause(): void
  resume(): void
  stop(): void
}

/**
 * Web Speech API local engine
 */
export class WebSpeechEngine implements ITtsEngine {
  private currentUtterance: SpeechSynthesisUtterance | null = null
  private watchdogTimer: number | null = null
  private onEndCb: (() => void) | null = null
  private onErrorCb: ((err: Error) => void) | null = null

  speak(
    text: string,
    settings: ReaderSettings,
    onEnd: () => void,
    onError: (err: Error) => void,
    _mode: TtsSpeakMode = 'replace',
    _context?: TtsChunkContext,
  ): void {
    this.stop()
    if (!('speechSynthesis' in window)) {
      onError(new Error('当前浏览器不支持 Web Speech 语音合成'))
      return
    }

    this.onEndCb = onEnd
    this.onErrorCb = onError

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.rate = Math.max(0.5, Math.min(2.5, settings.ttsSpeed))
    utterance.pitch = Math.max(0.5, Math.min(1.5, settings.ttsPitch))

    // Match voice if selected
    if (settings.ttsVoice) {
      const voices = window.speechSynthesis.getVoices()
      const matched = voices.find(v => v.voiceURI === settings.ttsVoice || v.name === settings.ttsVoice)
      if (matched) {
        utterance.voice = matched
      } else {
        // Fallback to zh-CN if not found
        utterance.lang = 'zh-CN'
      }
    } else {
      utterance.lang = 'zh-CN'
    }

    utterance.onend = () => {
      this.clearWatchdog()
      this.currentUtterance = null
      this.onEndCb?.()
    }

    utterance.onerror = (e) => {
      this.clearWatchdog()
      this.currentUtterance = null
      if (e.error !== 'canceled' && e.error !== 'interrupted') {
        this.onErrorCb?.(new Error(`语音播放异常: ${e.error}`))
      }
    }

    this.currentUtterance = utterance
    window.speechSynthesis.speak(utterance)
    this.startWatchdog()
  }

  pause(): void {
    if ('speechSynthesis' in window && window.speechSynthesis.speaking) {
      window.speechSynthesis.pause()
    }
  }

  resume(): void {
    if ('speechSynthesis' in window && window.speechSynthesis.paused) {
      window.speechSynthesis.resume()
    }
  }

  stop(): void {
    this.clearWatchdog()
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
    this.currentUtterance = null
    this.onEndCb = null
    this.onErrorCb = null
  }

  // Workaround for Chrome 15s pause bug
  private startWatchdog() {
    this.clearWatchdog()
    this.watchdogTimer = window.setInterval(() => {
      if ('speechSynthesis' in window && window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause()
        window.speechSynthesis.resume()
      }
    }, 10000)
  }

  private clearWatchdog() {
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer)
      this.watchdogTimer = null
    }
  }
}

export function isPlayInterruptedError(err: unknown): boolean {
  if (!err) return false
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') return true
  if (err instanceof Error) {
    if (err.name === 'AbortError') return true
    const msg = err.message.toLowerCase()
    if (msg.includes('interrupted by a call to pause') || msg.includes('interrupted by a new load request')) {
      return true
    }
  }
  return false
}

/**
 * HTTP / Edge-TTS audio engine.
 *
 * Each chunk is synthesized to a finite audio blob and played with a regular
 * HTMLAudioElement. The old implementation pointed the element at an endless
 * chunked MP3 response; Chromium/Edge do not start playback until that response
 * ends, so TTS stayed silent. The reader already prefetches the next five
 * chunks, so keep that look-ahead but fetch finite chunks via `/api/tts/speak`.
 */
export class HttpAudioTtsEngine implements ITtsEngine {
  private audio: HTMLAudioElement | null = null
  private current: CurrentAudio | null = null
  private generation = 0
  private itemSequence = 0
  private isPaused = false
  private prefetchJobs = new Map<string, PrefetchJob>()
  private readonly maxPrefetchedAudio = 12

  private getAudio(): HTMLAudioElement {
    if (!this.audio) {
      const audio = new Audio()
      audio.preload = 'auto'
      audio.addEventListener('ended', () => this.handleEnded())
      audio.addEventListener('error', () => this.handleAudioError())
      this.audio = audio
    }
    return this.audio
  }

  async prefetch(text: string, rawSettings: ReaderSettings, context: TtsChunkContext = {}): Promise<void> {
    const clean = text.trim()
    if (!isEffectiveText(clean)) return
    const settings = ensureValidTtsSettings(rawSettings)
    const settingsKey = this.getSettingsKey(settings)
    const id = context.chunkId || `client-${++this.itemSequence}`
    if (this.current?.id === id) return
    const existing = this.prefetchJobs.get(id)
    if (existing) {
      if (existing.settingsKey === settingsKey) {
        await existing.promise.then(() => undefined, () => undefined)
        return
      }
      this.prefetchJobs.delete(id)
      this.disposeJob(existing)
    }
    const job = this.startFetch(id, clean, settings, settingsKey)
    this.prefetchJobs.set(id, job)
    this.evictOldPrefetch()
    await job.promise.then(() => undefined, () => undefined)
  }

  speak(
    text: string,
    rawSettings: ReaderSettings,
    onEnd: () => void,
    onError: (err: Error) => void,
    mode: TtsSpeakMode = 'replace',
    context: TtsChunkContext = {},
  ): void {
    const clean = text.trim()
    if (!isEffectiveText(clean)) {
      setTimeout(onEnd, 0)
      return
    }
    const settings = ensureValidTtsSettings(rawSettings)
    const settingsKey = this.getSettingsKey(settings)
    const id = context.chunkId || `client-${++this.itemSequence}`
    const generation = ++this.generation
    this.resetCurrent()
    if (mode === 'replace') this.clearPrefetched()
    this.isPaused = false

    let job = this.prefetchJobs.get(id)
    if (job) {
      this.prefetchJobs.delete(id)
      if (job.settingsKey !== settingsKey || job.controller.signal.aborted) {
        this.disposeJob(job)
        job = undefined
      }
    }
    if (!job) job = this.startFetch(id, clean, settings, settingsKey)

    const current: CurrentAudio = { id, generation, onEnd, onError, job, url: null }
    this.current = current
    job.promise.then(url => {
      if (current.generation !== this.generation || this.current !== current) {
        URL.revokeObjectURL(url)
        return
      }
      current.url = url
      this.playCurrent(current)
    }).catch(error => {
      if (current.generation !== this.generation || this.current !== current) return
      if (isPlayInterruptedError(error)) return
      this.current = null
      this.disposeJob(current.job)
      onError(error instanceof Error ? error : new Error('TTS 合成失败'))
    })
  }

  pause(): void {
    this.isPaused = true
    this.audio?.pause()
  }

  resume(): void {
    this.isPaused = false
    const current = this.current
    if (!current?.url) return
    const audio = this.getAudio()
    if (audio.src !== current.url) audio.src = current.url
    void audio.play().catch(error => {
      if (this.current !== current || isPlayInterruptedError(error)) return
      this.current = null
      this.disposeJob(current.job)
      current.onError(error instanceof Error ? error : new Error('音频播放失败'))
    })
  }

  stop(): void {
    this.generation++
    this.isPaused = false
    this.clearPrefetched()
    this.resetCurrent()
  }

  clearPreloadCache(): void {
    this.clearPrefetched()
  }

  private startFetch(id: string, text: string, settings: ReaderSettings, settingsKey: string): PrefetchJob {
    const controller = new AbortController()
    const job: PrefetchJob = { settingsKey, controller, promise: Promise.resolve(''), url: null }
    job.promise = api.fetchTtsAudioBlob(this.createRequest(text, settings), controller.signal).then(blob => {
      if (controller.signal.aborted) throw abortError()
      const url = URL.createObjectURL(blob)
      job.url = url
      return url
    }).catch(error => {
      if (this.prefetchJobs.get(id) === job) this.prefetchJobs.delete(id)
      throw error
    })
    void job.promise.catch(() => undefined)
    return job
  }

  private playCurrent(current: CurrentAudio): void {
    if (!current.url) return
    const audio = this.getAudio()
    audio.src = current.url
    if (this.isPaused) return
    void audio.play().catch(error => {
      if (current.generation !== this.generation || this.current !== current) return
      if (isPlayInterruptedError(error)) return
      this.current = null
      this.disposeJob(current.job)
      current.onError(error instanceof Error ? error : new Error('音频播放失败'))
    })
  }

  private handleEnded(): void {
    const current = this.current
    if (!current) return
    this.current = null
    this.releaseCurrent(current)
    current.onEnd()
  }

  private handleAudioError(): void {
    const current = this.current
    if (!current) return
    this.current = null
    this.releaseCurrent(current)
    current.onError(new Error(this.audio?.error?.message || '音频播放失败'))
  }

  private releaseCurrent(current: CurrentAudio): void {
    this.disposeJob(current.job)
    if (current.url) {
      URL.revokeObjectURL(current.url)
      current.url = null
    }
    this.audio?.pause()
  }

  private resetCurrent(): void {
    const current = this.current
    if (!current) return
    this.current = null
    this.releaseCurrent(current)
    if (this.audio) {
      this.audio.pause()
      this.audio.removeAttribute('src')
      this.audio.load()
    }
  }

  private clearPrefetched(): void {
    for (const job of this.prefetchJobs.values()) this.disposeJob(job)
    this.prefetchJobs.clear()
  }

  private disposeJob(job: PrefetchJob): void {
    job.controller.abort()
    if (job.url) {
      URL.revokeObjectURL(job.url)
      job.url = null
    }
  }

  private evictOldPrefetch(): void {
    while (this.prefetchJobs.size > this.maxPrefetchedAudio) {
      const first = this.prefetchJobs.keys().next().value
      if (!first) break
      const job = this.prefetchJobs.get(first)
      this.prefetchJobs.delete(first)
      if (job) this.disposeJob(job)
    }
  }

  private createRequest(text: string, settings: ReaderSettings): TtsSpeakRequest {
    return {
      text,
      voice: settings.ttsVoice || 'zh-CN-XiaoxiaoNeural',
      rate: Math.round((settings.ttsSpeed - 1.0) * 100),
      pitch: Math.round((settings.ttsPitch - 1.0) * 50),
      engine: settings.ttsEngine,
      customUrl: settings.ttsCustomUrl || undefined,
      customHeader: settings.ttsCustomHeader || undefined,
      customMethod: settings.ttsCustomMethod || undefined,
      customBody: settings.ttsCustomBody || undefined,
      httpTtsId: settings.ttsHttpTtsId,
    }
  }

  private getSettingsKey(settings: ReaderSettings): string {
    return `${settings.ttsEngine}:${settings.ttsVoice}:${settings.ttsSpeed}:${settings.ttsPitch}:${settings.ttsHttpTtsId}:${settings.ttsCustomUrl}:${settings.ttsCustomHeader}:${settings.ttsCustomMethod}:${settings.ttsCustomBody}`
  }
}

type PrefetchJob = {
  settingsKey: string
  controller: AbortController
  promise: Promise<string>
  url: string | null
}

type CurrentAudio = {
  id: string
  generation: number
  onEnd: () => void
  onError: (err: Error) => void
  job: PrefetchJob
  url: string | null
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}
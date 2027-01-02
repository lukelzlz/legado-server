import test from 'node:test'
import assert from 'node:assert/strict'
import { HttpAudioTtsEngine, isPlayInterruptedError } from '../src/ttsEngine'
import { defaultReaderSettings } from '../src/readerSettings'

class FakeAudio {
  static instances: FakeAudio[] = []
  static playError: Error | null = null
  src = ''
  preload = ''
  playbackRate = 1
  currentTime = 0
  paused = true
  private listeners = new Map<string, Array<() => void>>()

  constructor() {
    FakeAudio.instances.push(this)
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  pause() {
    this.paused = true
  }

  play() {
    this.paused = false
    if (FakeAudio.playError) return Promise.reject(FakeAudio.playError)
    return Promise.resolve()
  }

  removeAttribute(name: string) {
    if (name === 'src') this.src = ''
  }

  load() {
    this.paused = true
  }

  emit(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

const settings = { ...defaultReaderSettings, ttsEngine: 'edge' as const }
const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeout = 2000) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('等待条件超时')
    await wait(5)
  }
}

function installAudio() {
  const originalAudio = globalThis.Audio
  Object.assign(globalThis, { Audio: FakeAudio })
  FakeAudio.instances = []
  FakeAudio.playError = null
  return () => {
    Object.assign(globalThis, { Audio: originalAudio })
    FakeAudio.instances = []
    FakeAudio.playError = null
  }
}

test('HTTP TTS fetches finite audio per chunk and advances on ended', async t => {
  const restoreAudio = installAudio()
  const originalFetch = globalThis.fetch
  const requests: string[] = []
  let fetchCount = 0
  Object.assign(globalThis, {
    fetch: async (input: RequestInfo | URL) => {
      requests.push(String(input))
      fetchCount++
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    },
  })
  t.after(() => {
    restoreAudio()
    Object.assign(globalThis, { fetch: originalFetch })
  })

  const engine = new HttpAudioTtsEngine()
  let ended = 0
  const errors: Error[] = []
  engine.speak('第一句测试内容。', settings, () => { ended++ }, error => errors.push(error), 'replace', {
    chunkId: 'chunk-1', chapterIndex: 2, paragraphIndex: 0,
  })
  await waitFor(() => FakeAudio.instances.length === 1 && FakeAudio.instances[0].src.length > 0)

  assert.equal(fetchCount, 1)
  assert.equal(requests[0], '/api/tts/speak')
  assert.equal(FakeAudio.instances.length, 1)
  assert.equal(FakeAudio.instances[0].src.startsWith('blob:'), true)
  assert.equal(FakeAudio.instances[0].paused, false)
  assert.equal(errors.length, 0)

  FakeAudio.instances[0].emit('ended')
  assert.equal(ended, 1)
})

test('HTTP TTS prefetch feeds the next chunk without another request', async t => {
  const restoreAudio = installAudio()
  const originalFetch = globalThis.fetch
  let fetchCount = 0
  Object.assign(globalThis, {
    fetch: async () => {
      fetchCount++
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    },
  })
  t.after(() => {
    restoreAudio()
    Object.assign(globalThis, { fetch: originalFetch })
  })

  const engine = new HttpAudioTtsEngine()
  engine.speak('第一句测试内容。', settings, () => undefined, () => undefined, 'replace', { chunkId: 'chunk-1' })
  await waitFor(() => FakeAudio.instances.length === 1 && FakeAudio.instances[0].src.length > 0)
  assert.equal(fetchCount, 1)

  const prefetched = engine.prefetch('第二句测试内容。', settings, { chunkId: 'chunk-2' })
  await prefetched
  assert.equal(fetchCount, 2)
  assert.equal(FakeAudio.instances.length, 1)

  engine.speak('第二句测试内容。', settings, () => undefined, () => undefined, 'continue', { chunkId: 'chunk-2' })
  await waitFor(() => FakeAudio.instances[0].src.length > 0)
  await wait(20)
  assert.equal(fetchCount, 2)
  assert.equal(FakeAudio.instances.length, 1)
})

test('HTTP TTS pause and resume control the current audio element', async t => {
  const restoreAudio = installAudio()
  const originalFetch = globalThis.fetch
  Object.assign(globalThis, {
    fetch: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
  })
  t.after(() => {
    restoreAudio()
    Object.assign(globalThis, { fetch: originalFetch })
  })

  const engine = new HttpAudioTtsEngine()
  engine.speak('暂停恢复测试。', settings, () => undefined, () => undefined, 'replace', { chunkId: 'chunk-pause' })
  await waitFor(() => FakeAudio.instances.length === 1 && FakeAudio.instances[0].src.length > 0)

  engine.pause()
  assert.equal(FakeAudio.instances[0].paused, true)
  engine.resume()
  await wait(20)
  assert.equal(FakeAudio.instances[0].paused, false)
})

test('HTTP TTS stop clears playback and suppresses ended callbacks', async t => {
  const restoreAudio = installAudio()
  const originalFetch = globalThis.fetch
  Object.assign(globalThis, {
    fetch: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
  })
  t.after(() => {
    restoreAudio()
    Object.assign(globalThis, { fetch: originalFetch })
  })

  const engine = new HttpAudioTtsEngine()
  let ended = 0
  engine.speak('停止测试内容。', settings, () => { ended++ }, () => undefined, 'replace', { chunkId: 'chunk-stop' })
  await waitFor(() => FakeAudio.instances.length === 1 && FakeAudio.instances[0].src.length > 0)

  engine.stop()
  FakeAudio.instances[0].emit('ended')
  assert.equal(ended, 0)
  assert.equal(FakeAudio.instances[0].paused, true)
  assert.equal(FakeAudio.instances[0].src, '')
})

test('HTTP TTS reports a failed finite audio fetch', async t => {
  const restoreAudio = installAudio()
  const originalFetch = globalThis.fetch
  Object.assign(globalThis, {
    fetch: async () => new Response(JSON.stringify({ message: '语音合成失败' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    }),
  })
  t.after(() => {
    restoreAudio()
    Object.assign(globalThis, { fetch: originalFetch })
  })

  const engine = new HttpAudioTtsEngine()
  const errors: Error[] = []
  engine.speak('失败测试内容。', settings, () => undefined, error => errors.push(error), 'replace', { chunkId: 'chunk-error' })
  await waitFor(() => errors.length === 1)
  assert.equal(errors[0].message, '语音合成失败')
  assert.equal(FakeAudio.instances.length, 0)
})

test('isPlayInterruptedError correctly detects play interruption errors', () => {
  assert.equal(isPlayInterruptedError(new DOMException('interrupted', 'AbortError')), true)
  assert.equal(isPlayInterruptedError(new Error('The play() request was interrupted by a call to pause().')), true)
  assert.equal(isPlayInterruptedError(new Error('network error')), false)
})

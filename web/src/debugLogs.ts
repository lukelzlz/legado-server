import { getCsrfToken } from './api'

type DebugLogLevel = 'debug' | 'info' | 'warn' | 'error'

export type FrontendDebugLogItem = {
  ts: number
  level: DebugLogLevel
  message: string
  url?: string
  stack?: string
}

const LOCAL_CAPACITY = 500
const FLUSH_INTERVAL_MS = 3000
const MAX_BATCH = 50
const MAX_MSG_CHARS = 4000
const CONFIG_TTL_MS = 60_000

const localRing: FrontendDebugLogItem[] = []
const pendingQueue: FrontendDebugLogItem[] = []
let installed = false
let flushing = false
let flushTimer: number | null = null
let remoteEnabled: boolean | null = null
let remoteCheckedAt = 0

export function setRemoteDebugLogsEnabled(enabled: boolean) {
  remoteEnabled = enabled
  remoteCheckedAt = Date.now()
  if (!enabled) pendingQueue.length = 0
}

async function isRemoteDebugEnabled(): Promise<boolean> {
  const now = Date.now()
  if (remoteEnabled !== null && now - remoteCheckedAt < CONFIG_TTL_MS) {
    return remoteEnabled
  }
  try {
    const resp = await fetch('/api/debug/logs/config', { credentials: 'same-origin' })
    if (!resp.ok) {
      remoteEnabled = false
    } else {
      const data = await resp.json() as { enabled?: boolean }
      remoteEnabled = data?.enabled === true
    }
  } catch {
    remoteEnabled = false
  }
  remoteCheckedAt = now
  return remoteEnabled
}

function formatArg(arg: unknown): string {
  if (typeof arg === 'string') return arg
  if (arg instanceof Error) return arg.stack || arg.message || String(arg)
  try {
    return JSON.stringify(arg)
  } catch {
    return String(arg)
  }
}

function record(level: DebugLogLevel, message: string, stack?: string) {
  const item: FrontendDebugLogItem = {
    ts: Date.now(),
    level,
    message: message.slice(0, MAX_MSG_CHARS),
    url: typeof location !== 'undefined' ? location.href : undefined,
    stack: stack ? stack.slice(0, 8000) : undefined,
  }
  localRing.push(item)
  if (localRing.length > LOCAL_CAPACITY) localRing.shift()
  pendingQueue.push(item)
  if (pendingQueue.length > LOCAL_CAPACITY) pendingQueue.shift()
  scheduleFlush()
}

function scheduleFlush() {
  if (typeof window === 'undefined' || flushTimer !== null) return
  flushTimer = window.setTimeout(() => {
    flushTimer = null
    void flushLogs()
  }, FLUSH_INTERVAL_MS)
}

async function flushLogs() {
  if (flushing || pendingQueue.length === 0) return
  const csrf = getCsrfToken()
  if (!csrf) return
  flushing = true
  try {
    const enabled = await isRemoteDebugEnabled()
    if (!enabled) {
      pendingQueue.length = 0
      return
    }
    const batch = pendingQueue.splice(0, MAX_BATCH)
    const resp = await fetch('/api/debug/logs/frontend', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrf,
      },
      body: JSON.stringify({ entries: batch }),
    })
    if (resp.status === 403) {
      remoteEnabled = false
      remoteCheckedAt = Date.now()
      pendingQueue.length = 0
    }
  } catch {
    // 静默丢弃上报失败，避免产生无限错误递归
  } finally {
    flushing = false
    if (pendingQueue.length > 0 && remoteEnabled !== false) scheduleFlush()
  }
}

/** 安装浏览器端日志采集（独立写入 `/api/debug/logs/frontend`，不影响控制台输出）。 */
export function installFrontendDebugLogger() {
  if (installed || typeof window === 'undefined') return
  installed = true

  ;(window as unknown as { __legadoDebugLogs?: FrontendDebugLogItem[] }).__legadoDebugLogs = localRing

  const origError = console.error.bind(console)
  console.error = (...args: unknown[]) => {
    origError(...args)
    const msg = args.map(formatArg).join(' ')
    const stack = args.find(a => a instanceof Error)?.stack
    record('error', msg, stack)
  }

  const origWarn = console.warn.bind(console)
  console.warn = (...args: unknown[]) => {
    origWarn(...args)
    record('warn', args.map(formatArg).join(' '))
  }

  window.addEventListener('error', event => {
    const err = event.error instanceof Error ? event.error : null
    record('error', event.message || err?.message || 'Uncaught error', err?.stack)
  })

  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason
    const err = reason instanceof Error ? reason : null
    record('error', err ? err.message : `Unhandled rejection: ${formatArg(reason)}`, err?.stack)
  })

  window.addEventListener('pagehide', () => {
    void flushLogs()
  })
}

import { api, ApiRequestError, type SourceHealthCheckItem } from './api'

const HEALTH_BATCH_SIZE = 8
const BATCH_DEADLINE_MS = 15_000

async function requestBatch(batch: string[], signal: AbortSignal) {
  signal.throwIfAborted()
  const attempt = new AbortController()
  const cancel = () => attempt.abort(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => attempt.abort(new DOMException('Health check batch timed out', 'TimeoutError')), BATCH_DEADLINE_MS)
  try {
    return await api.healthCheckSources(batch, 5000, attempt.signal)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

function isTransient(error: unknown) {
  return error instanceof ApiRequestError
    ? [408, 502, 503, 504, 520, 522, 524].includes(error.status)
    : error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
}

/** A failed transport request says nothing about the sources in it. */
export async function checkSourceHealthBatches(
  ids: string[],
  signal: AbortSignal,
  onBatch: (ids: string[], results: SourceHealthCheckItem[], answered: number) => void,
): Promise<{ results: SourceHealthCheckItem[]; unanswered: string[]; error?: unknown }> {
  const results: SourceHealthCheckItem[] = []
  const unanswered: string[] = []
  let answered = 0
  let consecutiveFailures = 0
  let lastError: unknown
  for (let offset = 0; offset < ids.length; offset += HEALTH_BATCH_SIZE) {
    signal.throwIfAborted()
    const batch = ids.slice(offset, offset + HEALTH_BATCH_SIZE)
    let items: SourceHealthCheckItem[] | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await requestBatch(batch, signal)
        signal.throwIfAborted()
        if (!Array.isArray(response.results)) throw new Error('Invalid health check response')
        items = response.results
        break
      } catch (error) {
        signal.throwIfAborted()
        lastError = error
        if (!isTransient(error)) return { results, unanswered: [...unanswered, ...ids.slice(offset)], error }
      }
    }
    if (items === undefined) {
      if (++consecutiveFailures === 2) return { results, unanswered: [...unanswered, ...ids.slice(offset)], error: lastError }
      unanswered.push(...batch)
      continue
    }
    consecutiveFailures = 0
    answered += batch.length
    results.push(...items)
    onBatch(batch, items, answered)
  }
  return { results, unanswered, error: unanswered.length ? lastError : undefined }
}

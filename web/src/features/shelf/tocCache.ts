import { api, type Chapter } from '../../api'

const TOC_FRESH_MS = 5 * 60 * 1000
type Entry = { chapters: Chapter[]; fetchedAt: number }

const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<Chapter[]>>()

function keyOf(sourceId: string, bookUrl: string): string {
  return `${sourceId}\u0000${bookUrl}`
}

/** 已加载过的目录（同步读取，用于弹窗打开时先渲染，不等网络）。 */
export function getCachedToc(sourceId: string, bookUrl: string): Chapter[] | undefined {
  return cache.get(keyOf(sourceId, bookUrl))?.chapters
}

/**
 * 读取目录。缓存新鲜时直接返回；过期时后台刷新。
 * 同时合并并发请求：详情页预取与用户点开目录共用同一个 Promise，不会拉两遍。
 */
export function fetchToc(sourceId: string, tocUrl: string, bookUrl: string): Promise<Chapter[]> {
  const key = keyOf(sourceId, bookUrl)
  const cached = cache.get(key)
  if (cached && Date.now() - cached.fetchedAt < TOC_FRESH_MS) {
    return Promise.resolve(cached.chapters)
  }
  const pending = inflight.get(key)
  if (pending) return pending

  const task = (async () => {
    let list = await api.chapters(sourceId, tocUrl)
    if (list.length === 0 && bookUrl && bookUrl !== tocUrl) {
      list = await api.chapters(sourceId, bookUrl)
    }
    if (list.length > 0) {
      cache.set(key, { chapters: list, fetchedAt: Date.now() })
    }
    return list
  })().finally(() => {
    inflight.delete(key)
  })
  inflight.set(key, task)
  return task
}

/** 书架详情打开时预取目录，之后点“目录”直接命中内存缓存。 */
export function prefetchToc(sourceId: string, tocUrl: string, bookUrl: string): void {
  void fetchToc(sourceId, tocUrl, bookUrl).catch(() => undefined)
}

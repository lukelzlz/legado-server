import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type Chapter } from '../../../../api'
import { downloadChaptersToOffline, getOfflineChaptersSet } from '../../../../offlineStorage'
import { toast } from '../../../../Toast'
import { useConfirm } from '../../../../ui/ConfirmDialog'
import type { OpenBook } from '../types'

export interface UseBookCacheSyncOptions {
  currentBook: OpenBook
  bookName: string
  chapterIndex: number
}

export function useBookCacheSync({ currentBook, bookName, chapterIndex }: UseBookCacheSyncOptions) {
  const { t } = useTranslation()
  const confirmDialog = useConfirm()

  const [inShelf, setInShelf] = useState(true)
  const [cachedChapterUrls, setCachedChapterUrls] = useState<Set<string>>(() => new Set())
  const [localSyncing, setLocalSyncing] = useState(false)
  const [localSyncProgress, setLocalSyncProgress] = useState({ current: 0, total: 0 })
  const localSyncAbortRef = useRef<AbortController | null>(null)
  const [requestingRange, setRequestingRange] = useState<string | null>(null)
  const [cacheStatus, setCacheStatus] = useState<{ state: string; cached: number; total: number; error?: string }>({
    state: 'idle',
    cached: 0,
    total: currentBook.chapters.length,
  })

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
          if (prev.state === 'caching' && item.cacheState === 'ready') {
            toast.success(t('reader.cacheCompleteToast', {
              name: bookName,
              count: item.cachedChapters,
              defaultValue: `《${bookName}》离线缓存完成（共 ${item.cachedChapters} 章）`,
            }))
          } else if (prev.state === 'caching' && item.cacheState === 'failed') {
            toast.warning(t('reader.cacheInterruptedToast', {
              name: bookName,
              error: item.cacheError || t('reader.someChaptersFailed', '部分章节未下载'),
              defaultValue: `《${bookName}》缓存中断：${item.cacheError || '部分章节未下载'}`,
            }))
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

  const toggleShelf = useCallback(async () => {
    if (inShelf) {
      const ok = await confirmDialog({
        message: t('shelf.removeFromShelfConfirm', {
          name: bookName,
          defaultValue: `移出“${bookName}”将清除书架、阅读进度和缓存封面，确定继续吗？`,
        }),
        tone: 'danger',
      })
      if (!ok) return
      await api.removeFromBookshelf(currentBook.details.sourceId, currentBook.bookUrl)
      setInShelf(false)
      toast.info(t('reader.removedFromShelfToast', { name: bookName, defaultValue: `《${bookName}》已移出书架` }))
      return
    }
    const fallbackCover = currentBook.details.coverUrl
      || currentBook.details.alternateSources?.find(s => s.coverUrl?.trim())?.coverUrl?.trim()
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
  }, [bookName, confirmDialog, currentBook, inShelf, t])

  const handleCacheRange = useCallback(async (
    mode: 'next50' | 'next100' | 'all' | 'custom',
    start?: number,
    end?: number,
  ) => {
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
              : t('shelf.startedCacheRange', {
                start: s + 1,
                end: (e ?? 0) + 1,
                defaultValue: `已开始缓存第 ${s + 1} ~ ${(e ?? 0) + 1} 章`,
              }),
      )
      setCacheStatus(prev => ({ ...prev, state: 'caching', error: undefined }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.cannotStartCache', '发起缓存失败'))
    } finally {
      setRequestingRange(null)
    }
  }, [chapterIndex, currentBook.bookUrl, currentBook.chapters.length, currentBook.details.sourceId, t])

  const handleSyncToLocal = useCallback(async (rangeChapters?: Chapter[]) => {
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
        async chUrl => api.content(currentBook.details.sourceId, chUrl, currentBook.bookUrl, controller.signal),
        (comp, tot) => {
          setLocalSyncProgress({ current: comp, total: tot })
        },
        controller.signal,
      )
      if (!controller.signal.aborted) {
        toast.success(t('reader.offlineSyncSuccess', {
          success: res.successful,
          skipped: targetChapters.length - res.failed - res.successful,
          defaultValue: `离线同步完成：成功 ${res.successful} 章，跳过/已缓存 ${targetChapters.length - res.failed - res.successful} 章`,
        }))
        const offlineSet = await getOfflineChaptersSet(currentBook.details.sourceId, currentBook.bookUrl)
        setCachedChapterUrls(offlineSet)
      }
    } catch {
      if (!controller.signal.aborted) {
        toast.error(t('reader.offlineSyncInterrupted', '离线同步中断'))
      }
    } finally {
      if (!controller.signal.aborted) {
        setLocalSyncing(false)
      }
    }
  }, [chapterIndex, currentBook.bookUrl, currentBook.chapters, currentBook.details.sourceId, t])

  const cancelLocalSync = useCallback(() => {
    localSyncAbortRef.current?.abort()
    setLocalSyncing(false)
  }, [])

  const handleCancelCache = useCallback(async () => {
    try {
      await api.cancelBookCache(currentBook.details.sourceId, currentBook.bookUrl)
      setCacheStatus(prev => ({ ...prev, state: 'failed', error: t('reader.cancelledCache', '已取消缓存') }))
      toast.info(t('reader.cancelledCacheToast', { name: bookName, defaultValue: `已取消《${bookName}》的离线缓存` }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('reader.cancelCacheFailed', '无法取消缓存'))
    }
  }, [bookName, currentBook.bookUrl, currentBook.details.sourceId, t])

  const cachePercent = Math.min(
    100,
    Math.round((cacheStatus.cached / Math.max(1, cacheStatus.total || currentBook.chapters.length)) * 100),
  )

  return {
    inShelf,
    cachedChapterUrls,
    cacheStatus,
    cachePercent,
    localSyncing,
    localSyncProgress,
    requestingRange,
    syncCacheStatus,
    toggleShelf,
    handleCacheRange,
    handleSyncToLocal,
    cancelLocalSync,
    handleCancelCache,
  }
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type BookGroup, type BookshelfItem, type LocalSearchHit } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { isLocalBook } from '../../localBook'
import { bookInGroup, splitBookGroups } from '../../shelfBookText'
import { SHELF_PAGE_SIZE, shelfPageView, pageSlice, nextPageTarget, prevPageTarget, pageResetNeeded } from '../../shelfPaging'
import { ShelfKindTag } from '../../ShelfKindTag'
import { BookCover } from '../../BookCover'
import { GlobalSearchModal } from '../../GlobalSearchModal'
import { Icon } from '../../icons'
import { toast } from '../../Toast'
import { useConfirm } from '../../ui/ConfirmDialog'
import { PageHeader } from '../../ui/PageHeader'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { EmptyState } from '../../ui/EmptyState'
import { Button } from '../../ui/Button'
import { navigateToRoute } from '../../app/router'
import { GroupManageModal } from './GroupManageModal'
import { BatchMoveGroupModal } from './BatchMoveGroupModal'
import { PrivacyVaultModal } from './PrivacyVaultModal'
import {
  CACHE_POLL_GRACE_MS,
  computeBookProgressPercent,
  formatSourceLabel,
  readShelfViewMode,
  resolveShelfCover,
  writeShelfViewMode,
  type BookmarkJumpTarget,
  type ShelfViewMode,
} from './shelfHelpers'

export function ShelfViewToggle({
  value,
  onChange,
}: {
  value: ShelfViewMode
  onChange: (mode: ShelfViewMode) => void
}) {
  return (
    <SegmentedControl<ShelfViewMode>
      className="shelf-view-toggle"
      size="sm"
      role="radiogroup"
      ariaLabel="视图模式"
      value={value}
      onChange={onChange}
      options={[
        {
          value: 'grid',
          label: '网格视图',
          icon: <Icon name="grid" />,
          ariaLabel: '网格视图',
        },
        {
          value: 'list',
          label: '列表视图',
          icon: <Icon name="list" />,
          ariaLabel: '列表视图',
        },
      ]}
    />
  )
}

export function ShelfPage({ onOpen, theme }: { onOpen: (item: BookshelfItem, jump?: BookmarkJumpTarget) => void; theme: ReaderTheme }) {
  const confirm = useConfirm()
  const [items, setItems] = useState<BookshelfItem[]>([])
  const [groups, setGroups] = useState<BookGroup[]>([])
  const [groupsLoaded, setGroupsLoaded] = useState(false)
  const [selectedGroup, setSelectedGroup] = useState<string>(() => {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return 'all'
    try { return window.localStorage.getItem('legado.selectedShelfGroup.v1') || 'all' } catch { return 'all' }
  }) // 'all' | '__ungrouped__' | custom group name
  const persistSelectedGroup = (next: string) => {
    setSelectedGroup(next)
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      try { window.localStorage.setItem('legado.selectedShelfGroup.v1', next) } catch { /* ignore */ }
    }
  }
  const [statusFilter, setStatusFilter] = useState<'all' | 'reading' | 'completed'>('all')
  const [page, setPage] = useState(1)
  const [extraPages, setExtraPages] = useState(0)
  const [message, setMessage] = useState('')
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [managingGroups, setManagingGroups] = useState(false)
  const [batchMode, setBatchMode] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [batchMoving, setBatchMoving] = useState(false)
  const previousStateRef = useRef<Map<string, string>>(new Map())
  /** 全局搜索弹窗（书架页顶栏「搜索」按钮打开）。 */
  const [showGlobalSearch, setShowGlobalSearch] = useState(false)
  const [showVault, setShowVault] = useState(false)
  const [hideAllGroupTab, setHideAllGroupTab] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return false
    try { return window.localStorage.getItem('legado.hideAllGroupTab.v1') === '1' } catch { return false }
  })
  const [hideUngroupedTab, setHideUngroupedTab] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return false
    try { return window.localStorage.getItem('legado.hideUngroupedTab.v1') === '1' } catch { return false }
  })
  const [groupOrder, setGroupOrder] = useState<string[]>(() => {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return []
    try {
      const raw = window.localStorage.getItem('legado.shelfGroupOrder.v1')
      const parsed = raw ? JSON.parse(raw) : null
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch { return [] }
  })
  const mergedGroupOrder = useMemo(() => {
    const validCustom = new Set(groups.map(g => g.name))
    const next: string[] = []
    const seen = new Set<string>()
    const add = (key: string) => {
      if (seen.has(key)) return
      if (key !== 'all' && key !== '__ungrouped__' && !validCustom.has(key)) return
      seen.add(key)
      next.push(key)
    }
    for (const k of groupOrder) add(k)
    add('all')
    add('__ungrouped__')
    for (const g of groups) add(g.name)
    return next
  }, [groupOrder, groups])
  const handleReorderAllGroups = async (nextOrder: string[]) => {
    setGroupOrder(nextOrder)
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      try { window.localStorage.setItem('legado.shelfGroupOrder.v1', JSON.stringify(nextOrder)) } catch { /* ignore */ }
    }
    const nextCustom = nextOrder.filter(k => k !== 'all' && k !== '__ungrouped__')
    const currentCustom = groups.map(g => g.name)
    const changed = nextCustom.length === currentCustom.length && nextCustom.some((name, i) => name !== currentCustom[i])
    if (changed) {
      await api.reorderBookGroups(nextCustom)
      await load()
    }
  }
  const pickFirstVisibleGroup = (hideAll: boolean, hideUngrouped: boolean, list: BookGroup[]) => {
    if (!hideAll) return 'all'
    if (!hideUngrouped) return '__ungrouped__'
    return list.find(g => !g.isPrivate)?.name ?? 'all'
  }
  const handleToggleHideAllGroupTab = (next: boolean) => {
    setHideAllGroupTab(next)
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      try { window.localStorage.setItem('legado.hideAllGroupTab.v1', next ? '1' : '0') } catch { /* ignore */ }
    }
    if (next && selectedGroup === 'all') {
      persistSelectedGroup(pickFirstVisibleGroup(true, hideUngroupedTab, groups))
    }
  }
  const handleToggleHideUngroupedTab = (next: boolean) => {
    setHideUngroupedTab(next)
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      try { window.localStorage.setItem('legado.hideUngroupedTab.v1', next ? '1' : '0') } catch { /* ignore */ }
    }
    if (next && selectedGroup === '__ungrouped__') {
      persistSelectedGroup(pickFirstVisibleGroup(hideAllGroupTab, true, groups))
    }
  }
  /** 书架视图模式（网格 / 列表），持久化到 localStorage。 */
  const [viewMode, setViewMode] = useState<ShelfViewMode>(() => readShelfViewMode())

  const handleViewModeChange = (next: ShelfViewMode) => {
    setViewMode(next)
    writeShelfViewMode(next)
  }

  const load = useCallback(async () => {
    try {
      const [list, groupList] = await Promise.all([
        api.bookshelf(),
        api.bookGroups(),
      ])
      list.forEach(curr => {
        const key = `${curr.sourceId}\u0000${curr.bookUrl}`
        const prevState = previousStateRef.current.get(key)
        if (prevState === 'caching' && curr.cacheState === 'ready') {
          toast.success(`《${curr.name}》全本离线缓存完成（共 ${curr.cachedChapters} 章）`)
        }
        previousStateRef.current.set(key, curr.cacheState)
      })
      setItems(list)
      setGroups(groupList)
      setGroupsLoaded(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '无法载入书架')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])
  // 打开书架时的即时查新：保持每日 00:00 自动刷新不变，再对「未完结 + 已读到最后一章」的书
  // 立即触发后台查询（主源 → 备用源 → 轮转其余启用书源），完成后刷新书架显示数字更新角标。
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastUpdatedCount = 0
    const poll = async () => {
      if (cancelled) return
      try {
        const status = await api.shelfUpdateStatus()
        if (cancelled) return
        const hasNewUpdate = status.updated > lastUpdatedCount
        if (hasNewUpdate || !status.running) {
          lastUpdatedCount = status.updated
          void load()
        }
        if (status.running) {
          timer = setTimeout(() => { void poll() }, 2500)
          return
        }
        if (status.updated > 0) {
          const names = status.updates.slice(0, 3).map(u => `《${u.name}》+${u.newChapters} 章`).join('、')
          toast.success(`发现更新：${names}`)
        }
      } catch {
        // 轮询失败不打断书架使用
      }
    }
    void api.checkShelfUpdates().then(res => {
      if (!cancelled && res.started) timer = setTimeout(() => { void poll() }, 2000)
    }).catch(() => {})
    return () => { cancelled = true; if (timer) clearTimeout(timer) }
  }, [load])

  // 打开书阅读即视为已知晓更新，清掉角标（保留服务端章数基线）
  const openBook = useCallback((item: BookshelfItem, jump?: BookmarkJumpTarget) => {
    if ((item.newChapters ?? 0) > 0) {
      if (item.updateSourceId && item.updateSourceId !== item.sourceId) {
        toast.info('新章来自其他书源，可在阅读器内换源查看')
      }
      void api.clearShelfNewChapters(item.sourceId, item.bookUrl).then(() => {
        setItems(prev => prev.map(i =>
          i.sourceId === item.sourceId && i.bookUrl === item.bookUrl
            ? { ...i, newChapters: 0, updateSourceId: undefined, updateBookUrl: undefined }
            : i,
        ))
      }).catch(() => {})
    }
    onOpen(item, jump)
  }, [onOpen])


  const handleImportFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter(f => {
      const n = f.name.toLowerCase()
      return n.endsWith('.txt') || n.endsWith('.epub') || n.endsWith('.text')
    })
    if (list.length === 0) {
      toast.warning('请选择 .txt 或 .epub 格式的电子书文件')
      return
    }
    setUploading(true)
    toast.info(`正在解析并导入 ${list.length} 本本地书籍...`)
    try {
      const resp = await api.importLocalBooks(list)
      if (resp.imported > 0) {
        toast.success(`成功导入 ${resp.imported} 本本地书籍！`)
      }
      if (resp.failed > 0) {
        const errorMsg = resp.results.filter(r => !r.success).map(r => `${r.filename}: ${r.error}`).join('; ')
        toast.error(`部分书籍导入失败 (${resp.failed} 本): ${errorMsg}`)
      }
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '导入本地书籍失败')
    } finally {
      setUploading(false)
    }
  }

  /**
   * 书架列表的进度轮询门。
   *
   * ## 为什么不能只写 `if (!caching) return`
   * `caching` 完全来自**服务端快照**。而服务端从"入队"到"第一章进度登账"之间有一小段
   * （抓目录 / 解析第一章清单，实测 300ms~数秒）状态接口返回空 ⇒ 列表这一拍是
   * `ready`/`idle` ⇒ 上面那个写法会**在这一次就 return，而且永远不再重新评估**
   * （没有定时器 ⇒ 没有新的 load() ⇒ `caching` 不会变）⇒ 用户看到「退到书架后缓存就不动了」。
   *
   * 因此：用户刚点过缓存 ⇒ 给一个**宽限期**，期间即使某一拍不是 caching 也继续轮询；
   * 宽限期结束后由定时器自己收尾（服务端那边已改成入队即登账，正常情况下这一拍就是 caching）。
   */
  const caching = items.some(item => item.cacheState === 'caching')
  const cachingRef = useRef(caching)
  cachingRef.current = caching
  const pollGraceRef = useRef(0)
  useEffect(() => {
    if (!caching && Date.now() > pollGraceRef.current) return
    const timer = window.setInterval(() => {
      if (!cachingRef.current && Date.now() > pollGraceRef.current) {
        // 宽限期过了且这一拍确实没在缓存 ⇒ 收尾，别让列表无意义地每秒重拉
        window.clearInterval(timer)
        return
      }
      void load()
    }, 1200)
    return () => window.clearInterval(timer)
  }, [caching, load])

  const remove = async (item: BookshelfItem, confirmed = false) => {
    if (!confirmed) {
      const ok = await confirm({
        message: `移出“${item.name}”将清除书架、阅读进度和缓存封面，确定继续吗？`,
        tone: 'danger',
      })
      if (!ok) return
    }
    try {
      await api.removeFromBookshelf(item.sourceId, item.bookUrl)
      setItems(values => values.filter(value => value.sourceId !== item.sourceId || value.bookUrl !== item.bookUrl))
      toast.info(`《${item.name}》已移出书架`)
      void load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '移出失败')
    }
  }

  const cache = async (item: BookshelfItem) => {
    try {
      await api.cacheBookshelfBook(item.sourceId, item.bookUrl)
      pollGraceRef.current = Date.now() + CACHE_POLL_GRACE_MS
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? { ...value, cacheState: 'caching', cacheError: undefined } : value))
      previousStateRef.current.set(`${item.sourceId}\u0000${item.bookUrl}`, 'caching')
      toast.info(`已加入离线缓存队列，正在下载《${item.name}》...`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法开始缓存')
    }
  }

  const setCompleted = async (item: BookshelfItem, completed: boolean) => {
    try {
      const updated = await api.setBookshelfCompleted(item.sourceId, item.bookUrl, completed)
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? updated : value))
      toast.success(completed ? `已将《${item.name}》标记为已读完` : `已将《${item.name}》恢复为正在阅读`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '更新阅读状态失败')
    }
  }

  const cacheBadge = (item: BookshelfItem) => {
    if (isLocalBook(item)) {
      const count = item.cachedChapters || item.totalChapters || 0
      return count > 0 ? `${count} 章已缓存` : null
    }
    if (item.cacheState === 'caching') {
      return `缓存中 ${item.cachedChapters || 0} 章`
    }
    // 书架只显示「缓存中」与已缓存章节数，不再展示「缓存中断」等失败状态。
    if (item.cachedChapters > 0) {
      return `${item.cachedChapters} 章已缓存`
    }
    return null
  }

  // 若当前选中的分组被设为隐藏或已被删除（仅在分组加载完成后判断，避免退出阅读器重挂载时误重置）
  useEffect(() => {
    if (!groupsLoaded) return
    if (selectedGroup === 'all' && hideAllGroupTab) {
      persistSelectedGroup(pickFirstVisibleGroup(true, hideUngroupedTab, groups))
      return
    }
    if (selectedGroup === '__ungrouped__' && hideUngroupedTab) {
      persistSelectedGroup(pickFirstVisibleGroup(hideAllGroupTab, true, groups))
      return
    }
    if (selectedGroup !== 'all' && selectedGroup !== '__ungrouped__') {
      const matched = groups.find(g => g.name === selectedGroup)
      if (!matched || matched.isPrivate) {
        persistSelectedGroup(pickFirstVisibleGroup(hideAllGroupTab, hideUngroupedTab, groups))
      }
    }
  }, [selectedGroup, groups, groupsLoaded, hideAllGroupTab, hideUngroupedTab])

  const groupFilteredItems = useMemo(() => {
    // 分组隐藏只隐藏分组入口（Tab），不隐藏书籍本身；隐藏书籍走独立「隐私空间」
    if (selectedGroup === 'all') return items
    if (selectedGroup === '__ungrouped__') return items.filter(i => splitBookGroups(i.groupName).length === 0)
    return items.filter(i => bookInGroup(i, selectedGroup))
  }, [items, selectedGroup])

  const visibleItems = useMemo(() => {
    if (statusFilter === 'all') return groupFilteredItems
    if (statusFilter === 'completed') return groupFilteredItems.filter(i => i.completed)
    return groupFilteredItems.filter(i => !i.completed)
  }, [groupFilteredItems, statusFilter])

  /**
   * 分页状态机的**算术**全部在 `src/shelfPaging.ts`（纯函数，Node 侧可真跑断言）。
   * 这里只负责把 useState 喂进去、把结果拿出来渲染 —— 状态机本身不在 JSX 文件里，
   * 否则「展开 N 页后下一页落在哪」只能靠 grep 源码，等于没测。
   */
  const paging = useMemo(
    () => shelfPageView(visibleItems.length, page, extraPages),
    [visibleItems.length, page, extraPages],
  )
  const { currentPage, windowEndPage, totalPages, hasPrevPage, hasNextPage, remainingCount } = paging

  const pagedItems = useMemo(() => pageSlice(visibleItems, paging), [visibleItems, paging])

  /**
   * 数据缩水（切筛选 / 批量移出）后把页码**写回**合法值。
   *
   * 只夹取渲染而不写回 `page` 是有毒的：371 本筛到 62 本时 `page` 仍是 7，
   * 用户清掉筛选后又突然跳回第 7 页 —— 表现为「页码自己乱跳」。
   */
  useEffect(() => {
    const reset = pageResetNeeded(visibleItems.length, page)
    if (reset !== null) {
      setPage(reset)
      setExtraPages(0)
    }
  }, [visibleItems.length, page])

  const handleSelectGroup = (group: string) => {
    persistSelectedGroup(group)
    setPage(1)
    setExtraPages(0)
  }

  const handleSelectStatusFilter = (status: 'all' | 'reading' | 'completed') => {
    setStatusFilter(status)
    setPage(1)
    setExtraPages(0)
  }

  const goToPage = (nextPage: number) => {
    const target = Math.max(1, Math.min(totalPages, nextPage))
    if (target === currentPage) return
    setPage(target)
    setExtraPages(0)
    // 尊重系统「减弱动态效果」：smooth 滚动对前庭敏感用户是明确的伤害源。
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      const reduce = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
    }
  }

  const goToNextPage = () => goToPage(nextPageTarget(paging))
  const goToPrevPage = () => goToPage(prevPageTarget(paging))

  const handleLoadMore = () => {
    setExtraPages(prev => prev + 1)
  }

  const groupCounts = useMemo(() => {
    let ungrouped = 0
    items.forEach(i => {
      const names = splitBookGroups(i.groupName)
      if (names.length === 0) ungrouped++
    })
    return { ungrouped, all: items.length }
  }, [items])

  const handleBatchMoveToVault = async () => {
    const selected = items.filter(i => selectedKeys.has(`${i.sourceId}::${i.bookUrl}`))
    if (selected.length === 0) return
    try {
      const status = await api.vaultStatus()
      if (!status.hasPassword) {
        toast.info('请先为隐私空间设置独立密码')
        setShowVault(true)
        return
      }
      await api.setBooksVault(selected.map(i => ({ sourceId: i.sourceId, bookUrl: i.bookUrl })), true)
      toast.success(`已将 ${selected.length} 本书移入隐私空间`)
      setSelectedKeys(new Set())
      setBatchMode(false)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '隐私空间操作失败')
    }
  }

  const statusCounts = useMemo(() => ({
    all: groupFilteredItems.length,
    reading: groupFilteredItems.filter(i => !i.completed).length,
    completed: groupFilteredItems.filter(i => i.completed).length,
  }), [groupFilteredItems])

  const toggleSelectKey = (key: string) => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectAllVisible = () => {
    const keys = visibleItems.map(i => `${i.sourceId}\u0000${i.bookUrl}`)
    setSelectedKeys(new Set(keys))
  }

  /**
   * 「全选当前」按钮的状态判定必须按**当前筛选是否已全选**来算，而不是
   * `selectedKeys.size === visibleItems.length`。
   *
   * 后者是错的：选中 371 本后切到只剩 48 本的筛选，两个数不相等 ⇒ 按钮显示「全选当前」；
   * 可这 48 本其实**已经全选了**，点下去毫无反应 ⇒ 用户以为按钮坏了。
   * 反过来 `size` 恰好等于 `length` 但集合内容完全不同时（换了筛选），会误显示「取消全选」。
   * 只有逐个比对 key 才是真实语义。
   */
  const allVisibleSelected = visibleItems.length > 0
    && visibleItems.every(i => selectedKeys.has(`${i.sourceId}\u0000${i.bookUrl}`))

  /**
   * 选中集合里**不在当前筛选内**的本数。
   *
   * 切换筛选不会清空选择（用户可能刻意跨分组挑书），但这一栏必须如实提示：
   * 否则「筛出 48 本 → 点移出书架」会连带删掉 371 本，而屏幕上只看得见 48 本。
   * 这是**静默的批量误删**，比任何视觉瑕疵都严重，必须显式披露。
   */
  const selectedOutsideFilter = useMemo(() => {
    if (selectedKeys.size === 0) return 0
    const visible = new Set(visibleItems.map(i => `${i.sourceId}\u0000${i.bookUrl}`))
    let n = 0
    selectedKeys.forEach(k => { if (!visible.has(k)) n++ })
    return n
  }, [selectedKeys, visibleItems])

  const deselectAll = () => {
    setSelectedKeys(new Set())
  }

  const getSelectedBookKeys = () => {
    return Array.from(selectedKeys).map(k => {
      const parts = k.split('\u0000')
      return { sourceId: parts[0], bookUrl: parts[1] }
    })
  }

  const handleBatchMoveGroup = async (targetGroup: string | null) => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    try {
      await api.batchBookshelf({
        action: 'move_group',
        items: keys,
        targetGroup: targetGroup || undefined,
      })
      toast.success(targetGroup ? `已将 ${keys.length} 本书籍移动至「${targetGroup}」` : `已将 ${keys.length} 本书籍移至「未分组」`)
      setSelectedKeys(new Set())
      setBatchMode(false)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量移动失败')
    }
  }

  const handleBatchMarkCompleted = async (completed: boolean) => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    try {
      await api.batchBookshelf({
        action: 'mark_completed',
        items: keys,
        completed,
      })
      toast.success(completed ? `已将 ${keys.length} 本书籍标记为已读完` : `已将 ${keys.length} 本书籍恢复为正在阅读`)
      setSelectedKeys(new Set())
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量更新阅读状态失败')
    }
  }

  const handleBatchDelete = async () => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    const ok = await confirm({
      message: `确定将选中的 ${keys.length} 本书籍移出书架吗？将清除阅读进度与离线缓存。`,
      tone: 'danger',
    })
    if (!ok) return
    try {
      await api.batchBookshelf({
        action: 'delete',
        items: keys,
      })
      toast.info(`已移出 ${keys.length} 本书籍`)
      setSelectedKeys(new Set())
      setBatchMode(false)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量移出失败')
    }
  }

  const handleBatchReclean = async () => {
    const keys = getSelectedBookKeys()
    if (keys.length === 0) return
    try {
      const res = await api.batchRecleanBookCache(keys)
      toast.success(`批量重洗完成，共处理 ${res.totalRecleaned} 章`)
      setSelectedKeys(new Set())
      setBatchMode(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量重洗失败')
    }
  }

  /**
   * 全局搜索里点一条结果 → 打开那本书（目录/正文命中还要跳到该章）。
   *
   * 搜索结果来自**服务端本地库**，而打开书需要完整的 `BookshelfItem`（tocUrl / 封面 / 类型），
   * 所以必须回到 `items` 里找同一行；找不到说明这本书已经不在书架上了 ⇒ 明确提示，
   * 绝不"猜一个 item"去开书（那会用错 tocUrl，直接进到别的书/空目录）。
   *
   * 跳章复用 `openShelfItem(item, bookmark)` 那条通道：它内部用 `matchBestChapter`
   * 按「章名优先、下标兜底」定位，与阅读器自己的跳章规则**同一套**。
   */
  const openSearchHit = (hit: LocalSearchHit) => {
    const item = items.find(entry => entry.sourceId === hit.sourceId && entry.bookUrl === hit.bookUrl)
    if (!item) {
      toast.error('这本书不在书架里，无法打开')
      return
    }
    if (hit.kind === 'shelf') {
      openBook(item)
      return
    }
    openBook(item, {
      chapterIndex: typeof hit.chapterIndex === 'number' ? hit.chapterIndex : 0,
      chapterPos: 0,
      chapterName: hit.chapterTitle ?? undefined,
    })
  }

  return (
    <main
      className={`shelf-page ${dragOver ? 'drag-active' : ''}`}
      onDragOver={e => { e.preventDefault(); setDragOver(true) }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDragOver(false)
        }
      }}
      onDrop={e => {
        e.preventDefault()
        setDragOver(false)
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void handleImportFiles(e.dataTransfer.files)
        }
      }}
    >
      <PageHeader
        className="shelf-page-header"
        title="书架"
        subtitle="继续上次未读完的故事，或直接导入本地 TXT / EPUB 电子书"
        actions={
          <div className="shelf-header-actions">
            <button
              type="button"
              className="shelf-search-btn"
              onClick={() => setShowVault(true)}
              title="隐私空间"
              aria-label="隐私空间"
            >
              <Icon name="lock" />
              <span>隐私空间</span>
            </button>
            <button
              type="button"
              className="shelf-search-btn"
              disabled={items.length === 0}
              onClick={() => setShowGlobalSearch(true)}
              title="搜索"
              aria-label="搜索"
            >
              <Icon name="search" />
              <span>搜索</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".txt,.epub,.text,application/epub+zip,text/plain"
              style={{ display: 'none' }}
              onChange={e => {
                if (e.target.files && e.target.files.length > 0) {
                  void handleImportFiles(e.target.files)
                  e.target.value = ''
                }
              }}
            />
            <button
              type="button"
              className="shelf-import-btn"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              title="导入本地图书"
            >
              <Icon name="upload" />
              <span>{uploading ? '加载中...' : '导入本地图书'}</span>
            </button>
            {items.length > 0 && (
              <>
                <small className="shelf-book-count">{`共 ${visibleItems.length} 本书`}</small>
                <button
                  type="button"
                  className={`shelf-batch-toggle-btn ${batchMode ? 'active' : ''}`}
                  onClick={() => {
                    if (batchMode) {
                      setBatchMode(false)
                      setSelectedKeys(new Set())
                    } else {
                      setBatchMode(true)
                    }
                  }}
                >
                  <Icon name={batchMode ? 'check' : 'list'} />
                  <span>{batchMode ? '完成' : '批量管理'}</span>
                </button>
              </>
            )}
          </div>
        }
      />

      {items.length > 0 && (
        <div className="shelf-group-tabs-row">
          <nav className="shelf-tabs shelf-group-tabs" aria-label="书架分组">
            {mergedGroupOrder.map(key => {
              if (key === 'all') {
                if (hideAllGroupTab) return null
                return (
                  <button
                    key="builtin:all"
                    type="button"
                    className={selectedGroup === 'all' ? 'active' : ''}
                    onClick={() => handleSelectGroup('all')}
                  >
                    全部<small>{groupCounts.all}</small>
                  </button>
                )
              }
              if (key === '__ungrouped__') {
                if (hideUngroupedTab) return null
                return (
                  <button
                    key="builtin:ungrouped"
                    type="button"
                    className={selectedGroup === '__ungrouped__' ? 'active' : ''}
                    onClick={() => handleSelectGroup('__ungrouped__')}
                  >
                    未分组<small>{groupCounts.ungrouped}</small>
                  </button>
                )
              }
              const g = groups.find(item => item.name === key)
              if (!g || g.isPrivate) return null
              return (
                <button
                  key={g.id}
                  type="button"
                  className={selectedGroup === g.name ? 'active' : ''}
                  onClick={() => handleSelectGroup(g.name)}
                >
                  {g.name}<small>{g.bookCount}</small>
                </button>
              )
            })}
          </nav>
          <button
            type="button"
            className="shelf-manage-group-btn"
            onClick={() => setManagingGroups(true)}
            title="分组管理"
          >
            <Icon name="settings" />
            <span>分组管理</span>
          </button>
        </div>
      )}

      {/* Secondary Status Filter Pills & View Mode Toggle */}
      <div className={`shelf-subfilter-bar${items.length === 0 ? ' is-empty-hidden' : ''}`} aria-hidden={items.length === 0 || undefined}>
        <div className="shelf-status-pills">
          {([['all', '全部'], ['reading', '最近阅读'], ['completed', '已读完']] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`shelf-pill-btn ${statusFilter === key ? 'active' : ''}`}
              disabled={items.length === 0}
              onClick={() => handleSelectStatusFilter(key)}
            >
              <span>{label}</span>
              <small>{statusCounts[key]}</small>
            </button>
          ))}
        </div>
        <ShelfViewToggle value={viewMode} onChange={handleViewModeChange} />
      </div>

      {message && <p className="form-error">{message}</p>}

      {items.length === 0 && !message ? (
        <EmptyState
          className="shelf-empty"
          icon={<Icon name="book" />}
          title="书架空空如也"
          description="在「书库」搜索添加在线书籍，或点击下方按钮导入本地文件"
          action={
            <Button
              variant="primary"
              loading={uploading}
              leftIcon={<Icon name="upload" />}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploading ? '加载中...' : '导入本地图书'}
            </Button>
          }
        />
      ) : visibleItems.length === 0 ? (
        <EmptyState
          className="shelf-empty"
          icon={<Icon name="book" />}
          title="当前分组与筛选下没有书籍"
        />
      ) : (
        <>
          {viewMode === 'list' ? (
            <section className="shelf-list" aria-label="书架">
              {pagedItems.map(item => {
                const badge = cacheBadge(item)
                const isCaching = item.cacheState === 'caching'
                const badgeClass = isCaching ? 'caching' : 'ready'
                const readPercent = computeBookProgressPercent(item)
                const itemKey = `${item.sourceId}\u0000${item.bookUrl}`
                const isSelected = selectedKeys.has(itemKey)
                const chapterLabel = item.completed
                  ? '已读完'
                  : item.chapterIndex === undefined
                    ? '刚加入书架'
                    : item.chapterTitle || `第 ${item.chapterIndex + 1} 章`
                const groupNames = splitBookGroups(item.groupName)

                return (
                  <article
                    key={itemKey}
                    className={`shelf-list-row ${batchMode ? 'batch-selectable' : ''} ${isSelected ? 'selected' : ''}`}
                    onClick={batchMode ? () => toggleSelectKey(itemKey) : undefined}
                  >
                    {batchMode && (
                      <div className={`shelf-card-checkbox ${isSelected ? 'checked' : ''}`}>
                        {isSelected && <Icon name="check" />}
                      </div>
                    )}
                    <div
                      className="shelf-list-cover"
                      onClick={batchMode ? (e) => { e.stopPropagation(); toggleSelectKey(itemKey) } : () => openBook(item)}
                      role="button"
                      tabIndex={0}
                      aria-label={batchMode ? `选择 ${item.name}` : `继续阅读 ${item.name}`}
                    >
                      <BookCover
                        coverKey={item.coverKey}
                        coverUrl={item.coverUrl}
                        name={item.name}
                        fallbackClassName="cover-fallback"
                      />
                      <ShelfKindTag bookKind={item.bookKind} local={isLocalBook(item)} />
                  {(item.newChapters ?? 0) > 0 && (
                    <span
                      className="shelf-update-badge"
                      title={`发现 ${item.newChapters} 章更新，点击立即阅读`}
                    >
                      {item.newChapters}
                    </span>
                  )}
                    </div>

                    <div className="shelf-list-body">
                      <div className="shelf-list-head">
                        <h3
                          className="shelf-list-title"
                          onClick={batchMode ? (e) => { e.stopPropagation(); toggleSelectKey(itemKey) } : () => openBook(item)}
                          title={item.name}
                        >
                          {item.name}
                        </h3>
                        {badge && <span className={`shelf-card-badge shelf-list-badge ${badgeClass}`}>{badge}</span>}
                      </div>

                      <div className="shelf-list-sub">
                        <span>{item.author || '未知作者'}</span>
                        {formatSourceLabel(item.sourceId) && (
                          <span className="shelf-list-source" title={item.sourceId}>{formatSourceLabel(item.sourceId)}</span>
                        )}
                        {groupNames.length > 0 && (
                          <span className="shelf-card-group-tag" title={groupNames.join('、')}>
                            {groupNames.join('·')}
                          </span>
                        )}
                      </div>

                      <div className="shelf-card-meta">
                        <span className={`shelf-meta-chapter ${item.completed ? 'completed' : ''}`} title={chapterLabel}>
                          {chapterLabel}
                        </span>
                      </div>

                      <div className="shelf-list-progress-row">
                        <div className="shelf-list-progress-track">
                          <div className="shelf-list-progress-fill" style={{ width: `${readPercent}%` }} />
                        </div>
                        <span className="shelf-list-progress-pct">
                          {`已读 ${readPercent}%`}
                        </span>
                      </div>
                    </div>

                    {!batchMode && (
                      <div className="shelf-list-actions">
                        <button type="button" className="shelf-btn-read" onClick={() => openBook(item)}>
                          {item.completed ? '重新阅读' : '继续阅读'}
                        </button>
                        <button
                          type="button"
                          className="shelf-btn-manage"
                          onClick={() => {
                            navigateToRoute('detail', {
                              detailTarget: { sourceId: item.sourceId, bookUrl: item.bookUrl },
                            })
                          }}
                          aria-label={`管理 ${item.name}`}
                          title="书籍管理"
                        >
                          <Icon name="more" />
                        </button>
                      </div>
                    )}
                  </article>
                )
              })}
            </section>
          ) : (
          <section className="shelf-grid">
            {pagedItems.map(item => {
            const badge = cacheBadge(item)
            const isCaching = item.cacheState === 'caching'
            // 缓存数量徽标统一用「已缓存」的绿色；只有正在缓存时才用橙色，失败/取消不再标红或变黑。
            const badgeClass = isCaching ? 'caching' : 'ready'
            const percent = Math.min(100, Math.round((item.cachedChapters / Math.max(1, item.totalChapters || 1)) * 100))
            const itemKey = `${item.sourceId}\u0000${item.bookUrl}`
            const isSelected = selectedKeys.has(itemKey)
            const chapterLabel = item.completed
              ? '已读完'
              : item.chapterIndex === undefined
                ? '刚加入书架'
                : item.chapterTitle || `第 ${item.chapterIndex + 1} 章`

            return (
              <article
                key={itemKey}
                className={`shelf-card ${batchMode ? 'batch-selectable' : ''} ${isSelected ? 'selected' : ''}`}
                onClick={batchMode ? () => toggleSelectKey(itemKey) : undefined}
              >
                {/* Upper Half: Large Cover directly opens reader */}
                <div
                  className="shelf-card-cover"
                  onClick={batchMode ? (e) => { e.stopPropagation(); toggleSelectKey(itemKey) } : () => openBook(item)}
                  role="button"
                  tabIndex={0}
                  aria-label={batchMode ? `选择 ${item.name}` : `继续阅读 ${item.name}`}
                >
                  {batchMode && (
                    <div className={`shelf-card-checkbox ${isSelected ? 'checked' : ''}`}>
                      {isSelected && <Icon name="check" />}
                    </div>
                  )}
                  <BookCover
                    coverKey={item.coverKey}
                    coverUrl={item.coverUrl}
                    name={item.name}
                    fallbackClassName="cover-fallback"
                  />
                  {/* 四类角标（本地 / 漫画 / 听书 / 小说）互斥，唯一产出点是 ShelfKindTag。
                      `local` 按身份判（`loc_book` / `local://`），与服务端 `book_kind='local'` 双保险。 */}
                  <ShelfKindTag bookKind={item.bookKind} local={isLocalBook(item)} />
                  {(item.newChapters ?? 0) > 0 && (
                    <span
                      className="shelf-update-badge"
                      title={`发现 ${item.newChapters} 章更新，点击立即阅读`}
                    >
                      {item.newChapters}
                    </span>
                  )}
                  {badge && <span className={`shelf-card-badge ${badgeClass}`}>{badge}</span>}
                  {isCaching && (
                    <div className="shelf-card-progress-track">
                      <div className="shelf-card-progress-fill" style={{ width: `${percent}%` }} />
                    </div>
                  )}
                </div>

                {/* Middle: Title, Author, Reading Progress, Group Tag */}
                <div className="shelf-card-info">
                  <h3
                    className="shelf-card-name"
                    onClick={batchMode ? (e) => { e.stopPropagation(); toggleSelectKey(itemKey) } : () => openBook(item)}
                    title={item.name}
                  >
                    {item.name}
                  </h3>
                  <p className="shelf-card-author">{item.author || '未知作者'}</p>
                  <div className="shelf-card-meta">
                    <span className={`shelf-meta-chapter ${item.completed ? 'completed' : ''}`} title={chapterLabel}>
                      {chapterLabel}
                    </span>
                    {splitBookGroups(item.groupName).length > 0 && (
                      <span className="shelf-card-group-tag" title={splitBookGroups(item.groupName).join('、')}>
                        {splitBookGroups(item.groupName).join('·')}
                      </span>
                    )}
                  </div>
                </div>

                {/* Bottom Action Section: Clear Read Button & Manage Button */}
                {!batchMode && (
                  <div className="shelf-card-footer">
                    <button type="button" className="shelf-btn-read" onClick={() => openBook(item)}>
                      {item.completed ? '重新阅读' : '继续阅读'}
                    </button>
                    <button
                      type="button"
                      className="shelf-btn-manage"
                      onClick={() => {
                        navigateToRoute('detail', {
                          detailTarget: { sourceId: item.sourceId, bookUrl: item.bookUrl },
                        })
                      }}
                      aria-label={`管理 ${item.name}`}
                      title="书籍管理"
                    >
                      <Icon name="more" />
                    </button>
                  </div>
                )}
              </article>
            )
          })}
          </section>
          )}

          {remainingCount > 0 && (
            <div className="shelf-load-more-wrap">
              <button
                type="button"
                className="shelf-load-more-btn"
                onClick={handleLoadMore}
              >
                {`加载更多（剩余 ${remainingCount} 本）`}
              </button>
            </div>
          )}

          {totalPages > 1 && (
            <nav className="shelf-pagination" aria-label="书架分页">
              <button
                type="button"
                className="shelf-page-btn"
                disabled={!hasPrevPage}
                onClick={goToPrevPage}
              >
                <Icon name="arrowLeft" />
                <span>上一页</span>
              </button>
              <span className="shelf-page-indicator" role="status" aria-live="polite">
                {windowEndPage > currentPage
                  ? `第 ${currentPage}–${windowEndPage} / ${totalPages} 页`
                  : `第 ${currentPage} / ${totalPages} 页`}
                <small> · {`共 ${visibleItems.length} 本`}</small>
              </span>
              <button
                type="button"
                className="shelf-page-btn"
                disabled={!hasNextPage}
                onClick={goToNextPage}
              >
                <span>下一页</span>
                <Icon name="arrowRight" />
              </button>
            </nav>
          )}

          {totalPages > 1 && (
            <>
              <button
                type="button"
                className="shelf-page-floating-nav prev"
                disabled={!hasPrevPage}
                onClick={goToPrevPage}
                aria-label="上一页"
                title="上一页"
              >
                <Icon name="arrowLeft" />
              </button>
              <button
                type="button"
                className="shelf-page-floating-nav next"
                disabled={!hasNextPage}
                onClick={goToNextPage}
                aria-label="下一页"
                title="下一页"
              >
                <Icon name="arrowRight" />
              </button>
            </>
          )}
        </>
      )}

      {/* Floating Batch Action Toolbar */}
      {batchMode && (
        <aside className="shelf-batch-bar" role="toolbar" aria-label="批量操作栏">
          <div className="shelf-batch-info">
            <strong>{`已选 ${selectedKeys.size} 本`}</strong>
            <button
              type="button"
              className={`subtle-button batch-select-all${allVisibleSelected ? ' is-all' : ''}`}
              onClick={allVisibleSelected ? deselectAll : selectAllVisible}
              title={allVisibleSelected
                ? '取消当前筛选下的全部选中'
                : `将选中当前筛选下的全部 ${visibleItems.length} 本（不只是已渲染的 ${pagedItems.length} 本）`}
            >
              {allVisibleSelected
                ? '取消全选'
                : `全选当前 ${visibleItems.length} 本`}
            </button>
            {selectedOutsideFilter > 0 && (
              <small className="shelf-batch-outsider">
                {`其中 ${selectedOutsideFilter} 本不在当前筛选内`}
              </small>
            )}
          </div>
          <div className="shelf-batch-buttons">
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => setBatchMoving(true)}
            >
              <Icon name="bookmark" />
              <span>移动到分组</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchMoveToVault()}
            >
              <Icon name="lock" />
              <span>移入隐私空间</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchMarkCompleted(true)}
            >
              <Icon name="check" />
              <span>标为已读</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchMarkCompleted(false)}
            >
              <Icon name="refresh" />
              <span>标为在读</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchReclean()}
            >
              <Icon name="sliders" />
              <span>批量重洗</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn danger"
              disabled={selectedKeys.size === 0}
              onClick={() => void handleBatchDelete()}
            >
              <Icon name="close" />
              <span>移出书架</span>
            </button>
            <button
              type="button"
              className="shelf-batch-action-btn complete-btn"
              onClick={() => {
                setBatchMode(false)
                setSelectedKeys(new Set())
              }}
            >
              完成
            </button>
          </div>
        </aside>
      )}

      {/* Group Management Modal */}
      {managingGroups && (
        <GroupManageModal
          groups={groups}
          theme={theme}
          groupOrder={mergedGroupOrder}
          onReorderAllGroups={handleReorderAllGroups}
          hideAllGroupTab={hideAllGroupTab}
          onToggleHideAllGroupTab={handleToggleHideAllGroupTab}
          hideUngroupedTab={hideUngroupedTab}
          onToggleHideUngroupedTab={handleToggleHideUngroupedTab}
          onClose={() => setManagingGroups(false)}
          onGroupsChanged={load}
        />
      )}

      {/* Privacy Vault Modal */}
      {showVault && (
        <PrivacyVaultModal
          theme={theme}
          onClose={() => setShowVault(false)}
          onOpenBook={openBook}
          onChanged={load}
        />
      )}

      {/* Batch Move Group Modal */}
      {batchMoving && (
        <BatchMoveGroupModal
          groups={groups}
          theme={theme}
          selectedCount={selectedKeys.size}
          onClose={() => setBatchMoving(false)}
          onSelectGroup={handleBatchMoveGroup}
        />
      )}

      {/* 全局搜索（书架 / 目录 / 正文）。自带 portal，与上面几个弹窗**互斥**：
          打开它时不渲染书籍管理那一层，杜绝嵌套 backdrop 的幽灵穿透 */}
      {showGlobalSearch && (
        <GlobalSearchModal
          theme={theme}
          onPick={openSearchHit}
          onClose={() => setShowGlobalSearch(false)}
        />
      )}
    </main>
  )
}


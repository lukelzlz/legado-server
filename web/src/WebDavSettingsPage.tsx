import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { i18n } from './i18n'
import { api, joinWebDavPath, webDavFileUrl, WebDavInfo, ProgressSyncSettings, BackupExportSettings, AutoCacheSettings, BulkShelfCacheAction, BulkShelfCacheRunning } from './api'
import { toast } from './Toast'
import { backupImportNotes } from './backupImportNotes'
import { Icon } from './icons'
import { useConfirm, usePrompt } from './ui/ConfirmDialog'
import { PageHeader } from './ui/PageHeader'
import { GeneralSettingsSection } from './features/settings/GeneralSettingsSection'
import type { ReaderSettings } from './readerSettings'

export interface WebDavSettingsPageProps {
  settings?: ReaderSettings
  onSettingsChange?: (next: ReaderSettings) => void
  onOpenOfflineCache?: () => void
}

type SettingsSectionId = 'section-general' | 'section-webdav' | 'section-backup' | 'section-cache'

const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSectionId; labelKey: string; fallback: string; icon: 'palette' | 'folder' | 'database' | 'sliders' }> = [
  { id: 'section-general', labelKey: 'settings.sectionGeneral', fallback: '外观与通用', icon: 'palette' },
  { id: 'section-webdav', labelKey: 'settings.sectionWebdav', fallback: 'WebDAV 文件与进度同步', icon: 'folder' },
  { id: 'section-backup', labelKey: 'settings.sectionBackup', fallback: '数据备份与本地书', icon: 'database' },
  { id: 'section-cache', labelKey: 'settings.sectionCache', fallback: '离线缓存与高级调试', icon: 'sliders' },
]

/**
 * 本地书籍支持的扩展名（**产品约束：只有 TXT 与 EPUB**）。
 *
 * 前端用它做两件事：① `<input accept>` 让文件选择器默认只列这些；
 * ② 提交前再过滤一次 —— 用户可以手动切到「所有文件」，光靠 accept 拦不住。
 *
 * 服务端 `LocalBookParser.isSupported` 有**同一份规则**，两层都要有：
 * 前端拦是为了即时反馈，服务端拦才是真正的防线。
 * `.text` 是 `.txt` 的历史命名习惯，一并放行。
 */
export const LOCAL_BOOK_ACCEPT_ATTR = '.txt,.text,.epub'

/** 是否为受支持的本地书格式（大小写不敏感）。 */
export function isSupportedLocalBook(filename: string): boolean {
  return /\.(txt|text|epub)$/i.test(filename)
}

/** 字节数易读化（服务端返回的是精确字节）。 */
export function formatDavSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`
}

/**
 * 修改时间：**24 小时内**用相对时间（刚刚 / N 分钟前 / N 小时前），
 * **超过 24 小时**直接给绝对时刻 `YYYY-MM-DD HH:mm`（24 小时制，精确到分钟）。
 *
 * 刻意不再有「N 天前」这一档：文件列表里最常见的问题是「这份备份到底是几点生成的」，
 * 相对天数答不了这个问题，而带时分的绝对时刻可以。
 */
export function formatDavTime(timestamp: number, now = Date.now(), t: (k: string, opt?: any) => string = (k, opt) => String(i18n.t(k, opt as any))): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '-'
  const diff = now - timestamp
  if (diff < 60_000) return t('webdav.timeJustNow', { defaultValue: '刚刚' })
  if (diff < 3_600_000) return t('webdav.timeMinutesAgo', { count: Math.floor(diff / 60_000), defaultValue: `${Math.floor(diff / 60_000)} 分钟前` })
  if (diff < 86_400_000) return t('webdav.timeHoursAgo', { count: Math.floor(diff / 3_600_000), defaultValue: `${Math.floor(diff / 3_600_000)} 小时前` })
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 面包屑：根目录 + 逐级路径。 */
export function davBreadcrumbs(path: string, t: (k: string, opt?: any) => string = (k, opt) => String(i18n.t(k, opt as any))): Array<{ name: string; path: string }> {
  const segments = path.split('/').filter(Boolean)
  const crumbs: Array<{ name: string; path: string }> = [{ name: t('webdav.rootDir', { defaultValue: '根目录' }), path: '' }]
  segments.forEach((segment, index) => {
    crumbs.push({ name: segment, path: segments.slice(0, index + 1).join('/') })
  })
  return crumbs
}

/** 当前访问来源（服务端渲染 / 测试环境下退化为空串）。 */
export const currentOrigin = () => (typeof location === 'undefined' ? '' : location.origin)

/** 备份包识别：只给 `.zip` 提供「导入」入口，是否 Legado 备份由服务端二次校验。 */
export const isBackupArchive = (name: string) => name.toLowerCase().endsWith('.zip')

/**
 * 本地书籍识别：只给 TXT / EPUB 提供「导入书籍」入口。
 *
 * **直接复用 [isSupportedLocalBook]**，不另写一份后缀判断 ——
 * 否则两处规则一旦漂移，就会出现「按钮显示了但导入报不支持」的矛盾。
 * 与 [isBackupArchive] 并列，构成文件管理里两种导入入口的判定。
 */
export const isLocalBookFile = (name: string) => isSupportedLocalBook(name)

/**
 * 自动缓存的三种书型。
 *
 * 刻意与 `book_kind` 的字符串对齐（`novel` / `comic` / `audio`），
 * 这样前端 patch 的字段名、服务端设置键名与书架里的类型三处天然一致，不需要再做一次映射。
 */
export type AutoCacheKind = 'novel' | 'comic' | 'audio'

/** 间隔的合法范围，单位**小时**（与服务端 `AUTO_CACHE_MIN/MAX_INTERVAL_HOURS` 同一口径）。 */
export const AUTO_CACHE_INTERVAL_RANGE = [0.1, 240] as const

/** 每轮本数：只有下限（服务端无上限，用户要求「书籍数量无上限」）。 */
export const AUTO_CACHE_BOOKS_RANGE = [1, Number.MAX_SAFE_INTEGER] as const

/** 调试批量缓存运行状态的轮询间隔（毫秒）。 */
const BULK_CACHE_POLL_MS = 2000

async function copyText(text: string, successMessage: string, failureMessage?: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(successMessage)
  } catch {
    toast.warning(failureMessage || i18n.t('common.clipboardNotSupported', '当前环境不支持剪贴板，请手动复制'))
  }
}

export function WebDavSettingsPage({
  settings,
  onSettingsChange,
  onOpenOfflineCache,
}: WebDavSettingsPageProps = {}) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const prompt = usePrompt()
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('section-general')
  const [info, setInfo] = useState<WebDavInfo | null>(null)
  const [path, setPath] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const uploadInputRef = useRef<HTMLInputElement>(null)

  // 进度同步（手机端 bookProgress 文件夹）
  const [syncSettings, setSyncSettings] = useState<ProgressSyncSettings | null>(null)
  const [syncDirInput, setSyncDirInput] = useState('')
  const [syncSaving, setSyncSaving] = useState(false)

  // 备份导出（Legado 格式 zip 写入 WebDAV 存储区）
  const [exportSettings, setExportSettings] = useState<BackupExportSettings | null>(null)
  const [exportDirInput, setExportDirInput] = useState('')
  const [deviceNameInput, setDeviceNameInput] = useState('')
  const [scheduledTimeInput, setScheduledTimeInput] = useState('')
  /**
   * 哪个字段正在保存（`null` = 空闲）。
   *
   * ⚠️ 刻意**不是**一个全局布尔：三个「保存」按钮原先共用它，点任意一个都会让三个按钮
   * 同时从「保存」变成「保存中…」（2 字 → 4 字，按钮变宽），而它们位于 flex 行末尾，
   * 一变宽就把左侧输入框压窄、自身左边缘左移，保存完再弹回 —— 表现就是「闪回 + 向左拖影」。
   */
  const [savingField, setSavingField] = useState<'dir' | 'device' | 'time' | null>(null)
  /** 勾选类开关的忙碌标记：**不改任何按钮文案**，因此不会有宽度变化引起的重排。 */
  const [autoBusy, setAutoBusy] = useState(false)
  /**
   * 总开关没开（或设置还没读出来）⇒ 下面三个子项**整体锁死**：灰掉且不可操作。
   *
   * 这样「自动导出」就是真正的总闸：不开它，子项既改不动、也看不出来是开着的，
   * 避免出现「界面显示已勾选、实际因为总开关没开而完全不生效」的误导。
   */
  const autoLocked = exportSettings === null || !exportSettings.autoExport
  const [exporting, setExporting] = useState(false)

  // 自动缓存（小说 / 漫画 / 有声三组，各自独立 —— 用户要求「三个分开」）
  const [autoCacheSettings, setAutoCacheSettings] = useState<AutoCacheSettings | null>(null)
  /**
   * 三组的「间隔 / 每轮本数」是**本地草稿**，只有点组内「保存」才提交。
   *
   * 勾选类开关（启用 / 忽略内存大小限制）才走「勾了就存」—— 与备份导出的交互风格一致，
   * 但草稿与已存状态必须分开，否则每敲一个数字都会发一次请求。
   */
  const [autoCacheInputs, setAutoCacheInputs] = useState<Record<AutoCacheKind, { interval: string; books: string }>>({
    novel: { interval: '', books: '' },
    comic: { interval: '', books: '' },
    audio: { interval: '', books: '' },
  })
  /** 哪一组正在保存（`null` = 空闲）；只改那一组的按钮文案，避免其它按钮闪宽 */
  const [autoCacheSaving, setAutoCacheSaving] = useState<AutoCacheKind | null>(null)
  /** 勾选类开关的忙碌标记：不改任何按钮文案，因此不会有宽度变化引起的重排 */
  const [autoCacheBusy, setAutoCacheBusy] = useState(false)
  /** 文件页「调试」区域：当前正在触发的批量缓存动作。 */
  const [bulkCacheBusy, setBulkCacheBusy] = useState<BulkShelfCacheAction | null>(null)
  /** 服务端正在运行的批量缓存动作（用于显示进度与启用对应取消按钮）。 */
  const [bulkCacheRunning, setBulkCacheRunning] = useState<Partial<Record<BulkShelfCacheAction, BulkShelfCacheRunning>>>({})
  const [bulkCacheCancelBusy, setBulkCacheCancelBusy] = useState<BulkShelfCacheAction | null>(null)

  // 本地书籍导入（仅 TXT / EPUB）
  const localBookInputRef = useRef<HTMLInputElement>(null)
  const [localBookBusy, setLocalBookBusy] = useState(false)

  /** 产品约束：本地书籍只支持 TXT 与 EPUB，前端先过滤一次，避免上传后才发现不支持。 */
  const LOCAL_BOOK_ACCEPT = LOCAL_BOOK_ACCEPT_ATTR

  const handleImportLocalBooks = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const all = Array.from(files)
    const supported = all.filter(file => isSupportedLocalBook(file.name))
    const rejected = all.filter(file => !isSupportedLocalBook(file.name))
    if (supported.length === 0) {
      toast.warning(t('webdav.onlyTxtEpub', { count: rejected.length, defaultValue: `仅支持 TXT / EPUB 格式，已忽略 ${rejected.length} 个文件` }))
      return
    }
    setLocalBookBusy(true)
    try {
      const result = await api.importLocalBooks(supported)
      const names = result.results.filter(item => item.success).map(item => item.name ?? item.filename)
      if (result.failed === 0 && rejected.length === 0) {
        const namesSummary = names.length ? '：' + names.slice(0, 3).join('、') + (names.length > 3 ? t('source.etcCount', { count: names.length, defaultValue: ' 等' }) : '') : ''
        toast.success(t('webdav.importSuccessBooks', { count: result.imported, names: namesSummary, defaultValue: `成功导入 ${result.imported} 本本地书籍${namesSummary}` }))
      } else {
        // 部分失败要如实说明，否则用户不知道哪几本没进来
        const failedNames = result.results.filter(item => !item.success).map(item => `${item.filename}（${item.error ?? t('common.failed', { defaultValue: '解析失败' })}）`)
        const parts = [t('webdav.importSuccessPart', { count: result.imported, defaultValue: `成功 ${result.imported} 本` })]
        if (result.failed > 0) parts.push(t('webdav.importFailedPart', { count: result.failed, names: failedNames.slice(0, 3).join('；'), defaultValue: `失败 ${result.failed} 本：${failedNames.slice(0, 3).join('；')}` }))
        if (rejected.length > 0) parts.push(t('webdav.importIgnoredPart', { count: rejected.length, defaultValue: `忽略 ${rejected.length} 个非 TXT/EPUB 文件` }))
        toast.warning(parts.join('；'))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.importLocalBooksFailed', { defaultValue: '本地书籍导入失败' }))
    } finally {
      setLocalBookBusy(false)
    }
  }

  const loadSyncSettings = useCallback(async () => {
    try {
      const s = await api.progressSyncSettings()
      setSyncSettings(s)
      setSyncDirInput(s.directoryName)
    } catch {
      // 进度同步配置读取失败不影响文件页其它功能，静默即可
      setSyncSettings(null)
    }
  }, [])

  const handleSaveSyncSettings = async () => {
    const name = syncDirInput.trim()
    if (!name) {
      toast.warning(t('webdav.syncFolderEmpty', { defaultValue: '文件夹名不能为空' }))
      return
    }
    setSyncSaving(true)
    try {
      const saved = await api.saveProgressSyncSettings(name)
      setSyncSettings(saved)
      setSyncDirInput(saved.directoryName)
      if (saved.available) {
        toast.success(t('webdav.syncConfigSaved', { dir: saved.directoryName, count: saved.fileCount, defaultValue: `进度文件夹已设为 ${saved.directoryName}（发现 ${saved.fileCount} 个进度文件）` }))
      } else {
        toast.warning(t('webdav.syncConfigSavedNotExists', { dir: saved.directoryName, defaultValue: `已保存为 ${saved.directoryName}，但该文件夹还不存在，下次同步时会自动创建` }))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.saveFailed', { defaultValue: '保存失败' }))
    } finally {
      setSyncSaving(false)
    }
  }

  const loadExportSettings = useCallback(async () => {
    try {
      const s = await api.backupExportSettings()
      setExportSettings(s)
      setExportDirInput(s.exportDir)
      setDeviceNameInput(s.deviceName)
      setScheduledTimeInput(s.scheduledTime)
    } catch {
      // 与进度同步同理：导出设置读取失败不该影响文件页其它功能
      setExportSettings(null)
    }
  }, [])

  /**
   * 局部保存：`patch` 里只放本次真正要改的字段。
   *
   * @param field   点了哪个「保存」按钮 —— 只有它自己会显示「保存中…」；
   *                传 `null` 表示这是勾选类开关触发的，**不改任何按钮文案**。
   * @param message 成功提示（可选）
   */
  const saveExportPatch = useCallback(async (
    patch: Partial<BackupExportSettings>,
    field: 'dir' | 'device' | 'time' | null,
    message?: string,
  ) => {
    if (field) setSavingField(field)
    else setAutoBusy(true)
    try {
      const saved = await api.saveBackupExportSettings(patch)
      setExportSettings(saved)
      // ⚠️ **只回填被保存的那一个输入框**。原先三个一起回填，等于把用户正在别处输入的
      // 未保存内容悄悄冲掉，视觉上就是「整个框都刷新了一遍」。
      if (field === 'dir') setExportDirInput(saved.exportDir)
      if (field === 'device') setDeviceNameInput(saved.deviceName)
      if (field === 'time') setScheduledTimeInput(saved.scheduledTime)
      if (message) toast.success(message)
      return saved
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.saveFailed', { defaultValue: '保存失败' }))
      return null
    } finally {
      if (field) setSavingField(null)
      else setAutoBusy(false)
    }
  }, [t])

  const handleSaveExportDir = () =>
    void saveExportPatch(
      { exportDir: exportDirInput.trim() },
      'dir',
      t('webdav.exportDirSaved', { dir: exportDirInput.trim() || '/', defaultValue: `导出路径已保存：${exportDirInput.trim() || 'WebDAV 根目录'}` }),
    )

  const handleSaveDeviceName = () =>
    void saveExportPatch(
      { deviceName: deviceNameInput.trim() },
      'device',
      t('webdav.exportDeviceSaved', { name: deviceNameInput.trim() || '—', defaultValue: `设备名后缀已保存：${deviceNameInput.trim() || '（空）'}` }),
    )

  /** 勾选即保存：开关类控件不设独立保存按钮，也不触发任何按钮文案变化。 */
  const handleToggleAutoExport = (checked: boolean) => void saveExportPatch({ autoExport: checked }, null)
  const handleToggleScheduled = (checked: boolean) => void saveExportPatch({ scheduledExport: checked }, null)
  const handleTogglePageClose = (checked: boolean) => void saveExportPatch({ exportOnPageClose: checked }, null)
  const handleToggleBookClose = (checked: boolean) => void saveExportPatch({ exportOnBookClose: checked }, null)

  const handleSaveScheduledTime = () => {
    const value = scheduledTimeInput.trim()
    // 前端先粗校验一次（HH:mm，24 小时制）给出即时反馈；服务端还会再校验一遍
    if (!/^([01]?\d|2[0-3]):[0-5]?\d$/.test(value)) {
      toast.warning(t('webdav.scheduledTimeInvalid', { defaultValue: '定时时间格式应为 HH:mm（24 小时制），如 03:00' }))
      return
    }
    void saveExportPatch({ scheduledTime: value }, 'time', t('webdav.scheduledTimeSaved', { time: value, defaultValue: `定时导出时间已保存：每天 ${value}` }))
  }

  // ------------------------------------------------------------------
  // 自动缓存（小说 / 漫画 / 有声）
  // ------------------------------------------------------------------

  const loadAutoCacheSettings = useCallback(async () => {
    try {
      const s = await api.autoCacheSettings()
      setAutoCacheSettings(s)
      // 每次读回都同步草稿：页面打开时输入框显示的必须是**已保存的真实值**，而不是空框
      setAutoCacheInputs({
        novel: { interval: String(s.novelIntervalHours), books: String(s.novelBooksPerRound) },
        comic: { interval: String(s.comicIntervalHours), books: String(s.comicBooksPerRound) },
        audio: { interval: String(s.audioIntervalHours), books: String(s.audioBooksPerRound) },
      })
    } catch {
      // 与进度同步 / 备份导出同理：自动缓存设置读不到不该影响文件页其它功能
      setAutoCacheSettings(null)
    }
  }, [])

  /**
   * 自动缓存的局部保存：`patch` 里只放本次真正要改的字段。
   *
   * @param group   哪个组点了「保存」—— 只有它自己会显示「保存中…」；
   *                传 `null` 表示勾选类开关触发的，**不改任何按钮文案**。
   */
  const saveAutoCachePatch = useCallback(async (
    patch: Partial<AutoCacheSettings>,
    group: AutoCacheKind | null,
    message?: string,
  ) => {
    if (group) setAutoCacheSaving(group)
    else setAutoCacheBusy(true)
    try {
      const saved = await api.saveAutoCacheSettings(patch)
      setAutoCacheSettings(saved)
      // ⚠️ 只回填被保存的那一组，别把其它组正在输入的草稿冲掉
      if (group === 'novel') {
        setAutoCacheInputs(c => ({ ...c, novel: { interval: String(saved.novelIntervalHours), books: String(saved.novelBooksPerRound) } }))
      } else if (group === 'comic') {
        setAutoCacheInputs(c => ({ ...c, comic: { interval: String(saved.comicIntervalHours), books: String(saved.comicBooksPerRound) } }))
      } else if (group === 'audio') {
        setAutoCacheInputs(c => ({ ...c, audio: { interval: String(saved.audioIntervalHours), books: String(saved.audioBooksPerRound) } }))
      }
      if (message) toast.success(message)
      return saved
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.saveFailed', { defaultValue: '保存失败' }))
      return null
    } finally {
      if (group) setAutoCacheSaving(null)
      else setAutoCacheBusy(false)
    }
  }, [t])

  /** 勾选即保存：启用开关（三组都有）。 */
  const handleToggleAutoCache = (kind: AutoCacheKind, checked: boolean) => {
    const patch: Partial<AutoCacheSettings> =
      kind === 'novel' ? { novelEnabled: checked }
        : kind === 'comic' ? { comicEnabled: checked }
          : { audioEnabled: checked }
    void saveAutoCachePatch(patch, null)
  }

  /** 勾选即保存：「忽略内存大小限制」只有漫画与有声有。 */
  const handleToggleIgnoreQuota = (kind: 'comic' | 'audio', checked: boolean) => {
    void saveAutoCachePatch(kind === 'comic' ? { comicIgnoreQuota: checked } : { audioIgnoreQuota: checked }, null)
  }

  /** 轮询调试批量缓存状态：用于显示“处理中”与启用对应的取消按钮（刷新页面也能恢复）。 */
  const refreshBulkCacheStatus = useCallback(async () => {
    try {
      const status = await api.bulkShelfCacheStatus()
      const next: Partial<Record<BulkShelfCacheAction, BulkShelfCacheRunning>> = {}
      for (const item of status.running) {
        if (item.action === 'intros' || item.action === 'tocs' || item.action === 'novel' || item.action === 'comic' || item.action === 'audio') {
          next[item.action] = item
        }
      }
      setBulkCacheRunning(next)
    } catch {
      // 读状态失败不影响文件页其它功能；下一轮轮询会再试
    }
  }, [])

  useEffect(() => {
    void refreshBulkCacheStatus()
    const timer = window.setInterval(() => { void refreshBulkCacheStatus() }, BULK_CACHE_POLL_MS)
    return () => window.clearInterval(timer)
  }, [refreshBulkCacheStatus])

  /** 文件页「调试」区域：手动触发整架批量缓存（服务端逐本执行）。 */
  const handleBulkCache = async (action: BulkShelfCacheAction) => {
    if (bulkCacheBusy) return
    setBulkCacheBusy(action)
    try {
      const result = await api.bulkShelfCache(action)
      if (result.status === 'started' || result.status === 'queued') {
        const count = result.status === 'started' ? result.total : result.queued
        toast.success(t('webdav.debugCacheStarted', { count, defaultValue: `已开始处理 ${count} 本` }))
      } else if (result.status === 'already_running') {
        toast.info(t('webdav.debugCacheAlreadyRunning', { defaultValue: '任务正在运行中' }))
      } else if (result.status === 'prefetch_disabled') {
        toast.warning(t('webdav.debugCacheDisabled', { defaultValue: '缓存服务未启用' }))
      } else {
        toast.info(t('webdav.debugCacheNothing', { defaultValue: '没有可处理的书籍' }))
      }
      void refreshBulkCacheStatus()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.debugCacheFailed', { defaultValue: '操作失败' }))
    } finally {
      setBulkCacheBusy(null)
    }
  }

  const handleCancelBulkCache = async (action: BulkShelfCacheAction) => {
    if (bulkCacheCancelBusy) return
    setBulkCacheCancelBusy(action)
    try {
      const result = await api.cancelBulkShelfCache(action)
      if (result.status === 'cancelled') {
        toast.info(t('webdav.debugCacheCancelled', { defaultValue: '已取消' }))
        // 先乐观清掉本地运行态，避免等下一轮轮询前仍显示「处理中…」
        setBulkCacheRunning(prev => {
          const next = { ...prev }
          delete next[action]
          return next
        })
      } else {
        toast.info(t('webdav.debugCacheIdle', { defaultValue: '没有正在运行的任务' }))
      }
      void refreshBulkCacheStatus()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.debugCacheFailed', { defaultValue: '操作失败' }))
    } finally {
      setBulkCacheCancelBusy(null)
    }
  }

  /** 组内「保存」：把这一组的间隔与每轮本数一起提交（两者同属一个语义单元）。 */
  const handleSaveAutoCacheGroup = (kind: AutoCacheKind) => {
    const draft = autoCacheInputs[kind]
    const interval = Number(draft.interval.trim())
    const books = Number(draft.books.trim())
    // 前端先粗校验一次给出即时反馈；服务端还会按同一范围再校验一遍（非法值 → 400）
    if (!Number.isFinite(interval) || interval < AUTO_CACHE_INTERVAL_RANGE[0] || interval > AUTO_CACHE_INTERVAL_RANGE[1]) {
      toast.warning(t('webdav.autoCacheIntervalInvalid', {
        min: AUTO_CACHE_INTERVAL_RANGE[0],
        max: AUTO_CACHE_INTERVAL_RANGE[1],
        defaultValue: `间隔需在 ${AUTO_CACHE_INTERVAL_RANGE[0]}~${AUTO_CACHE_INTERVAL_RANGE[1]} 小时之间`,
      }))
      return
    }
    if (!Number.isInteger(books) || books < AUTO_CACHE_BOOKS_RANGE[0]) {
      toast.warning(t('webdav.autoCacheBooksInvalid', {
        min: AUTO_CACHE_BOOKS_RANGE[0],
        max: AUTO_CACHE_BOOKS_RANGE[1],
        defaultValue: `每轮至少 ${AUTO_CACHE_BOOKS_RANGE[0]} 本`,
      }))
      return
    }
    const patch: Partial<AutoCacheSettings> =
      kind === 'novel' ? { novelIntervalHours: interval, novelBooksPerRound: books }
        : kind === 'comic' ? { comicIntervalHours: interval, comicBooksPerRound: books }
          : { audioIntervalHours: interval, audioBooksPerRound: books }
    void saveAutoCachePatch(patch, kind, t('webdav.autoCacheSaved', { defaultValue: '自动缓存设置已保存' }))
  }

  /**
   * 导出备份到 WebDAV 存储区。
   *
   * 导出后必须**刷新当前目录列表**：文件落在「导出路径」里，如果用户正好停在那层目录，
   * 不刷新就看不到刚生成的 zip。
   */
  const handleExportBackup = async () => {
    setExporting(true)
    try {
      const result = await api.backupExport()
      toast.success(
        t('webdav.exportSuccess', {
          name: result.fileName,
          sources: result.sources,
          books: result.books,
          bookmarks: result.bookmarks,
          size: formatDavSize(result.size),
          defaultValue: `已导出 ${result.fileName}（书源 ${result.sources} 个、书籍 ${result.books} 本、书签 ${result.bookmarks} 条、${formatDavSize(result.size)}）`,
        }),
      )
      if (path === (exportSettings?.exportDir ?? '')) void load(path)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.exportFailed', { defaultValue: '备份导出失败' }))
    } finally {
      setExporting(false)
    }
  }

  const load = useCallback(async (target: string) => {
    setLoading(true)
    try {
      setInfo(await api.webDavInfo(target))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.readStatusFailed', { defaultValue: '读取 WebDAV 状态失败' }))
      setInfo(null)
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void load(path)
  }, [path, load])

  useEffect(() => {
    void loadSyncSettings()
  }, [loadSyncSettings])

  useEffect(() => {
    void loadExportSettings()
  }, [loadExportSettings])

  useEffect(() => {
    void loadAutoCacheSettings()
  }, [loadAutoCacheSettings])

  const refresh = () => void load(path)

  // 概览卡片的「复制地址」要用它拼完整 URL；刻意走 currentOrigin() 而不是裸用全局 `origin`，
  // 否则在无头渲染（web/test 的 renderToStaticMarkup）下会取到 undefined。
  const origin = currentOrigin()

  const breadcrumbs = useMemo(() => davBreadcrumbs(path, t), [path, t])
  const entries = info?.entries ?? []

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    setBusy(true)
    let uploaded = 0
    const failures: string[] = []
    for (const file of Array.from(files)) {
      try {
        await api.webDavUpload(joinWebDavPath(path, file.name), file)
        uploaded += 1
      } catch (error) {
        failures.push(`${file.name}：${error instanceof Error ? error.message : t('webdav.uploadFailed', { defaultValue: '上传失败' })}`)
      }
    }
    setBusy(false)
    if (uploaded > 0) toast.success(t('webdav.uploadedCount', { count: uploaded, defaultValue: `已上传 ${uploaded} 个文件` }))
    if (failures.length > 0) toast.error(failures.join('；'))
    if (uploadInputRef.current) uploadInputRef.current.value = ''
    void load(path)
  }

  const handleCreateFolder = async () => {
    const raw = await prompt({
      title: t('webdav.folderNamePrompt', { defaultValue: '新建文件夹名称' }),
      placeholder: t('webdav.folderNamePrompt', { defaultValue: '新建文件夹名称' }),
      required: true,
    })
    const name = raw?.trim()
    if (!name) return
    setBusy(true)
    try {
      await api.webDavCreateFolder(joinWebDavPath(path, name))
      toast.success(t('webdav.folderCreated', { defaultValue: '文件夹已创建' }))
      void load(path)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.createFolderFailed', { defaultValue: '创建文件夹失败' }))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (entry: { name: string; path: string; directory: boolean }) => {
    const targetName = entry.directory ? t('webdav.folder', { defaultValue: '文件夹' }) : t('webdav.file', { defaultValue: '文件' })
    const extraMsg = entry.directory ? t('webdav.deleteDirExtra', { defaultValue: '其中的内容会一并删除。' }) : ''
    const ok = await confirm({
      message: t('webdav.deleteEntryConfirm', { target: targetName, name: entry.name, extra: extraMsg, defaultValue: `确定要删除${targetName}「${entry.name}」吗？${extraMsg}` }),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await api.webDavDelete(entry.path)
      toast.success(t('webdav.deleted', { defaultValue: '已删除' }))
      void load(path)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.deleteFailed', { defaultValue: '删除失败' }))
    } finally {
      setBusy(false)
    }
  }

  const handleImport = async (entry: { name: string; path: string }) => {
    const ok = await confirm({
      message: t('webdav.importBackupConfirm', { name: entry.name, defaultValue: `导入备份「${entry.name}」？\n会写入其中的书源、替换净化规则、书架、分组、书签与阅读进度（同名书源/规则按其 ID 覆盖，书架按书合并，进度只在更新时间较新时覆盖）。\n\n只有**手机本地图书**会被跳过——content:// / file:// 这类路径指向手机本机文件，服务端读不到。文本、漫画与听书都会正常导入（各自进对应的阅读器）；挂在被跳过书籍上的书签同样跳过。` }),
    })
    if (!ok) return
    setBusy(true)
    try {
      const summary = await api.webDavImport(entry.path)
      const total = (a: number, b: number) => a + b
      // 提示**由服务端摘要数据驱动**（见 backupImportNotes）：
      // 只有真的跳过了手机本地图书才报"已跳过"，漫画/听书不再出现在"被忽略"里。
      const { skipNote, coverNote, markNote, queuedNote } = backupImportNotes(summary, t)
      if (total(summary.sources, summary.sourcesUpdated) + total(summary.rules, summary.rulesUpdated) + total(summary.books, summary.booksUpdated) === 0) {
        toast.warning(t('webdav.backupEmptyWarning', { skipNote, defaultValue: `备份包里没有可导入的内容（已忽略 RSS / TTS / 主题等条目）${skipNote}` }))
      } else {
        // 书源分组没有独立文件，它是书源自带的 `bookSourceGroup`，随书源一起落库；
        // 只有带进来过才提一句，避免在提示里堆一个恒为 0 的字段。
        const sourceGroupNote = (summary.sourceGroups ?? 0) > 0
          ? t('webdav.backupSourceGroupsNote', { count: summary.sourceGroups, defaultValue: `（含书源分组 ${summary.sourceGroups} 个）` })
          : ''
        toast.success(
          t('webdav.backupImportSuccessSummary', {
            sources: total(summary.sources, summary.sourcesUpdated),
            sourceGroupNote,
            rules: total(summary.rules, summary.rulesUpdated),
            books: total(summary.books, summary.booksUpdated),
            progress: summary.progress,
            markNote,
            skipNote,
            coverNote,
            queuedNote,
            defaultValue:
              `导入完成：书源 ${total(summary.sources, summary.sourcesUpdated)}${sourceGroupNote}，` +
              `替换规则 ${total(summary.rules, summary.rulesUpdated)}，` +
              `书籍 ${total(summary.books, summary.booksUpdated)}，阅读进度 ${summary.progress}` +
              markNote +
              skipNote +
              coverNote +
              queuedNote,
          }),
          // 导入结果这一条信息量大（书源/规则/书籍/进度/跳过/封面/后台补抓受理），
          // 用户要求「提示显示成功什么的的时间长一些，5s」⇒ 只把**这一条**延长，
          // 其余 toast 一律保持默认。toast API 本身是 `success(message, duration)`
          // （无同 key 覆盖/去重，每条各自计时），所以 5s 一定生效。
          5000,
        )
      }
      void load(path)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.backupImportFailed', { defaultValue: '备份导入失败' }))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 把 WebDAV 存储区里的**一本书**导入书架（TXT / EPUB）。
   *
   * 与「导入本地书籍」（浏览器上传）等价，只是字节已经在服务器上，
   * 所以直接传路径、不必再上传一遍 —— 对放在 WebDAV 里的大文件尤其省事。
   */
  const handleImportWebDavBook = async (entry: { name: string; path: string }) => {
    setBusy(true)
    try {
      const result = await api.importWebDavBook(entry.path)
      const item = result.results[0]
      if (item?.success) {
        toast.success(t('webdav.importedBookSuccess', { name: item.name ?? entry.name, chapters: item.totalChapters ? `（${item.totalChapters} 章）` : '', defaultValue: `已导入《${item.name ?? entry.name}》${item.totalChapters ? `（${item.totalChapters} 章）` : ''}` }))
      } else {
        toast.error(item?.error ?? t('webdav.importFailed', { defaultValue: '导入失败' }))
      }
      void load(path)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('webdav.importBookFailed', { defaultValue: '导入书籍失败' }))
    } finally {
      setBusy(false)
    }
  }

  const jumpToSection = (id: SettingsSectionId) => {
    setActiveSection(id)
    if (typeof document !== 'undefined') {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  return (
    <main className="webdav-page">
      <PageHeader
        title={t('settings.pageTitle', '数据与设置')}
        subtitle={t('settings.pageDesc', '管理外观主题、移动端底栏、WebDAV 文件与进度同步、备份导入导出、本地书籍与离线缓存。')}
        actions={
          <button type="button" className="ghost-button" onClick={refresh} disabled={loading}>
            <Icon name="refresh" />
            <span>{t('common.refresh', { defaultValue: '刷新' })}</span>
          </button>
        }
      />

      <nav className="settings-anchor-bar" aria-label={t('settings.navAria', '设置分节导航')}>
        {SETTINGS_SECTIONS.map(sec => (
          <a
            key={sec.id}
            href={`#${sec.id}`}
            className={`settings-anchor-link ${activeSection === sec.id ? 'is-active' : ''}`}
            onClick={e => {
              e.preventDefault()
              jumpToSection(sec.id)
            }}
          >
            <Icon name={sec.icon} />
            <span>{t(sec.labelKey, sec.fallback)}</span>
          </a>
        ))}
      </nav>

      {/* Section 1: Appearance & General (includes 2-6 tab BottomNavConfigurator) */}
      <GeneralSettingsSection
        settings={settings}
        onSettingsChange={onSettingsChange}
        onOpenOfflineCache={onOpenOfflineCache}
      />

      {/* Section 2: WebDAV File Service & Progress Sync */}
      <section id="section-webdav" className="settings-section" aria-labelledby="settings-webdav-title">
        <div className="settings-section__head">
          <div>
            <span className="section-kicker">{t('webdav.sectionKicker', { defaultValue: '文件服务' })}</span>
            <h2 id="settings-webdav-title" className="settings-section__title">
              {t('settings.sectionWebdav', 'WebDAV 文件与进度同步')}
            </h2>
            <p className="settings-section__desc">
              {t('webdav.sectionDesc', { defaultValue: '把电脑或手机上的文件直接投递到服务器数据目录；也能在这里同步阅读进度、导入本地书籍，或按 Legado 格式导出备份。' })}
            </p>
          </div>
        </div>

      <section className="webdav-status-grid">
        <article className="webdav-card">
          <span className="webdav-card-label">{t('webdav.serviceStatus', { defaultValue: '服务状态' })}</span>
          <strong className="webdav-card-value">
            <span className="webdav-status-dot" />{t('webdav.running', { defaultValue: '运行中' })}
          </strong>
          <span className="webdav-card-hint">{t('webdav.builtInHint', { defaultValue: '已内置在服务端，无需额外端口或容器' })}</span>
        </article>
        <article className="webdav-card">
          <span className="webdav-card-label">{t('webdav.accessUrl', { defaultValue: '访问地址' })}</span>
          <strong className="webdav-card-value webdav-card-mono">{origin}{info?.url ?? '/webdav'}</strong>
          <button
            type="button"
            className="subtle-button"
            onClick={() => void copyText(`${origin}${info?.url ?? '/webdav'}`, t('webdav.urlCopied', { defaultValue: '访问地址已复制' }))}
          >
            <Icon name="copy" />
            <span>{t('webdav.copyUrl', { defaultValue: '复制地址' })}</span>
          </button>
        </article>
        <article className="webdav-card">
          <span className="webdav-card-label">{t('webdav.authScheme', { defaultValue: '认证方式' })}</span>
          <strong className="webdav-card-value">HTTP Basic</strong>
          <span className="webdav-card-hint">{t('webdav.authHint', { defaultValue: '用户名任意填写，密码即当前登录密码' })}</span>
        </article>
        <article className="webdav-card">
          <span className="webdav-card-label">{t('webdav.storedData', { defaultValue: '已存数据' })}</span>
          <strong className="webdav-card-value">
            {info ? t('webdav.filesAndBytes', { count: info.fileCount, size: formatDavSize(info.totalBytes), defaultValue: `${info.fileCount} 个文件 · ${formatDavSize(info.totalBytes)}` }) : '—'}
          </strong>
          <span className="webdav-card-hint">{info ? t('webdav.dirsAndPath', { count: info.directoryCount, path: info.directory, defaultValue: `${info.directoryCount} 个文件夹 · ${info.directory}` }) : t('common.loading', { defaultValue: '正在读取…' })}</span>
        </article>
      </section>

      <section className="webdav-section">
        <h2 className="webdav-section-title">{t('webdav.syncTitle', { defaultValue: '阅读进度同步' })}</h2>
        <p className="webdav-section-desc">
          {t('webdav.syncDesc', { defaultValue: '读取并写回 Legado 手机端的进度文件夹。打开书籍时会取「数据库」与「进度文件」中较新的一份；之后每翻一章都会自动写回进度文件，手机与网页进度保持一致。' })}
        </p>
        <div className="progress-sync-card">
          {/* 输入框后面直接跟「保存」，不再单列一行按钮区（原「重新读取」按钮已删除：
              每次进入本页都会自动读取，手动刷新没有意义） */}
          <div className="progress-sync-row">
            <label className="progress-sync-field">
              <span className="progress-sync-label">{t('webdav.syncFolderLabel', { defaultValue: '进度文件夹名' })}</span>
              <input
                type="text"
                value={syncDirInput}
                placeholder="bookProgress"
                onChange={e => setSyncDirInput(e.target.value)}
                spellCheck={false}
                disabled={syncSaving}
              />
            </label>
            <button type="button" className="primary-button" onClick={() => void handleSaveSyncSettings()} disabled={syncSaving}>
              {syncSaving ? t('common.saving', { defaultValue: '保存中…' }) : t('common.save', { defaultValue: '保存' })}
            </button>
          </div>
          <small className="progress-sync-hint">
            {t('webdav.syncFolderHint', { defaultValue: '相对 WebDAV 根目录。手机端备份通常是 legado/bookProgress，就按这个填（支持多级子目录）。' })}
          </small>
          <div className="progress-sync-status">
            {syncSettings === null ? (
              <span className="progress-sync-badge is-warn">{t('webdav.syncBadgeWarn', { defaultValue: '未读取到配置' })}</span>
            ) : syncSettings.available ? (
              <>
                <span className="progress-sync-badge is-ok">{t('webdav.syncBadgeEnabled', { defaultValue: '已启用' })}</span>
                <span className="progress-sync-path">
                  {t('webdav.syncFolderInfo', { path: syncSettings.directoryPath, count: syncSettings.fileCount, defaultValue: `${syncSettings.directoryPath} · 已发现 ${syncSettings.fileCount} 个进度文件` })}
                </span>
              </>
            ) : (
              <>
                <span className="progress-sync-badge is-warn">{t('webdav.syncBadgeNotCreated', { defaultValue: '文件夹不存在' })}</span>
                <span className="progress-sync-path">
                  {t('webdav.syncFolderPending', { path: info?.directory ?? 'webdav', name: syncSettings.directoryName, defaultValue: `路径 ${info?.directory ?? 'webdav'}/${syncSettings.directoryName} 尚未创建，首次同步时会自动建好` })}
                </span>
              </>
            )}
          </div>
        </div>
      </section>

      <section className="webdav-section">
        <div className="webdav-files-head">
          <h2 className="webdav-section-title">{t('webdav.fileManagerTitle', { defaultValue: '文件管理' })}</h2>
          <div className="webdav-files-actions">
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              hidden
              onChange={event => void handleUpload(event.target.files)}
            />
            <button type="button" className="subtle-button" onClick={handleCreateFolder} disabled={busy}>
              <Icon name="plus" />
              <span>{t('webdav.newFolder', { defaultValue: '新建文件夹' })}</span>
            </button>
            <button
              type="button"
              className="subtle-button"
              onClick={() => void handleExportBackup()}
              disabled={busy || exporting}
              title={t('webdav.exportBackupTitle', { defaultValue: '按 Legado 备份格式导出书源及分组、书架及分组、阅读进度到导出路径' })}
            >
              <Icon name="download" />
              <span>{exporting ? t('webdav.exporting', { defaultValue: '导出中…' }) : t('webdav.exportBackup', { defaultValue: '导出备份' })}</span>
            </button>
            <button type="button" className="primary-button" onClick={() => uploadInputRef.current?.click()} disabled={busy}>
              <Icon name="upload" />
              <span>{busy ? t('common.loading', { defaultValue: '处理中…' }) : t('webdav.uploadFile', { defaultValue: '上传文件' })}</span>
            </button>
          </div>
        </div>

        <nav className="webdav-breadcrumbs" aria-label={t('webdav.breadcrumbsAria', { defaultValue: 'WebDAV 目录路径' })}>
          {breadcrumbs.map((crumb, index) => (
            <React.Fragment key={crumb.path || 'root'}>
              {index > 0 && <span className="webdav-crumb-sep">/</span>}
              <button
                type="button"
                className={crumb.path === path ? 'webdav-crumb active' : 'webdav-crumb'}
                onClick={() => setPath(crumb.path)}
              >
                {crumb.name}
              </button>
            </React.Fragment>
          ))}
        </nav>

        {loading ? (
          <p className="webdav-empty">{t('webdav.loadingDirectory', { defaultValue: '正在读取目录…' })}</p>
        ) : entries.length === 0 ? (
          <p className="webdav-empty">{t('webdav.emptyDirectory', { defaultValue: '这个目录还是空的，点击右上角「上传文件」投递第一个文件。' })}</p>
        ) : (
          <ul className="webdav-file-list">
            {entries.map(entry => (
              <li key={entry.path} className="webdav-file-row">
                <span className={`webdav-file-icon ${entry.directory ? 'is-folder' : ''}`}>
                  <Icon name={entry.directory ? 'folder' : 'file'} />
                </span>
                <div className="webdav-file-main">
                  {entry.directory ? (
                    <button type="button" className="webdav-file-name is-link" onClick={() => setPath(entry.path)}>
                      {entry.name}
                    </button>
                  ) : (
                    <span className="webdav-file-name">{entry.name}</span>
                  )}
                  <span className="webdav-file-meta">
                    {entry.directory ? t('webdav.folder', { defaultValue: '文件夹' }) : formatDavSize(entry.size)} · {formatDavTime(entry.modifiedAt, Date.now(), t)}
                  </span>
                </div>
                <div className="webdav-file-actions">
                  {!entry.directory && isBackupArchive(entry.name) && (
                    <button
                      type="button"
                      className="subtle-button"
                      onClick={() => void handleImport(entry)}
                      disabled={busy}
                      title={t('webdav.importBackupTitle', { defaultValue: '导入 Legado 备份包中的书源、替换规则、书架与阅读进度' })}
                    >
                      <Icon name="importFile" />
                      <span>{t('webdav.importBackup', { defaultValue: '导入' })}</span>
                    </button>
                  )}
                  {!entry.directory && isLocalBookFile(entry.name) && (
                    <button
                      type="button"
                      className="subtle-button"
                      onClick={() => void handleImportWebDavBook(entry)}
                      disabled={busy}
                      title={t('webdav.importBookToShelfTitle', { defaultValue: '把这本书导入书架（仅 TXT / EPUB），导入后可直接阅读' })}
                    >
                      <Icon name="book" />
                      <span>{t('webdav.importBookToShelf', { defaultValue: '导入书籍' })}</span>
                    </button>
                  )}
                  {!entry.directory && (
                    <a
                      className="subtle-button"
                      href={webDavFileUrl(entry.path)}
                      download={entry.name}
                      title={t('webdav.download', { defaultValue: '下载' })}
                    >
                      <Icon name="download" />
                      <span>{t('webdav.download', { defaultValue: '下载' })}</span>
                    </a>
                  )}
                  <button
                    type="button"
                    className="danger-btn"
                    onClick={() => void handleDelete(entry)}
                    disabled={busy}
                    title={t('common.delete', { defaultValue: '删除' })}
                  >
                    <Icon name="trash" />
                    <span>{t('common.delete', { defaultValue: '删除' })}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="webdav-notice">
        <Icon name="settings" />
        <span>{t('webdav.securityHint', { defaultValue: 'WebDAV 使用 HTTP Basic 认证，公网部署请务必通过 HTTPS 反向代理访问；反代层还需调大 client_max_body_size 才能上传大文件。' })}</span>
      </p>
      </section>

      {/* Section 3: Backup Export & Local Books */}
      <section id="section-backup" className="settings-section" aria-labelledby="settings-backup-title">
        <div className="settings-section__head">
          <div>
            <h2 id="settings-backup-title" className="settings-section__title">
              {t('settings.sectionBackup', '数据备份与本地书')}
            </h2>
          </div>
        </div>

      <section className="webdav-section">
        <h2 className="webdav-section-title">{t('webdav.exportTitle', { defaultValue: '备份导出' })}</h2>
        <p className="webdav-section-desc">
          {t('webdav.exportDesc', { defaultValue: '按 Legado 备份包格式导出书源及其分组、书架及书籍分组、阅读进度，写入下面的导出路径。导出的 zip 会出现在「文件管理」里，可直接下载，也能被手机 App 通过 WebDAV 取走。' })}
        </p>
        <div className="progress-sync-card">
          {/* 两个字段**各自独立保存**：导出行一个按钮、设备名行一个按钮 */}
          <div className="progress-sync-row">
            <label className="progress-sync-field">
              <span className="progress-sync-label">{t('webdav.exportPathLabel', { defaultValue: '导出路径' })}</span>
              <input
                type="text"
                value={exportDirInput}
                placeholder="legado"
                onChange={e => setExportDirInput(e.target.value)}
                spellCheck={false}
                disabled={savingField === 'dir'}
              />
            </label>
            <button type="button" className="primary-button" onClick={handleSaveExportDir} disabled={savingField === 'dir'}>
              {savingField === 'dir' ? t('common.saving', { defaultValue: '保存中…' }) : t('common.save', { defaultValue: '保存' })}
            </button>
          </div>
          <div className="progress-sync-row">
            <label className="progress-sync-field">
              <span className="progress-sync-label">{t('webdav.exportDeviceLabel', { defaultValue: '设备名后缀' })}</span>
              <input
                type="text"
                value={deviceNameInput}
                placeholder="web"
                onChange={e => setDeviceNameInput(e.target.value)}
                spellCheck={false}
                disabled={savingField === 'device'}
              />
            </label>
            <button type="button" className="primary-button" onClick={handleSaveDeviceName} disabled={savingField === 'device'}>
              {savingField === 'device' ? t('common.saving', { defaultValue: '保存中…' }) : t('common.save', { defaultValue: '保存' })}
            </button>
          </div>
          <small className="progress-sync-hint">
            {t('webdav.exportHint', { defaultValue: '导出路径相对 WebDAV 根目录，留空即根目录（支持多级子目录）。设备名拼在日期之后，生成 backup2026-09-30-web.zip 这样的文件名；留空则只有日期。' })}
          </small>

          {/* 自动导出（顶格总开关）+ 下面 3 个子选项（统一缩进）；勾选类开关**勾了就直接保存** */}
          <div className="export-auto-block">
            <label className="export-auto-switch is-master">
              <input
                type="checkbox"
                checked={exportSettings?.autoExport ?? false}
                onChange={e => handleToggleAutoExport(e.target.checked)}
                disabled={autoBusy || exportSettings === null}
              />
              <span>{t('webdav.autoExportMaster', { defaultValue: '自动导出' })}</span>
              <small>{t('webdav.autoExportMasterHint', { defaultValue: '总开关，关掉后下面三个选项都不生效' })}</small>
            </label>

            <div className={`export-auto-children ${autoLocked ? 'is-locked' : ''}`}>
              <div className="export-auto-row">
                <label className="export-auto-switch">
                  <input
                    type="checkbox"
                    checked={exportSettings?.scheduledExport ?? false}
                    onChange={e => handleToggleScheduled(e.target.checked)}
                    disabled={autoLocked || autoBusy}
                  />
                  <span>{t('webdav.scheduledExport', { defaultValue: '定时导出' })}</span>
                </label>
                <input
                  type="text"
                  className="export-time-input"
                  value={scheduledTimeInput}
                  placeholder="03:00"
                  inputMode="numeric"
                  maxLength={5}
                  onChange={e => setScheduledTimeInput(e.target.value)}
                  disabled={autoLocked || savingField === 'time'}
                  aria-label={t('webdav.scheduledTimeLabel', { defaultValue: '定时导出时间（24 小时制）' })}
                />
                <button type="button" className="subtle-button" onClick={handleSaveScheduledTime} disabled={autoLocked || savingField === 'time'}>
                  {savingField === 'time' ? t('common.saving', { defaultValue: '保存中…' }) : t('common.save', { defaultValue: '保存' })}
                </button>
                <small className="export-auto-note">{t('webdav.scheduledTimeNote', { defaultValue: '24 小时制，如 03:00 / 14:30' })}</small>
              </div>

              <div className="export-auto-row">
                <label className="export-auto-switch">
                  <input
                    type="checkbox"
                    checked={exportSettings?.exportOnPageClose ?? false}
                    onChange={e => handleTogglePageClose(e.target.checked)}
                    disabled={autoLocked || autoBusy}
                  />
                  <span>{t('webdav.exportOnPageClose', { defaultValue: '关闭网页时自动导出' })}</span>
                </label>
              </div>

              <div className="export-auto-row">
                <label className="export-auto-switch">
                  <input
                    type="checkbox"
                    checked={exportSettings?.exportOnBookClose ?? false}
                    onChange={e => handleToggleBookClose(e.target.checked)}
                    disabled={autoLocked || autoBusy}
                  />
                  <span>{t('webdav.exportOnBookClose', { defaultValue: '关闭书籍时自动导出' })}</span>
                </label>
              </div>
            </div>
          </div>
          <small className="progress-sync-hint">
            {t('webdav.autoExportHint', { defaultValue: '同一天、同一设备名只保留最新一份（新备份直接覆盖旧备份）。开关勾选后立即生效。' })}
          </small>
          {exportSettings !== null && (
            <div className="progress-sync-status">
              <span className="progress-sync-badge is-ok">{t('webdav.exportBadgeSaved', { defaultValue: '已配置' })}</span>
              <span className="progress-sync-path">
                {t('webdav.exportCurrent', { dir: exportSettings.exportDir || '/', name: exportSettings.deviceName || t('webdav.exportNoDevice', { defaultValue: '未设设备名' }), defaultValue: `导出到 ${exportSettings.exportDir || 'WebDAV 根目录'} · ${exportSettings.deviceName || '未设设备名'}` })}
              </span>
            </div>
          )}
        </div>
      </section>

      <section className="webdav-section">
        <div className="webdav-files-head">
          <h2 className="webdav-section-title">{t('webdav.localBooksTitle', { defaultValue: '本地书籍' })}</h2>
          <div className="webdav-files-actions">
            <input
              ref={localBookInputRef}
              type="file"
              multiple
              hidden
              accept={LOCAL_BOOK_ACCEPT}
              onChange={event => {
                void handleImportLocalBooks(event.target.files)
                // 清空 value，否则连续选同一个文件不会再触发 change
                event.target.value = ''
              }}
            />
            <button
              type="button"
              className="primary-button"
              onClick={() => localBookInputRef.current?.click()}
              disabled={localBookBusy}
            >
              <Icon name="upload" />
              <span>{localBookBusy ? t('webdav.importing', { defaultValue: '导入中…' }) : t('webdav.importLocalBooks', { defaultValue: '导入本地书籍' })}</span>
            </button>
          </div>
        </div>
        <p className="webdav-section-desc">
          {t('webdav.localBooksHint', { defaultValue: '支持 TXT 与 EPUB 两种格式，可一次选择多本。TXT 会自动探测编码（UTF-8 / GB18030）并按章节标题智能分章；EPUB 会读取其自带目录与封面。导入后书籍进入书架，可直接在线阅读。' })}
        </p>
      </section>
      </section>

      {/* Section 4: Offline Cache & Advanced Diagnostics */}
      <section id="section-cache" className="settings-section" aria-labelledby="settings-cache-title">
        <div className="settings-section__head">
          <div>
            <h2 id="settings-cache-title" className="settings-section__title">
              {t('settings.sectionCache', '离线缓存与高级调试')}
            </h2>
          </div>
        </div>

      <section className="webdav-section">
        <h2 className="webdav-section-title">{t('webdav.autoCacheTitle', { defaultValue: '自动缓存' })}</h2>
        <p className="webdav-section-desc">
          {t('webdav.autoCacheDesc', { defaultValue: '按书型分开配置：每隔多少分钟，自动挑几本「还没缓存完」的书排队缓存。小说、漫画、有声三组互不影响；勾选后立即生效，间隔与每轮本数点该组的「保存」才提交。' })}
        </p>
        <div className="auto-cache-groups">
          {([
            { kind: 'novel' as const, title: t('webdav.autoCacheNovel', { defaultValue: '小说' }), quota: false },
            { kind: 'comic' as const, title: t('webdav.autoCacheComic', { defaultValue: '漫画' }), quota: true },
            { kind: 'audio' as const, title: t('webdav.autoCacheAudio', { defaultValue: '有声' }), quota: true },
          ]).map(group => {
            const settings = autoCacheSettings
            // 三组的字段名与服务端的设置键名同源（`<kind>Enabled` / `<kind>IntervalMinutes` / ...），
            // 这里仍然逐个写出来：动态拼字段名 TS 查不出错，写错了只会在运行时静默变成 undefined。
            const enabled = settings === null ? false
              : group.kind === 'novel' ? settings.novelEnabled
                : group.kind === 'comic' ? settings.comicEnabled
                  : settings.audioEnabled
            const ignoreQuota = settings === null ? false
              : group.kind === 'comic' ? settings.comicIgnoreQuota
                : group.kind === 'audio' ? settings.audioIgnoreQuota
                  : false
            const draft = autoCacheInputs[group.kind]
            const saving = autoCacheSaving === group.kind
            const disabled = autoCacheBusy || settings === null
            const updateDraft = (field: 'interval' | 'books', value: string) =>
              setAutoCacheInputs(current => ({
                ...current,
                [group.kind]: { ...current[group.kind], [field]: value },
              }))
            return (
              <div className="auto-cache-group" data-kind={group.kind} key={group.kind}>
                <h3 className="auto-cache-group-title">{group.title}</h3>
                <label className="export-auto-switch">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={e => handleToggleAutoCache(group.kind, e.target.checked)}
                    disabled={disabled}
                    aria-label={`${group.title} ${t('webdav.autoCacheEnable', { defaultValue: '启用' })}`}
                  />
                  <span>{t('webdav.autoCacheEnable', { defaultValue: '启用' })}</span>
                </label>
                <div className="auto-cache-row">
                  <label className="auto-cache-field">
                    <span>{t('webdav.autoCacheEvery', { defaultValue: '每隔' })}</span>
                    <input
                      type="number"
                      min={AUTO_CACHE_INTERVAL_RANGE[0]}
                      max={AUTO_CACHE_INTERVAL_RANGE[1]}
                      value={draft.interval}
                      onChange={e => updateDraft('interval', e.target.value)}
                      disabled={saving || disabled}
                      aria-label={t('webdav.autoCacheIntervalAria', { n: draft.interval, defaultValue: `每隔 ${draft.interval} 小时` })}
                    />
                    <span>{t('webdav.autoCacheHours', { defaultValue: '小时' })}</span>
                  </label>
                  <label className="auto-cache-field">
                    <span>{t('webdav.autoCachePerRound', { defaultValue: '每轮' })}</span>
                    <input
                      type="number"
                      min={AUTO_CACHE_BOOKS_RANGE[0]}
                      max={AUTO_CACHE_BOOKS_RANGE[1]}
                      value={draft.books}
                      onChange={e => updateDraft('books', e.target.value)}
                      disabled={saving || disabled}
                      aria-label={t('webdav.autoCacheBooksAria', { n: draft.books, defaultValue: `每轮 ${draft.books} 本` })}
                    />
                    <span>{t('webdav.autoCacheBooks', { defaultValue: '本' })}</span>
                  </label>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => handleSaveAutoCacheGroup(group.kind)}
                    disabled={saving || disabled}
                  >
                    {saving ? t('common.saving', { defaultValue: '保存中…' }) : t('common.save', { defaultValue: '保存' })}
                  </button>
                </div>
                {group.quota && (
                  // 「忽略内存大小限制」**各自放在自己那组下面**（用户明确要求），且只有漫画/有声有
                  <label className="export-auto-switch auto-cache-quota">
                    <input
                      type="checkbox"
                      checked={ignoreQuota}
                      onChange={e => handleToggleIgnoreQuota(group.kind as 'comic' | 'audio', e.target.checked)}
                      disabled={disabled}
                    />
                    <span>{t('webdav.autoCacheIgnoreQuota', { defaultValue: '忽略内存大小限制' })}</span>
                  </label>
                )}
              </div>
            )
          })}
        </div>
        <small className="progress-sync-hint">
          {t('webdav.autoCacheHint', { defaultValue: '「忽略内存大小限制」勾上后，这本自动缓存的书会被 pin 住、不会被缓存清理淘汰（漫画与有声各自的配额限制不再生效）。小说的正文缓存不占图/音配额，因此没有这一项。' })}
        </small>
      </section>

      {onOpenOfflineCache && (
        <div className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="database" />
              <span>{t('settings.browserOfflineCache', '浏览器本机离线缓存')}</span>
            </h3>
            <button type="button" className="subtle-button" onClick={onOpenOfflineCache}>
              <Icon name="sliders" />
              <span>{t('settings.openOfflineCache', '管理本机缓存')}</span>
            </button>
          </div>
          <p className="settings-card__desc">
            {t('settings.browserOfflineCacheDesc', '管理当前设备 IndexedDB 中已下载的正文、漫画与音频缓存。')}
          </p>
        </div>
      )}

      <details className="settings-details">
        <summary className="settings-details__summary">
          <span className="settings-details__summary-main">
            <Icon name="activity" />
            <span>{t('settings.debugAdvancedSummary', '高级调试与批量缓存诊断')}</span>
          </span>
          <Icon name="chevronDown" className="settings-details__chevron" />
        </summary>
        <div className="settings-details__body">
        <h2 className="webdav-section-title">{t('webdav.debugCacheTitle', { defaultValue: '调试' })}</h2>
        <p className="webdav-section-desc">
          {t('webdav.debugCacheDesc', { defaultValue: '手动批量缓存书架内容（调试用）。缓存简介与目录在后台执行；小说、有声、漫画进入各自缓存队列。' })}
        </p>
        <div className="debug-cache-actions">
          {([
            { action: 'intros' as const, label: t('webdav.debugCacheIntros', { defaultValue: '缓存所有简介' }) },
            { action: 'tocs' as const, label: t('webdav.debugCacheTocs', { defaultValue: '缓存所有目录' }) },
            { action: 'novel' as const, label: t('webdav.debugCacheNovels', { defaultValue: '缓存所有小说' }) },
            { action: 'comic' as const, label: t('webdav.debugCacheComics', { defaultValue: '缓存所有漫画' }) },
            { action: 'audio' as const, label: t('webdav.debugCacheAudios', { defaultValue: '缓存所有有声' }) },
          ]).map(item => {
            const running = bulkCacheRunning[item.action]
            const cacheBusy = bulkCacheBusy === item.action || Boolean(running)
            return (
              <div className="debug-cache-item" key={item.action}>
                <button
                  type="button"
                  className="subtle-button"
                  disabled={bulkCacheBusy !== null || Boolean(running)}
                  onClick={() => void handleBulkCache(item.action)}
                >
                  {cacheBusy
                    ? t('webdav.debugCacheRunning', { defaultValue: '处理中…' })
                    : item.label}
                </button>
                <button
                  type="button"
                  className="subtle-button debug-cache-cancel"
                  disabled={!running || bulkCacheCancelBusy !== null}
                  title={running?.current ? `${running.processed}/${running.total} · ${running.current}` : undefined}
                  onClick={() => void handleCancelBulkCache(item.action)}
                >
                  {bulkCacheCancelBusy === item.action
                    ? t('webdav.debugCacheCancelling', { defaultValue: '取消中…' })
                    : t('webdav.debugCacheCancel', { defaultValue: '取消' })}
                </button>
              </div>
            )
          })}
        </div>
        </div>
      </details>
      </section>
    </main>
  )
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type NetworkImportPreview, type SourceGroupSummary, type SourceSummary, UNGROUPED_SOURCE_GROUP } from '../../api'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'
import { toast } from '../../Toast'
import { useConfirm } from '../../ui/ConfirmDialog'
import { SourceLoginModal } from '../../SourceLoginModal'
import { NetworkImportModal } from '../../NetworkImportModal'
import { SourceHealthModal } from '../../SourceHealthModal'
import { SourceGroupManagerModal } from '../../SourceGroupManagerModal'
import { SourceEditor } from './SourceEditor'
import { PageHeader } from '../../ui/PageHeader'
import { EmptyState } from '../../ui/EmptyState'

type SourceStatusFilter = 'all' | 'enabled' | 'disabled' | 'login'

export function SourcesPage({ selected, onSelect, onSourcesChange }: { selected: SourceSummary | null; onSelect: (source: SourceSummary | null) => void; onSourcesChange: () => void }) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const [sources, setSources] = useState<SourceSummary[]>([])
  /** 服务端聚合的分组概览（名字 + 总数 + 已启用数），供「分组管理」面板使用。 */
  const [groupSummaries, setGroupSummaries] = useState<SourceGroupSummary[]>([])
  const [query, setQuery] = useState('')
  const [groupFilter, setGroupFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<SourceStatusFilter>('all')
  const [notice, setNotice] = useState('')
  const [importing, setImporting] = useState(false)
  const [isBatchMode, setIsBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [showHealthModal, setShowHealthModal] = useState(false)
  const [showGroupManager, setShowGroupManager] = useState(false)
  const [busyBatch, setBusyBatch] = useState(false)
  const [loginModalSource, setLoginModalSource] = useState<SourceSummary | null>(null)
  /** 网络导入弹窗是否打开（与「导入 JSON」并列的另一种导入方式）。 */
  const [showNetworkImport, setShowNetworkImport] = useState(false)
  /**
   * 本地文件导入时，预览接口返回的结果与文件名。
   *
   * 有值时弹窗走「本地模式」：不再拉取，直接把这份预览列出来让用户挑。
   */
  const [localImportPreview, setLocalImportPreview] = useState<NetworkImportPreview | null>(null)
  const [localImportLabel, setLocalImportLabel] = useState<string>('')

  const load = useCallback(async () => {
    try {
      const values = await api.sources(query)
      setSources(values)
      // 分组概览由服务端聚合（含「已启用」数）；它只服务于「分组管理」面板，失败不该影响书源列表
      void api.sourceGroups().then(setGroupSummaries).catch(() => undefined)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t('source.cannotLoad', '无法载入书源'))
    }
  }, [query, t])

  const reloadAndNotify = useCallback(() => {
    void load()
    onSourcesChange()
  }, [load, onSourcesChange])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 180)
    return () => window.clearTimeout(timer)
  }, [load])

  const allGroups = useMemo(() => {
    const set = new Set<string>()
    for (const s of sources) {
      if (s.group && s.group.trim()) set.add(s.group.trim())
    }
    return Array.from(set).sort()
  }, [sources])

  const filteredSources = useMemo(() => {
    return sources.filter(source => {
      if (statusFilter === 'enabled' && !source.enabled) return false
      if (statusFilter === 'disabled' && source.enabled) return false
      if (statusFilter === 'login' && !source.hasLogin) return false
      if (groupFilter) {
        if (groupFilter === UNGROUPED_SOURCE_GROUP && source.group) return false
        if (groupFilter !== UNGROUPED_SOURCE_GROUP && (source.group ?? '') !== groupFilter) return false
      }
      if (query) {
        const q = query.toLowerCase()
        return source.name.toLowerCase().includes(q) || source.url.toLowerCase().includes(q) || (source.group ?? '').toLowerCase().includes(q)
      }
      return true
    })
  }, [sources, statusFilter, groupFilter, query])

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectAll = () => {
    setSelectedIds(new Set(filteredSources.map(s => s.id)))
  }

  const handleClearAll = () => {
    setSelectedIds(new Set())
  }

  const handleInvertSelection = () => {
    setSelectedIds(prev => {
      const next = new Set<string>()
      for (const s of filteredSources) {
        if (!prev.has(s.id)) next.add(s.id)
      }
      return next
    })
  }

  const handleBatchEnable = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const resp = await api.batchSources('enable', Array.from(selectedIds))
      toast.success(t('source.batchEnableSuccess', '已批量启用 {{count}} 个书源', { count: resp.affected }))
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.enableFailed', '启用失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchDisable = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const resp = await api.batchSources('disable', Array.from(selectedIds))
      toast.success(t('source.batchDisableSuccess', '已批量停用 {{count}} 个书源', { count: resp.affected }))
      await load()
      onSourcesChange()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.disableFailed', '停用失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return
    const selectedSources = sources.filter(s => selectedIds.has(s.id))
    const namesSummary = selectedSources.slice(0, 3).map(s => s.name).join('、') + (selectedSources.length > 3 ? t('source.etcCount', ' 等共 {{count}} 项', { count: selectedSources.length }) : '')
    const ok = await confirm({
      message: t('source.batchDeleteConfirm', '确定要彻底删除选中的 {{count}} 个书源吗？\n（{{names}}）\n删除后不可恢复！', { count: selectedIds.size, names: namesSummary }),
      tone: 'danger',
    })
    if (!ok) return
    setBusyBatch(true)
    try {
      const resp = await api.batchSources('delete', Array.from(selectedIds))
      toast.success(t('source.batchDeleteSuccess', '已删除 {{count}} 个书源', { count: resp.affected }))
      setSelectedIds(new Set())
      if (selected && selectedIds.has(selected.id)) {
        onSelect(null)
      }
      await load()
      onSourcesChange()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.deleteFailed', '删除失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchExport = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const exportStrings = await api.exportSources(Array.from(selectedIds))
      const parsedList = exportStrings.map(str => {
        try { return JSON.parse(str) } catch { return null }
      }).filter(Boolean)
      const blob = new Blob([JSON.stringify(parsedList, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `legado_sources_export_${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast.success(t('source.exportSuccess', '已成功导出 {{count}} 个书源', { count: parsedList.length }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('source.exportFailed', '导出失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  /**
   * 本地 JSON 导入：**先出预览列表，再由用户挑**（与网络导入同一个弹窗、同一套票据）。
   *
   * 解析与「新增 / 更新 / 不可导入」的判定都交给服务端的**同一个解析器**，
   * 前端只负责把文件原文读出来 —— 这样本地与网络两条路的规则不会漂移。
   */
  const importSources = async (file: File | undefined) => {
    if (!file) return
    setImporting(true)
    try {
      const rawText = await file.text()
      const result = await api.previewLocalSourceJson(rawText, file.name)
      setLocalImportPreview(result)
      setLocalImportLabel(file.name)
      setShowNetworkImport(true)
    } catch (error) {
      const message = error instanceof Error ? error.message : t('source.invalidFormat', '书源格式无效')
      toast.error(message)
      setNotice(t('source.importFailedPrefix', '导入失败：{{reason}}', { reason: message }))
    } finally {
      setImporting(false)
    }
  }

  const remove = async () => {
    if (!selected) return
    const ok = await confirm({
      message: t('source.deleteSingleConfirm', '删除“{{name}}”？', { name: selected.name }),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await api.remove(selected.id)
      onSelect(null)
      await load()
      onSourcesChange()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t('source.deleteFailed', '删除失败'))
    }
  }

  return (
    <main className={`sources-page ${isBatchMode ? 'batch-mode-active' : ''}`}>
      <aside className="source-sidebar">
        <div className="source-sidebar-heading">
          <div className="source-sidebar-title-row">
            <span>{t('header.sources', '书源')}</span>
            <small>{sources.length}</small>
          </div>
          <div className="source-sidebar-top-actions">
            <button
              type="button"
              className="subtle-button icon-button health-probe-btn"
              title={t('source.healthCheck', '书源连通性体检')}
              onClick={() => setShowHealthModal(true)}
            >
              <Icon name="activity" />
              <span>{t('source.healthCheck', '体检')}</span>
            </button>
            <button
              type="button"
              className={`subtle-button batch-mode-btn ${isBatchMode ? 'active-batch-btn' : ''}`}
              title={t('source.batchManageTooltip', '批量启用 / 停用 / 导出 / 删除书源')}
              onClick={() => {
                setIsBatchMode(prev => !prev)
                setSelectedIds(new Set())
              }}
            >
              <Icon name="list" />
              <span>{isBatchMode ? t('source.batchExit', '退出批量') : t('source.batchManage', '批量管理')}</span>
            </button>
            <button
              type="button"
              className="subtle-button group-manager-btn"
              title={t('source.groupManager', '书源分组管理')}
              onClick={() => setShowGroupManager(true)}
            >
              <Icon name="folder" />
              <span>{t('source.groupManager', '分组管理')}</span>
            </button>
          </div>
        </div>

        {allGroups.length > 0 && (
          <div className="source-group-filter-bar">
            <select
              className="source-group-select"
              value={groupFilter}
              onChange={e => setGroupFilter(e.target.value)}
              aria-label={t('source.groupManager', '按分组筛选书源')}
            >
              <option value="">{t('search.scopeAll', '全部分组')} ({sources.length})</option>
              {allGroups.map(g => (
                <option key={g} value={g}>
                  {g} ({sources.filter(s => s.group === g).length})
                </option>
              ))}
              <option value={UNGROUPED_SOURCE_GROUP}>
                {t('search.scopeUngrouped', '未分组')} ({sources.filter(s => !s.group).length})
              </option>
            </select>
          </div>
        )}

        <div className="source-status-pills" role="group" aria-label={t('source.headerTitle', '书源管理')}>
          {([
            { id: 'all' as const, label: t('source.filterAll', '全部') },
            { id: 'enabled' as const, label: t('source.filterEnabled', '已启用') },
            { id: 'disabled' as const, label: t('source.filterDisabled', '已停用') },
            { id: 'login' as const, label: t('source.filterLogin', '需登录') },
          ]).map(item => (
            <button
              key={item.id}
              type="button"
              className={`source-status-pill ${statusFilter === item.id ? 'is-active' : ''}`}
              aria-pressed={statusFilter === item.id}
              onClick={() => setStatusFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="source-filter">
          <Icon name="search" />
          <input placeholder={t('source.filterSourcesPlaceholder', '筛选书源')} value={query} onChange={event => setQuery(event.target.value)} />
        </div>

        <label className={`import-button ${importing ? 'disabled' : ''}`}>
          <Icon name="upload" />
          {importing ? t('common.loading', '导入中...') : t('source.importJson', '导入 JSON')}
          <input
            type="file"
            accept="application/json,.json,text/plain,.txt,*"
            disabled={importing}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void importSources(file)
            }}
          />
        </label>

        {/* 网络导入：从社区书源站/书源的「更新书源」页给的 URL 直接拉取并导入 */}
        <button
          type="button"
          className="import-button import-button-network"
          onClick={() => setShowNetworkImport(true)}
        >
          <Icon name="cloudDownload" />
          {t('source.networkImport', '网络导入')}
        </button>

        {notice && <p className="sidebar-notice">{notice}</p>}

        <nav className="source-list">
          {filteredSources.length === 0 && (
            <EmptyState
              compact
              icon={<Icon name="search" />}
              title={t('source.emptyFilteredSources', '没有符合当前筛选条件的书源')}
            />
          )}
          {filteredSources.map(source => {
            const isChecked = selectedIds.has(source.id)
            const isCurrent = selected?.id === source.id

            if (isBatchMode) {
              return (
                <div
                  key={source.id}
                  className={`source-list-item batch-item ${isChecked ? 'checked' : ''}`}
                  onClick={() => toggleSelect(source.id)}
                >
                  <label className="batch-checkbox-wrap" onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleSelect(source.id)}
                    />
                  </label>
                  <div className="source-list-item-content">
                    <div className="source-list-item-title">
                      <span>{source.name}</span>
                      {!source.enabled && <span className="source-disabled-badge">{t('common.disabled', '已停用')}</span>}
                      {source.hasLogin && <span className="source-login-badge" title={t('source.supportLoginAuth', '支持登录鉴权')}>{t('source.loginBadge', '登录')}</span>}
                    </div>
                    <small>{source.group || (source.isJsSource ? t('source.jsSource', 'JS 书源') : t('source.normalSource', '书源'))}</small>
                  </div>
                </div>
              )
            }

            return (
              <button
                className={isCurrent ? 'selected' : ''}
                key={source.id}
                type="button"
                onClick={() => onSelect(source)}
              >
                <div className="source-list-item-title">
                  <span>{source.name}</span>
                  {!source.enabled && <span className="source-disabled-badge">{t('common.disabled', '已停用')}</span>}
                  {source.hasLogin && <span className="source-login-badge" title={t('source.supportLoginAuth', '支持登录鉴权')}>{t('source.loginBadge', '登录')}</span>}
                </div>
                <small>{source.group || (source.isJsSource ? t('source.jsSource', 'JS 书源') : t('source.normalSource', '书源'))}</small>
              </button>
            )
          })}
        </nav>
      </aside>

      <section className="sources-content">
        <PageHeader
          leading={<span className="section-kicker">{t('login.brand', '阅读服务器')}</span>}
          title={t('source.headerTitle', '书源管理')}
          subtitle={t('source.headerSubtitle', '导入、校验与维护你的阅读来源。')}
          actions={
            selected ? (
              <button type="button" className="danger-button" onClick={() => void remove()}>
                {t('source.deleteSource', '删除书源')}
              </button>
            ) : undefined
          }
        />
        <SourceEditor
          selected={selected}
          onSaved={reloadAndNotify}
          onOpenLogin={source => setLoginModalSource(source)}
        />
      </section>

      {/* Floating Batch Action Bar */}
      {isBatchMode && (
        <aside className="source-batch-bar" aria-label={t('source.batchToolbarAria', '书源批量操作工具栏')}>
          <div className="batch-bar-left">
            <span className="batch-bar-count">
              {t('common.selected', '已选')} <strong>{selectedIds.size}</strong> / {filteredSources.length}
            </span>
            <div className="batch-select-helpers">
              <button type="button" className="subtle-button compact" onClick={handleSelectAll}>
                {t('shelf.selectAll', '全选')}
              </button>
              <button type="button" className="subtle-button compact" onClick={handleClearAll}>
                {t('source.deselectAll', '全不选')}
              </button>
              <button type="button" className="subtle-button compact" onClick={handleInvertSelection}>
                {t('common.invertSelect', '反选')}
              </button>
            </div>
          </div>
          <div className="batch-bar-right">
            <button
              type="button"
              className="subtle-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchEnable()}
            >
              {t('source.batchEnable', '批量启用')}
            </button>
            <button
              type="button"
              className="subtle-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchDisable()}
            >
              {t('source.batchDisable', '批量停用')}
            </button>
            <button
              type="button"
              className="subtle-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchExport()}
            >
              {t('source.batchExport', '导出选中')}
            </button>
            <button
              type="button"
              className="danger-button"
              disabled={selectedIds.size === 0 || busyBatch}
              onClick={() => void handleBatchDelete()}
            >
              {t('source.batchDelete', '批量删除')}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setIsBatchMode(false)
                setSelectedIds(new Set())
              }}
            >
              {t('common.ok', '完成')}
            </button>
          </div>
        </aside>
      )}

      {showHealthModal && (
        <SourceHealthModal
          onClose={() => setShowHealthModal(false)}
          onSourcesChange={reloadAndNotify}
          onToast={(msg, type) => {
            if (type === 'error') toast.error(msg)
            else if (type === 'success') toast.success(msg)
            else toast.info(msg)
          }}
        />
      )}

      {showGroupManager && (
        <SourceGroupManagerModal
          groups={groupSummaries}
          onChanged={reloadAndNotify}
          onClose={() => setShowGroupManager(false)}
        />
      )}

      {loginModalSource && (
        <SourceLoginModal
          sourceId={loginModalSource.id}
          sourceName={loginModalSource.name}
          onClose={() => setLoginModalSource(null)}
          onToast={(msg, type) => {
            if (type === 'error') toast.error(msg)
            else if (type === 'success') toast.success(msg)
            else toast.info(msg)
          }}
        />
      )}

      {/* 导入弹窗：与上面的弹窗**平级**挂载（严禁嵌套 backdrop，见仓库弹窗架构约定）。
          网络导入与本地 JSON 导入共用它 —— 本地模式由 localImportPreview 提供已算好的预览。 */}
      {showNetworkImport && (
        <NetworkImportModal
          groups={allGroups}
          initialPreview={localImportPreview}
          localLabel={localImportLabel}
          onClose={() => { setShowNetworkImport(false); setLocalImportPreview(null); setLocalImportLabel('') }}
          onImported={reloadAndNotify}
          onToast={(msg, type) => {
            if (type === 'error') toast.error(msg)
            else if (type === 'success') toast.success(msg)
            else toast.info(msg)
          }}
        />
      )}
    </main>
  )
}


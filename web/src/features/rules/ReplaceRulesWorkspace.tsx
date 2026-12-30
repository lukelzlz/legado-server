import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type ReplaceRule, type ReplaceRuleGroupSummary, type ReplaceRulePreviewResponse } from '../../api'
import { Icon } from '../../icons'
import { ReplaceRuleBatchMoveModal } from '../../ReplaceRuleBatchMoveModal'
import { ReplaceRuleGroupManagerModal } from '../../ReplaceRuleGroupManagerModal'
import { toast } from '../../Toast'
import { useConfirm } from '../../ui/ConfirmDialog'
import { Dialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui/EmptyState'
import { PageHeader } from '../../ui/PageHeader'

export interface ReplaceRulesWorkspaceProps {
  variant: 'page' | 'sheet'
  isOpen?: boolean
  onClose?: () => void
  currentBookName?: string
  currentSourceUrl?: string
  onRulesChanged?: () => void
}

type RulesSubModal = 'none' | 'edit' | 'import' | 'groups' | 'batchMove'

export function ReplaceRulesWorkspace({
  variant,
  isOpen = true,
  onClose,
  currentBookName,
  currentSourceUrl,
  onRulesChanged,
}: ReplaceRulesWorkspaceProps) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const isSheet = variant === 'sheet'

  const [rules, setRules] = useState<ReplaceRule[]>([])
  const [groupSummaries, setGroupSummaries] = useState<ReplaceRuleGroupSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<string>('all')
  const [scopeFilter, setScopeFilter] = useState<'all' | 'current'>('all')
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  // Batch management state (page variant)
  const [isBatchMode, setIsBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [busyBatch, setBusyBatch] = useState(false)

  // Single-layer mutually exclusive modal state (eliminates nested .modal-backdrop)
  const [activeModal, setActiveModal] = useState<RulesSubModal>('none')
  const [editingRule, setEditingRule] = useState<Partial<ReplaceRule> | null>(null)
  const [importType, setImportType] = useState<'url' | 'text'>('url')
  const [importInput, setImportInput] = useState('')
  const [importing, setImporting] = useState(false)

  // Mobile accordion state (page variant)
  const [expandedMobileRuleId, setExpandedMobileRuleId] = useState<string | null>(null)

  // Live sandbox test state
  const [testText, setTestText] = useState('')
  const [testResult, setTestResult] = useState<ReplaceRulePreviewResponse | null>(null)
  const [testing, setTesting] = useState(false)

  const loadRules = useCallback(async () => {
    setLoading(true)
    try {
      const [data, groupsData] = await Promise.all([
        api.getReplaceRules(),
        isSheet ? Promise.resolve([] as ReplaceRuleGroupSummary[]) : api.replaceRuleGroups(),
      ])
      setRules(data)
      if (!isSheet) {
        setGroupSummaries(groupsData)
        setSelectedRuleId(prev => (prev && data.some(r => r.id === prev) ? prev : (data[0]?.id ?? null)))
      }
      setNotice('')
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : t('rules.loadRulesFailed', '加载替换规则失败')
      toast.error(msg)
      setNotice(t('rules.cannotLoadRules', '无法载入替换规则'))
    } finally {
      setLoading(false)
    }
  }, [isSheet, t])

  useEffect(() => {
    if (isOpen) {
      void loadRules()
    }
  }, [isOpen, loadRules])

  const groups = useMemo(() => {
    const set = new Set<string>()
    rules.forEach(r => {
      if (r.group?.trim()) set.add(r.group.trim())
    })
    return Array.from(set)
  }, [rules])

  const filteredRules = useMemo(() => {
    return rules.filter(rule => {
      if (selectedGroup !== 'all' && (rule.group?.trim() || t('rules.ungrouped', '未分组')) !== selectedGroup) {
        return false
      }
      if (isSheet && scopeFilter === 'current') {
        const matchesCurrent =
          !rule.scope?.trim() ||
          Boolean(currentBookName && rule.scope.includes(currentBookName)) ||
          Boolean(currentSourceUrl && rule.scope.includes(currentSourceUrl))
        if (!matchesCurrent) return false
      }
      if (query.trim()) {
        const q = query.toLowerCase()
        const nameMatch = (rule.name || '').toLowerCase().includes(q)
        const patternMatch = (rule.pattern || '').toLowerCase().includes(q)
        const replacementMatch = (rule.replacement || '').toLowerCase().includes(q)
        const scopeMatch = (rule.scope || '').toLowerCase().includes(q)
        if (!nameMatch && !patternMatch && !replacementMatch && !scopeMatch) return false
      }
      return true
    })
  }, [rules, selectedGroup, isSheet, scopeFilter, currentBookName, currentSourceUrl, query, t])

  const selectedRule = useMemo(
    () => rules.find(r => r.id === selectedRuleId) ?? null,
    [rules, selectedRuleId],
  )

  const handleToggle = async (rule: ReplaceRule) => {
    const newStatus = !(rule.isEnabled ?? true)
    try {
      await api.toggleReplaceRules([rule.id], newStatus)
      setRules(prev => prev.map(r => (r.id === rule.id ? { ...r, isEnabled: newStatus } : r)))
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.toggleStatusFailed', '切换状态失败'))
    }
  }

  const handleDelete = async (rule: ReplaceRule) => {
    const ok = await confirm({
      message: t('rules.deleteRuleConfirm', '确定删除规则「{{name}}」吗？', { name: rule.name || rule.pattern }),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await api.deleteReplaceRule(rule.id)
      toast.success(t('rules.ruleDeleted', '规则已删除'))
      if (selectedRuleId === rule.id) setSelectedRuleId(null)
      if (expandedMobileRuleId === rule.id) setExpandedMobileRuleId(null)
      setRules(prev => prev.filter(r => r.id !== rule.id))
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.deleteRuleFailed', '删除规则失败'))
    }
  }

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectAll = () => setSelectedIds(new Set(filteredRules.map(r => r.id)))
  const handleClearAll = () => setSelectedIds(new Set())
  const handleInvertSelection = () => {
    setSelectedIds(prev => new Set(filteredRules.filter(r => !prev.has(r.id)).map(r => r.id)))
  }

  const handleBatchEnable = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const resp = await api.batchReplaceRules({ action: 'enable', ids: Array.from(selectedIds) })
      toast.success(t('rules.batchEnableSuccess', '已批量启用 {{count}} 条规则', { count: resp.affected }))
      await loadRules()
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.batchOperationFailed', '批量操作失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchDisable = async () => {
    if (selectedIds.size === 0) return
    setBusyBatch(true)
    try {
      const resp = await api.batchReplaceRules({ action: 'disable', ids: Array.from(selectedIds) })
      toast.success(t('rules.batchDisableSuccess', '已批量停用 {{count}} 条规则', { count: resp.affected }))
      await loadRules()
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.batchOperationFailed', '批量操作失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const exportRulesList = (targetRules: ReplaceRule[], fileName: string, message: string) => {
    try {
      const jsonStr = JSON.stringify(targetRules, null, 2)
      const blob = new Blob([jsonStr], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileName
      a.click()
      URL.revokeObjectURL(url)
      toast.success(message)
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.exportFailed', '导出规则失败'))
    }
  }

  const handleBatchExport = () => {
    if (selectedIds.size === 0) return
    const selectedRules = rules.filter(r => selectedIds.has(r.id))
    exportRulesList(
      selectedRules,
      `replace_rules_export_${new Date().toISOString().slice(0, 10)}.json`,
      t('rules.exportSuccess', '已导出选中的 {{count}} 条规则', { count: selectedRules.length }),
    )
  }

  const handleExportAll = () => {
    exportRulesList(
      rules,
      `replace_rules_${new Date().toISOString().slice(0, 10)}.json`,
      t('rules.exportSuccess', '已导出全部替换规则'),
    )
  }

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return
    const selectedRules = rules.filter(r => selectedIds.has(r.id))
    const namesSummary = selectedRules.slice(0, 3).map(r => r.name || r.pattern).join('、')
      + (selectedRules.length > 3 ? ` 等共 ${selectedRules.length} 条` : '')
    const ok = await confirm({
      message: t('rules.batchDeleteConfirm', '确定要彻底删除选中的 {{count}} 条规则吗？\n（{{names}}）\n删除后不可恢复！', { count: selectedIds.size, names: namesSummary }),
      tone: 'danger',
    })
    if (!ok) return
    setBusyBatch(true)
    try {
      const resp = await api.batchReplaceRules({ action: 'delete', ids: Array.from(selectedIds) })
      toast.success(t('rules.batchDeleteSuccess', '已删除 {{count}} 条规则', { count: resp.affected }))
      setSelectedIds(new Set())
      if (selectedRuleId && selectedIds.has(selectedRuleId)) setSelectedRuleId(null)
      await loadRules()
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.batchOperationFailed', '批量操作失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchMoveGroup = async (groupName: string | null) => {
    setBusyBatch(true)
    try {
      const resp = await api.batchReplaceRules({
        action: 'set_group',
        ids: Array.from(selectedIds),
        group: groupName,
      })
      toast.success(
        groupName
          ? t('rules.rulesMovedToGroup', '已将 {{count}} 条规则加入分组「{{group}}」', { count: resp.affected, group: groupName })
          : t('rules.rulesMovedToUngrouped', '已将 {{count}} 条规则移出分组', { count: resp.affected }),
      )
      setSelectedIds(new Set())
      await loadRules()
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.setGroupFailed', '批量设置分组失败'))
    } finally {
      setBusyBatch(false)
    }
  }

  const handleBatchToggle = async (enable: boolean) => {
    const ids = filteredRules.map(r => r.id)
    if (ids.length === 0) return
    try {
      await api.toggleReplaceRules(ids, enable)
      const actionText = enable ? t('rules.actionEnable', '启用') : t('rules.actionDisable', '禁用')
      toast.success(t('rules.batchToggleSuccess', '已{{action}}当前筛选出的 {{count}} 条规则', { action: actionText, count: ids.length }))
      await loadRules()
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.batchOperationFailed', '批量操作失败'))
    }
  }

  const handleSaveRule = async (ruleData: Partial<ReplaceRule>) => {
    if (!ruleData.pattern?.trim()) {
      toast.error(t('rules.patternRequired', '匹配模式不能为空'))
      return
    }
    try {
      if (ruleData.id) {
        const updated = await api.updateReplaceRule(ruleData.id, ruleData)
        setRules(prev => prev.map(r => (r.id === updated.id ? updated : r)))
        toast.success(t('rules.ruleUpdated', '规则已更新'))
      } else {
        const created = await api.createReplaceRule(ruleData)
        setRules(prev => [created, ...prev])
        toast.success(t('rules.ruleCreated', '规则已创建'))
      }
      setActiveModal('none')
      setEditingRule(null)
      onRulesChanged?.()
      if (!isSheet) await loadRules()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.saveRuleFailed', '保存规则失败'))
    }
  }

  const handleImport = async () => {
    if (!importInput.trim()) {
      toast.error(t('rules.inputImportContent', '请输入订阅地址或规则内容'))
      return
    }
    setImporting(true)
    try {
      const res = importType === 'url'
        ? await api.importReplaceRulesUrl(importInput.trim())
        : await api.importReplaceRulesText(importInput.trim())
      toast.success(t('rules.importCompleteSummary', '导入完成：新增 {{imported}} 条，更新 {{updated}} 条，跳过 {{skipped}} 条', {
        imported: res.imported,
        updated: res.updated,
        skipped: res.skipped,
      }))
      setActiveModal('none')
      setImportInput('')
      await loadRules()
      onRulesChanged?.()
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.importFailed', '导入失败，请检查格式或网络连接'))
    } finally {
      setImporting(false)
    }
  }

  const handleRunTest = async (ruleOverride?: Partial<ReplaceRule>) => {
    if (!testText.trim()) {
      toast.error(t('rules.inputTestText', '请输入要测试的文本'))
      return
    }
    setTesting(true)
    try {
      const res = await api.previewReplaceRule({
        text: testText,
        rule: ruleOverride as ReplaceRule | undefined,
        bookName: currentBookName,
        sourceUrl: currentSourceUrl,
      })
      setTestResult(res)
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t('rules.testFailed', '测试失败'))
    } finally {
      setTesting(false)
    }
  }

  const openCreateModal = (forCurrentBook = false) => {
    setEditingRule({
      name: forCurrentBook && currentBookName ? t('rules.currentBookPurifyRule', '{{name}}-净化规则', { name: currentBookName }) : '',
      group: forCurrentBook && currentBookName ? currentBookName : (selectedGroup !== 'all' ? selectedGroup : ''),
      pattern: '',
      replacement: '',
      isRegex: true,
      scope: forCurrentBook && currentBookName ? currentBookName : undefined,
      excludeScope: undefined,
      scopeTitle: false,
      scopeContent: true,
      isEnabled: true,
      order: 0,
      timeoutMillisecond: 3000,
    })
    setTestText('')
    setTestResult(null)
    setActiveModal('edit')
  }

  const openEditModal = (rule: ReplaceRule) => {
    setEditingRule({ ...rule })
    setTestText('')
    setTestResult(null)
    setActiveModal('edit')
  }

  // Single-layer Edit Dialog (rendered as sibling, never nested inside another modal backdrop)
  const editDialog = (
    <Dialog
      open={activeModal === 'edit' && editingRule !== null}
      onClose={() => { setActiveModal('none'); setEditingRule(null) }}
      size="lg"
      title={editingRule?.id ? t('rules.editRule', '编辑替换规则') : t('rules.newRuleModalTitle', '新建替换规则')}
      closeLabel={t('common.close', '关闭')}
      footer={
        <div className="rules-form-footer">
          <button type="button" className="ghost-button" onClick={() => { setActiveModal('none'); setEditingRule(null) }}>
            {t('common.cancel', '取消')}
          </button>
          <button type="button" className="primary-button" onClick={() => editingRule && void handleSaveRule(editingRule)}>
            {t('common.save', '保存规则')}
          </button>
        </div>
      }
    >
      {editingRule && (
        <div className="rules-form-body">
          <div className="rule-form-grid-2">
            <div className="rule-form-group">
              <label>{t('rules.ruleName', '规则名称')}</label>
              <input
                type="text"
                className="rule-form-input"
                placeholder={t('rules.ruleName', '如：反义词错字清洗')}
                value={editingRule.name || ''}
                onChange={e => setEditingRule({ ...editingRule, name: e.target.value })}
              />
            </div>
            <div className="rule-form-group">
              <label>{t('rules.ruleGroup', '分组名称')}</label>
              <input
                type="text"
                className="rule-form-input"
                placeholder={t('rules.ruleGroup', '如：起点反爬')}
                value={editingRule.group || ''}
                onChange={e => setEditingRule({ ...editingRule, group: e.target.value })}
              />
            </div>
          </div>

          <div className="rule-form-group">
            <label>{t('rules.patternLabel', '匹配模式 (Pattern)')}</label>
            <input
              type="text"
              className="rule-form-input code-font"
              placeholder={t('rules.placeholderPattern', '(大丑|魔男|少萝茜|阁上)')}
              value={editingRule.pattern || ''}
              onChange={e => setEditingRule({ ...editingRule, pattern: e.target.value })}
            />
          </div>

          <div className="rule-form-group">
            <label>{t('rules.replacementLabel', '替换内容 (Replacement)')}</label>
            <textarea
              className="rule-form-textarea code-font"
              rows={4}
              placeholder={t('rules.placeholderReplacement', "@js:const map={'大丑':'小丑'}; return map[result] || result;")}
              value={editingRule.replacement || ''}
              onChange={e => setEditingRule({ ...editingRule, replacement: e.target.value })}
            />
          </div>

          <div className="rule-form-grid-2">
            <div className="rule-form-group">
              <label>{t('rules.scopeHint', '生效书名 / 作用域 (留空则全局生效)')}</label>
              <input
                type="text"
                className="rule-form-input"
                placeholder={t('rules.placeholderScope', '宅魔女,诡秘之主')}
                value={editingRule.scope || ''}
                onChange={e => setEditingRule({ ...editingRule, scope: e.target.value || undefined })}
              />
            </div>
            <div className="rule-form-group">
              <label>{t('rules.excludeScopeHint', '排除范围 (Exclude Scope)')}</label>
              <input
                type="text"
                className="rule-form-input"
                placeholder={t('rules.placeholderExclude', '凡人修仙传')}
                value={editingRule.excludeScope || ''}
                onChange={e => setEditingRule({ ...editingRule, excludeScope: e.target.value || undefined })}
              />
            </div>
          </div>

          <div className="rule-form-checkboxes">
            <label className="rule-checkbox-label">
              <input
                type="checkbox"
                checked={editingRule.isRegex ?? true}
                onChange={e => setEditingRule({ ...editingRule, isRegex: e.target.checked })}
              />
              <span>{t('rules.regex', '正则表达式')}</span>
            </label>
            <label className="rule-checkbox-label">
              <input
                type="checkbox"
                checked={editingRule.scopeContent ?? true}
                onChange={e => setEditingRule({ ...editingRule, scopeContent: e.target.checked })}
              />
              <span>{t('rules.applyToContent', '作用于正文')}</span>
            </label>
            <label className="rule-checkbox-label">
              <input
                type="checkbox"
                checked={editingRule.scopeTitle ?? false}
                onChange={e => setEditingRule({ ...editingRule, scopeTitle: e.target.checked })}
              />
              <span>{t('rules.applyToTitle', '作用于章节标题')}</span>
            </label>
            <label className="rule-checkbox-label">
              <input
                type="checkbox"
                checked={editingRule.isEnabled ?? true}
                onChange={e => setEditingRule({ ...editingRule, isEnabled: e.target.checked })}
              />
              <span>{t('rules.enableNow', '立即启用')}</span>
            </label>
          </div>

          <div className="rules-sandbox-inline">
            <div className="rules-sandbox-inline__head">
              <span className="rules-code-label">{t('rules.sandboxTitle', '实时效果调试')}</span>
              <button
                type="button"
                className="subtle-button"
                disabled={testing}
                onClick={() => void handleRunTest(editingRule)}
              >
                {testing ? t('rules.sandboxRunning', '测试中...') : t('rules.runSandboxTest', '运行沙箱测试')}
              </button>
            </div>
            <textarea
              rows={2}
              className="rule-form-textarea code-font"
              placeholder={t('rules.sandboxInputPlaceholder', '输入测试小说混淆文本...')}
              value={testText}
              onChange={e => setTestText(e.target.value)}
            />
            {testResult && (
              <div className={`rules-sandbox-inline__result ${testResult.changed ? 'is-changed' : 'is-unchanged'}`}>
                <div>{t('rules.sandboxResultLabel', '清洗求值结果：')}{testResult.cleanedText}</div>
                <small>{testResult.changed ? t('rules.sandboxHit', '已命中并发生替换') : t('rules.sandboxNoChange', '未产生改动')}</small>
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
  )

  // Single-layer Import Dialog
  const importDialog = (
    <Dialog
      open={activeModal === 'import'}
      onClose={() => setActiveModal('none')}
      size="md"
      title={t('rules.importRules', '导入替换规则')}
      closeLabel={t('common.close', '关闭')}
      footer={
        <div className="rules-form-footer">
          <button type="button" className="ghost-button" onClick={() => setActiveModal('none')}>
            {t('common.cancel', '取消')}
          </button>
          <button type="button" className="primary-button" disabled={importing} onClick={() => void handleImport()}>
            {importing ? t('rules.importing', '导入中...') : t('rules.startImport', '开始导入')}
          </button>
        </div>
      }
    >
      <div className="rules-form-body">
        <div className="rules-form-tabs">
          <label className="rule-checkbox-label">
            <input
              type="radio"
              name={`importType-${variant}`}
              checked={importType === 'url'}
              onChange={() => setImportType('url')}
            />
            <span>{t('rules.importUrlTab', '网络订阅 URL 导入')}</span>
          </label>
          <label className="rule-checkbox-label">
            <input
              type="radio"
              name={`importType-${variant}`}
              checked={importType === 'text'}
              onChange={() => setImportType('text')}
            />
            <span>{t('rules.importJsonTab', '直接粘贴 JSON 文本')}</span>
          </label>
        </div>
        {importType === 'url' ? (
          <div className="rule-form-group">
            <input
              type="url"
              className="rule-form-input"
              placeholder="https://example.com/replace_rules.json"
              value={importInput}
              onChange={e => setImportInput(e.target.value)}
            />
          </div>
        ) : (
          <div className="rule-form-group">
            <textarea
              className="rule-form-textarea code-font"
              rows={6}
              placeholder="[ ... ]"
              value={importInput}
              onChange={e => setImportInput(e.target.value)}
            />
          </div>
        )}
      </div>
    </Dialog>
  )

  if (isSheet) {
    if (!isOpen) return null
    const handleSheetClose = () => {
      setActiveModal('none')
      onClose?.()
    }
    return (
      <>
        <Dialog
          open={activeModal === 'none'}
          onClose={handleSheetClose}
          size="xl"
          title={
            <span className="rules-sidebar-title">
              <Icon name="sliders" />
              <span>{t('rules.mainTitle', '替换净化规则')}</span>
              <span className="rules-count-badge">{rules.length}</span>
            </span>
          }
          headerActions={
            <div className="rules-sheet-header-actions">
              <button type="button" className="primary-button" onClick={() => openCreateModal(false)}>
                <Icon name="plus" />
                <span>{t('rules.newRule', '新建规则')}</span>
              </button>
              {currentBookName && (
                <button type="button" className="subtle-button" onClick={() => openCreateModal(true)}>
                  <span>{t('rules.ruleForCurrentBook', '当前书专用')}</span>
                </button>
              )}
              <button type="button" className="subtle-button" onClick={() => setActiveModal('import')}>
                <Icon name="upload" />
                <span>{t('common.import', '导入')}</span>
              </button>
              <button
                type="button"
                className="ghost-button"
                onClick={handleExportAll}
                title={t('rules.exportAll', '导出全部')}
                aria-label={t('rules.exportAll', '导出全部')}
              >
                <Icon name="download" />
              </button>
            </div>
          }
          closeLabel={t('common.close', '关闭')}
          footer={
            <div className="rules-form-footer">
              <p className="rules-sheet-footer-note">
                {t('rules.ruleNoticeHint', '规则在抓取、离线下载与 TTS 朗读时自动生效')}
              </p>
              <button type="button" className="primary-button" onClick={handleSheetClose}>
                {t('common.ok', '完成')}
              </button>
            </div>
          }
        >
          <div className="rules-workspace-sheet">
            <div className="rules-sheet-toolbar">
              <div className="rules-search-wrap">
                <Icon name="search" />
                <input
                  type="text"
                  className="rules-search-input"
                  placeholder={t('rules.searchPlaceholder', '搜索规则名 / 正则 / 替换词')}
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
              </div>
              <div className="rules-sheet-filters">
                {currentBookName && (
                  <div className="rules-sheet-scope-pills">
                    <button
                      type="button"
                      className={`rules-group-pill ${scopeFilter === 'all' ? 'active' : ''}`}
                      onClick={() => setScopeFilter('all')}
                    >
                      {t('common.all', '全部')}
                    </button>
                    <button
                      type="button"
                      className={`rules-group-pill ${scopeFilter === 'current' ? 'active' : ''}`}
                      onClick={() => setScopeFilter('current')}
                    >
                      {t('rules.forCurrentBookName', { name: currentBookName, defaultValue: `本书专用 (${currentBookName})` })}
                    </button>
                  </div>
                )}
                {groups.length > 0 && (
                  <select
                    className="rule-form-input rules-sheet-group-select"
                    value={selectedGroup}
                    onChange={e => setSelectedGroup(e.target.value)}
                    aria-label={t('rules.ruleGroup', '分组名称')}
                  >
                    <option value="all">{t('rules.allGroups', { count: rules.length, defaultValue: `全部 (${rules.length})` })}</option>
                    {groups.map(g => (
                      <option key={g} value={g}>
                        {g} ({rules.filter(r => r.group?.trim() === g).length})
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            <div className="rules-sheet-list">
              {loading ? (
                <div className="rules-empty-box">{t('rules.loadingRules', '正在加载替换规则...')}</div>
              ) : filteredRules.length === 0 ? (
                <EmptyState
                  compact
                  icon={<Icon name="sliders" />}
                  title={t('rules.emptyRules', '暂无匹配的替换规则')}
                  description={t('rules.emptyRulesHint', '点击上方「新建规则」或「导入」导入规则库')}
                />
              ) : (
                filteredRules.map(rule => (
                  <div
                    key={rule.id}
                    className={`rules-sheet-item ${(rule.isEnabled ?? true) ? '' : 'is-disabled'}`}
                  >
                    <div className="rule-card-header">
                      <div className="rules-sheet-item__main">
                        <span className="rule-name-text">
                          {rule.name || rule.pattern || t('rules.unnamedRule', '未命名规则')}
                        </span>
                        <div className="rule-meta-tags">
                          {rule.group && <span className="rule-tag">{rule.group}</span>}
                          {(rule.isRegex ?? true) && <span className="rule-tag tag-regex">Regex</span>}
                          {(rule.replacement ?? '').startsWith('@js:') && <span className="rule-tag tag-js">JS</span>}
                          {rule.scope && <span className="rule-tag tag-scope">{rule.scope}</span>}
                        </div>
                      </div>
                      <div className="rules-sheet-item__actions">
                        <button
                          type="button"
                          className={`rule-status-badge ${(rule.isEnabled ?? true) ? 'enabled' : 'disabled'}`}
                          onClick={() => void handleToggle(rule)}
                        >
                          {(rule.isEnabled ?? true) ? t('rules.ruleEnabled', '已启用') : t('rules.ruleDisabled', '已停用')}
                        </button>
                        <button
                          type="button"
                          className="subtle-button icon-only"
                          onClick={() => openEditModal(rule)}
                          title={t('common.edit', '编辑')}
                          aria-label={t('common.edit', '编辑')}
                        >
                          <Icon name="edit" />
                        </button>
                        <button
                          type="button"
                          className="danger-button icon-only"
                          onClick={() => void handleDelete(rule)}
                          title={t('common.delete', '删除')}
                          aria-label={t('common.delete', '删除')}
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    </div>
                    <div className="rules-sheet-code-grid">
                      <div className="rules-sheet-code-box">
                        <span className="rules-code-label">{t('rules.patternLabel', '匹配模式 (Pattern)')}</span>
                        <span className="rules-sheet-code-val pattern-val">{rule.pattern}</span>
                      </div>
                      <div className="rules-sheet-code-box">
                        <span className="rules-code-label">{t('rules.replacementLabel', '替换内容 (Replacement)')}</span>
                        <span className="rules-sheet-code-val replacement-val">
                          {rule.replacement || t('rules.replacementEmpty', '(空 / 剔除)')}
                        </span>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </Dialog>
        {editDialog}
        {importDialog}
      </>
    )
  }

  return (
    <main className={`rules-page-container ${isBatchMode ? 'batch-mode-active' : ''}`}>
      <aside className="rules-sidebar">
        <div className="source-sidebar-heading">
          <div className="source-sidebar-title-row">
            <span>{t('rules.mainTitle', { defaultValue: '替换净化规则' })}</span>
            <small>{rules.length}</small>
          </div>
          <div className="source-sidebar-top-actions">
            <button
              type="button"
              className="subtle-button"
              title={t('rules.newRule', { defaultValue: '新建规则' })}
              onClick={() => openCreateModal(false)}
            >
              <Icon name="plus" />
              <span>{t('rules.newRule', { defaultValue: '新建规则' })}</span>
            </button>
            <button
              type="button"
              className={`subtle-button batch-mode-btn ${isBatchMode ? 'active-batch-btn' : ''}`}
              title={t('rules.batchToolbarAria', { defaultValue: '批量启用 / 停用 / 导出 / 删除规则' })}
              onClick={() => {
                setIsBatchMode(prev => !prev)
                setSelectedIds(new Set())
              }}
            >
              <Icon name="list" />
              <span>{isBatchMode ? t('source.batchExit', '退出批量') : t('rules.batchManage', '批量管理')}</span>
            </button>
            <button
              type="button"
              className="subtle-button group-manager-btn"
              title={t('rules.groupManager', { defaultValue: '替换规则分组管理' })}
              onClick={() => setActiveModal('groups')}
            >
              <Icon name="folder" />
              <span>{t('rules.groupManager', '分组管理')}</span>
            </button>
          </div>
        </div>

        <div className="rules-toolbar">
          <div className="rules-search-wrap">
            <Icon name="search" />
            <input
              type="text"
              className="rules-search-input"
              placeholder={t('rules.searchPlaceholder', { defaultValue: '搜索规则名 / 正则 / 替换词' })}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
          <div className="rules-action-row">
            <button
              type="button"
              className="subtle-button"
              onClick={() => setActiveModal('import')}
            >
              <Icon name="upload" />
              <span>{t('rules.importSubscription', { defaultValue: '导入订阅' })}</span>
            </button>
            <button
              type="button"
              className="ghost-button"
              onClick={() => void handleBatchToggle(true)}
            >
              {t('rules.enableAll', { defaultValue: '全部启用' })}
            </button>
            <button
              type="button"
              className="ghost-button"
              onClick={() => void handleBatchToggle(false)}
            >
              {t('rules.disableAll', { defaultValue: '全部禁用' })}
            </button>
            <button
              type="button"
              className="ghost-button"
              onClick={handleExportAll}
              title={t('rules.exportAll', { defaultValue: '导出全部' })}
              aria-label={t('rules.exportAll', { defaultValue: '导出全部' })}
            >
              <Icon name="download" />
            </button>
          </div>
        </div>

        <div className="rules-group-bar">
          <button
            type="button"
            className={`rules-group-pill ${selectedGroup === 'all' ? 'active' : ''}`}
            onClick={() => setSelectedGroup('all')}
          >
            {t('rules.allGroups', { count: rules.length, defaultValue: `全部 (${rules.length})` })}
          </button>
          {groups.map(g => (
            <button
              key={g}
              type="button"
              className={`rules-group-pill ${selectedGroup === g ? 'active' : ''}`}
              onClick={() => setSelectedGroup(g)}
            >
              {g} ({rules.filter(r => (r.group?.trim() || t('rules.ungrouped', { defaultValue: '未分组' })) === g).length})
            </button>
          ))}
        </div>

        {notice && <p className="sidebar-notice rules-sidebar-notice">{notice}</p>}

        <nav className="rules-list">
          {loading && <div className="rules-empty-box">{t('common.loading', { defaultValue: '载入中...' })}</div>}
          {!loading && filteredRules.length === 0 && (
            <div className="rules-empty-box">{t('rules.emptyRules', { defaultValue: '暂无匹配的替换规则' })}</div>
          )}

          {filteredRules.map(rule => {
            const isSelected = selectedRuleId === rule.id
            const isMobileOpen = expandedMobileRuleId === rule.id
            const isChecked = selectedIds.has(rule.id)

            return (
              <React.Fragment key={rule.id}>
                <div
                  className={`rule-list-card ${isBatchMode ? 'batch-item' : ''} ${isSelected ? 'selected' : ''} ${isChecked ? 'checked' : ''}`}
                  onClick={() => {
                    if (isBatchMode) {
                      toggleSelect(rule.id)
                    } else {
                      setSelectedRuleId(rule.id)
                      setExpandedMobileRuleId(isMobileOpen ? null : rule.id)
                    }
                  }}
                >
                  <div className="rule-card-header">
                    {isBatchMode && (
                      <label className="batch-checkbox-wrap" onClick={e => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelect(rule.id)}
                        />
                      </label>
                    )}
                    <span className={`rule-name-text ${(rule.isEnabled ?? true) ? '' : 'rules-rule-name-dim'}`}>
                      {rule.name || rule.pattern || t('rules.unnamedRule', { defaultValue: '未命名规则' })}
                    </span>
                    <button
                      type="button"
                      className={`rule-status-badge ${(rule.isEnabled ?? true) ? 'enabled' : 'disabled'}`}
                      onClick={e => {
                        e.stopPropagation()
                        void handleToggle(rule)
                      }}
                      title={t('rules.ruleEnabled', { defaultValue: '点击切换启用状态' })}
                    >
                      {(rule.isEnabled ?? true) ? t('rules.ruleEnabled', { defaultValue: '已启用' }) : t('rules.ruleDisabled', { defaultValue: '已停用' })}
                    </button>
                  </div>
                  <div className="rule-meta-tags">
                    <span className="rule-tag">{rule.group || t('rules.ungrouped', { defaultValue: '未分组' })}</span>
                    {(rule.isRegex ?? true) && <span className="rule-tag tag-regex">Regex</span>}
                    {(rule.replacement ?? '').startsWith('@js:') && <span className="rule-tag tag-js">JS</span>}
                    {rule.scope && (
                      <span className="rule-tag tag-scope" title={`${t('rules.scopeLabel', { defaultValue: '生效范围:' })} ${rule.scope}`}>
                        {rule.scope}
                      </span>
                    )}
                  </div>
                </div>

                {isMobileOpen && (
                  <div className="rule-accordion-item open">
                    <div className="rule-accordion-content">
                      <div className="rules-code-grid rules-code-grid-single">
                        <div className="rules-code-box">
                          <span className="rules-code-label">{t('rules.patternLabel', { defaultValue: '匹配模式 (Pattern)' })}</span>
                          <span className="rules-code-val pattern-val">{rule.pattern}</span>
                        </div>
                        <div className="rules-code-box">
                          <span className="rules-code-label">{t('rules.replacementLabel', { defaultValue: '替换内容 (Replacement)' })}</span>
                          <span className="rules-code-val replacement-val">
                            {rule.replacement || t('rules.replacementEmpty', { defaultValue: '(空 / 剔除)' })}
                          </span>
                        </div>
                      </div>
                      {rule.scope && (
                        <div className="rules-scope-info">
                          <span>{t('rules.scopeLabel', { defaultValue: '生效范围:' })}</span>
                          <span className="rules-scope-val">{rule.scope}</span>
                        </div>
                      )}
                      <div className="rule-accordion-actions">
                        <button type="button" className="ghost-button" onClick={() => void handleToggle(rule)}>
                          {(rule.isEnabled ?? true) ? t('common.disable', '停用') : t('common.enable', '启用')}
                        </button>
                        <button type="button" className="subtle-button" onClick={() => openEditModal(rule)}>
                          <Icon name="edit" />
                          <span>{t('common.edit', '编辑')}</span>
                        </button>
                        <button type="button" className="danger-button" onClick={() => void handleDelete(rule)}>
                          <Icon name="close" />
                          <span>{t('common.delete', '删除')}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </React.Fragment>
            )
          })}
        </nav>

        <div className="mobile-sandbox-section">
          <div className="rules-sandbox-header">
            <Icon name="sliders" />
            <span>{t('rules.sandboxTitle', { defaultValue: '沙箱清洗测试' })}</span>
          </div>
          <div className="rules-mobile-sandbox-inner">
            <textarea
              className="rules-sandbox-textarea"
              rows={3}
              placeholder={t('rules.sandboxInputPlaceholder', { defaultValue: '输入测试小说混淆文本...' })}
              value={testText}
              onChange={e => setTestText(e.target.value)}
            />
            <button
              type="button"
              className="primary-button"
              disabled={testing}
              onClick={() => void handleRunTest(selectedRule || undefined)}
            >
              {testing ? t('rules.sandboxRunning', '测试中...') : t('rules.runSandboxTest', '运行沙箱测试')}
            </button>
            {testResult && (
              <div className={`rules-sandbox-result ${testResult.changed ? 'changed' : 'unchanged'}`}>
                <div className="rules-sandbox-text">{testResult.cleanedText}</div>
                <div className="rules-result-status">
                  {testResult.changed ? t('rules.sandboxHit', '规则已命中替换') : t('rules.sandboxNoChange', '未产生改动')}
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>

      <section className="rules-content-area">
        <PageHeader
          leading={<span className="section-kicker">{t('rules.sectionKicker', { defaultValue: '阅读服务器' })}</span>}
          title={t('rules.mainTitle', { defaultValue: '替换净化规则' })}
          subtitle={t('rules.pageDesc', { defaultValue: '净化网页抓取正文中的反爬文字对调、乱码错别字、引流广告与多余排版。' })}
          actions={
            <button type="button" className="primary-button" onClick={() => openCreateModal(false)}>
              <Icon name="plus" />
              <span>{t('rules.newRule', { defaultValue: '新建规则' })}</span>
            </button>
          }
        />

        {selectedRule ? (
          <div className="rules-detail-card">
            <div className="rules-detail-header">
              <div className="rules-detail-title-group">
                <h2>{selectedRule.name || selectedRule.pattern || t('rules.unnamedRule', '未命名规则')}</h2>
                <div className="rule-meta-tags">
                  <span className="rule-tag">{t('rules.ruleGroup', '分组')}: {selectedRule.group || t('rules.ungrouped', '未分组')}</span>
                  <span className={`rule-status-badge ${(selectedRule.isEnabled ?? true) ? 'enabled' : 'disabled'}`}>
                    {(selectedRule.isEnabled ?? true) ? t('rules.ruleEnabledBadge', '规则已启用') : t('rules.ruleDisabledBadge', '规则已禁用')}
                  </span>
                  {(selectedRule.isRegex ?? true) && <span className="rule-tag tag-regex">{t('rules.regex', '正则表达式')}</span>}
                  {(selectedRule.replacement ?? '').startsWith('@js:') && <span className="rule-tag tag-js">{t('rules.jsSandbox', 'JS 沙箱')}</span>}
                </div>
              </div>
              <div className="rules-detail-actions">
                <button
                  type="button"
                  className={`secondary-button rule-toggle-btn ${(selectedRule.isEnabled ?? true) ? 'is-enabled' : 'is-disabled'}`}
                  onClick={() => void handleToggle(selectedRule)}
                >
                  {(selectedRule.isEnabled ?? true) ? t('common.disable', '停用') : t('common.enable', '启用')}
                </button>
                <button type="button" className="subtle-button" onClick={() => openEditModal(selectedRule)}>
                  <Icon name="edit" />
                  <span>{t('common.edit', '编辑')}</span>
                </button>
                <button type="button" className="danger-button" onClick={() => void handleDelete(selectedRule)}>
                  <Icon name="close" />
                  <span>{t('common.delete', '删除')}</span>
                </button>
              </div>
            </div>

            <div className="rules-code-grid">
              <div className="rules-code-box">
                <span className="rules-code-label">{t('rules.patternLabel', '匹配模式 (Pattern)')}</span>
                <span className="rules-code-val pattern-val">{selectedRule.pattern}</span>
              </div>
              <div className="rules-code-box">
                <span className="rules-code-label">{t('rules.replacementLabel', '替换内容 (Replacement)')}</span>
                <span className="rules-code-val replacement-val">
                  {selectedRule.replacement || t('rules.replacementEmpty', '(空 / 剔除)')}
                </span>
              </div>
            </div>

            {selectedRule.scope && (
              <div className="rules-scope-info">
                <span>{t('rules.scopeLabel', '生效范围:')}</span>
                <span className="rules-scope-val">{selectedRule.scope}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="source-detail-card rules-detail-empty">
            <EmptyState
              compact
              icon={<Icon name="sliders" />}
              title={t('rules.selectRuleHint', '在左侧选择一条规则查看详情，或点击「新建规则」配置错字反爬清洗')}
            />
          </div>
        )}

        <div className="rules-sandbox-card">
          <div className="rules-sandbox-header">
            <Icon name="sliders" />
            <span>{t('rules.sandboxPreviewTitle', '规则沙箱测试与实时效果预览')}</span>
          </div>
          <div className="rules-sandbox-grid">
            <div className="rules-sandbox-col">
              <span className="rules-sandbox-label">{t('rules.sandboxInputLabel', '输入测试原文本（可粘贴小说混淆段落）：')}</span>
              <textarea
                className="rules-sandbox-textarea"
                rows={4}
                placeholder={t('rules.placeholderSample', '例如：大丑阁上，少萝茜心外无点刺痛...')}
                value={testText}
                onChange={e => setTestText(e.target.value)}
              />
              <div className="rules-sandbox-run-row">
                <button
                  type="button"
                  className="subtle-button"
                  disabled={testing}
                  onClick={() => void handleRunTest(selectedRule || undefined)}
                >
                  {testing ? t('rules.sandboxRunning', '测试中...') : t('rules.runSandboxTest', '运行沙箱测试')}
                </button>
              </div>
            </div>

            <div className="rules-sandbox-col">
              <span className="rules-sandbox-label">{t('rules.sandboxResultLabel', '清洗求值结果：')}</span>
              <div className={`rules-sandbox-result ${testResult?.changed ? 'changed' : 'unchanged'}`}>
                {testResult ? (
                  <>
                    <div className="rules-sandbox-text">{testResult.cleanedText}</div>
                    <div className="rules-result-status">
                      {testResult.changed ? t('rules.sandboxHit', '已命中并发生替换') : t('rules.sandboxNoChange', '未产生改动')}
                    </div>
                  </>
                ) : (
                  <span className="rules-sandbox-placeholder">
                    {t('rules.sandboxHint', '点击「运行沙箱测试」即可预览清洗效果')}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {isBatchMode && (
        <aside className="source-batch-bar rules-batch-bar" aria-label={t('rules.batchToolbarAria', '替换规则批量操作工具栏')}>
          <div className="batch-bar-left">
            <span className="batch-bar-count">
              {t('common.selected', '已选')} <strong>{selectedIds.size}</strong> / {filteredRules.length}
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
            <button type="button" className="subtle-button" disabled={selectedIds.size === 0 || busyBatch} onClick={() => setActiveModal('batchMove')}>
              {t('rules.batchMoveGroup', '移动分组')}
            </button>
            <button type="button" className="subtle-button" disabled={selectedIds.size === 0 || busyBatch} onClick={() => void handleBatchEnable()}>
              {t('rules.batchEnable', '批量启用')}
            </button>
            <button type="button" className="subtle-button" disabled={selectedIds.size === 0 || busyBatch} onClick={() => void handleBatchDisable()}>
              {t('rules.batchDisable', '批量停用')}
            </button>
            <button type="button" className="subtle-button" disabled={selectedIds.size === 0 || busyBatch} onClick={handleBatchExport}>
              {t('rules.batchExport', '导出选中')}
            </button>
            <button type="button" className="danger-button" disabled={selectedIds.size === 0 || busyBatch} onClick={() => void handleBatchDelete()}>
              {t('rules.batchDelete', '批量删除')}
            </button>
            <button type="button" className="secondary-button" onClick={() => { setIsBatchMode(false); setSelectedIds(new Set()) }}>
              {t('common.ok', '完成')}
            </button>
            <button type="button" className="secondary-button" onClick={() => { setIsBatchMode(false); setSelectedIds(new Set()) }}>
              {t('common.cancel', '取消')}
            </button>
          </div>
        </aside>
      )}

      {editDialog}
      {importDialog}

      {activeModal === 'groups' && (
        <ReplaceRuleGroupManagerModal
          groups={groupSummaries}
          onChanged={() => void loadRules()}
          onClose={() => setActiveModal('none')}
        />
      )}

      {activeModal === 'batchMove' && (
        <ReplaceRuleBatchMoveModal
          groups={groupSummaries}
          selectedCount={selectedIds.size}
          onClose={() => setActiveModal('none')}
          onSelectGroup={async groupName => {
            await handleBatchMoveGroup(groupName)
            setActiveModal('none')
          }}
        />
      )}
    </main>
  )
}

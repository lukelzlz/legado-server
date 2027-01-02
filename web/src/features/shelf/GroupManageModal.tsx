import React, { FormEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type BookGroup } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { Icon } from '../../icons'
import { toast } from '../../Toast'
import { useBackdropWheelForward } from '../../useBackdropWheel'
import { useConfirm } from '../../ui/ConfirmDialog'
import { useEscapeKey } from '../../ui/useEscapeKey'

export function GroupManageModal({
  groups,
  theme,
  groupOrder,
  onReorderAllGroups,
  hideAllGroupTab,
  onToggleHideAllGroupTab,
  hideUngroupedTab,
  onToggleHideUngroupedTab,
  onClose,
  onGroupsChanged,
}: {
  groups: BookGroup[]
  theme?: ReaderTheme
  groupOrder?: string[]
  onReorderAllGroups?: (nextOrder: string[]) => Promise<void> | void
  hideAllGroupTab?: boolean
  onToggleHideAllGroupTab?: (next: boolean) => void
  hideUngroupedTab?: boolean
  onToggleHideUngroupedTab?: (next: boolean) => void
  onClose: () => void
  onGroupsChanged: () => Promise<void>
}) {
  const confirm = useConfirm()
  useEscapeKey(true, onClose)
  // 遮罩上的滚轮转发给分组列表（弹窗固定高度、内容多时靠内部滚动）
  const groupBackdropRef = useRef<HTMLDivElement>(null)
  const groupScrollRef = useRef<HTMLDivElement>(null)
  useBackdropWheelForward(groupBackdropRef, groupScrollRef)
  const [newGroupName, setNewGroupName] = useState('')
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editingName, setEditingName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const handleAddGroup = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = newGroupName.trim()
    if (!trimmed) return
    setAdding(true)
    setError('')
    try {
      await api.createBookGroup(trimmed)
      setNewGroupName('')
      await onGroupsChanged()
      toast.success(`分组「${trimmed}」创建成功`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建分组失败')
    } finally {
      setAdding(false)
    }
  }

  const handleRename = async (group: BookGroup) => {
    const trimmed = editingName.trim()
    if (!trimmed || trimmed === group.name) {
      setEditingId(null)
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.renameBookGroup(group.name, trimmed)
      setEditingId(null)
      await onGroupsChanged()
      toast.success(`分组已重命名为「${trimmed}」`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名失败')
    } finally {
      setBusy(false)
    }
  }

  const handleTogglePrivacy = async (group: BookGroup) => {
    setBusy(true)
    setError('')
    try {
      const next = !group.isPrivate
      await api.updateBookGroupPrivacy(group.name, next)
      await onGroupsChanged()
      toast.success(next
        ? `已隐藏分组入口「${group.name}」（书籍仍保留在书架）`
        : `已恢复显示分组入口「${group.name}」`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新分组隐藏状态失败')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (group: BookGroup) => {
    const confirmMsg = group.bookCount > 0
      ? `确定删除分组「${group.name}」吗？组内 ${group.bookCount} 本书籍将自动归入“未分组”，书籍不会被删除。`
      : `确定删除分组「${group.name}」吗？`
    const ok = await confirm({ message: confirmMsg, tone: 'danger' })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      await api.deleteBookGroup(group.name)
      await onGroupsChanged()
      toast.info(`已删除分组「${group.name}」`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  const handleMove = async (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= groups.length) return
    const reordered = [...groups]
    const temp = reordered[index]
    reordered[index] = reordered[targetIndex]
    reordered[targetIndex] = temp
    setBusy(true)
    try {
      await api.reorderBookGroups(reordered.map(g => g.name))
      await onGroupsChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '调整排序失败')
    } finally {
      setBusy(false)
    }
  }

  const orderedEntries = (() => {
    const byName = new Map(groups.map(g => [g.name, g]))
    const keys: string[] = []
    const seen = new Set<string>()
    const addKey = (k: string) => {
      if (seen.has(k)) return
      if (k === 'all' && !onToggleHideAllGroupTab) return
      if (k === '__ungrouped__' && !onToggleHideUngroupedTab) return
      if (k !== 'all' && k !== '__ungrouped__' && !byName.has(k)) return
      seen.add(k)
      keys.push(k)
    }
    if (groupOrder && groupOrder.length > 0) {
      for (const k of groupOrder) addKey(k)
    }
    addKey('all')
    addKey('__ungrouped__')
    for (const g of groups) addKey(g.name)
    return keys.map(key => ({ key, group: key !== 'all' && key !== '__ungrouped__' ? byName.get(key) : undefined }))
  })()

  const handleMoveUnified = async (index: number, direction: 'up' | 'down') => {
    if (!onReorderAllGroups) {
      const entry = orderedEntries[index]
      if (!entry?.group) return
      const customIdx = groups.findIndex(g => g.id === entry.group!.id)
      if (customIdx >= 0) await handleMove(customIdx, direction)
      return
    }
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= orderedEntries.length) return
    const nextKeys = orderedEntries.map(e => e.key)
    const tmp = nextKeys[index]
    nextKeys[index] = nextKeys[targetIndex]
    nextKeys[targetIndex] = tmp
    setBusy(true)
    try {
      await onReorderAllGroups(nextKeys)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '调整排序失败')
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <div ref={groupBackdropRef} className={`modal-backdrop top-layer-modal-backdrop${theme ? ` theme-${theme}` : ''}`} onClick={onClose}>
      <div className="group-manage-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="分组管理">
        <header className="group-manage-header">
          <div>
            <span className="section-kicker">书架分类</span>
            <h2>书架分组管理</h2>
          </div>
          <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label="关闭"><Icon name="close" /></button>
        </header>

        <div className="group-manage-body" ref={groupScrollRef}>
          <form className="group-add-form" onSubmit={handleAddGroup}>
            <input
              type="text"
              value={newGroupName}
              onChange={e => setNewGroupName(e.target.value)}
              placeholder="输入新分组名称..."
              maxLength={20}
              disabled={adding || busy}
            />
            <button type="submit" className="primary-button" disabled={!newGroupName.trim() || adding || busy}>
              {adding ? '创建中...' : '新建分组'}
            </button>
          </form>

          {error && <p className="form-error">{error}</p>}

          <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--muted)' }}>
            隐藏分组仅隐藏书架顶部的分组入口，不会隐藏书籍本身；如需隐藏书籍，请使用「隐私空间」。
          </p>

          <div className="group-list">
            {orderedEntries.map((entry, idx) => {
              if (entry.key === 'all' || entry.key === '__ungrouped__') {
                const isAll = entry.key === 'all'
                const hidden = isAll ? hideAllGroupTab : hideUngroupedTab
                const onToggle = isAll ? onToggleHideAllGroupTab : onToggleHideUngroupedTab
                return (
                  <div key={`builtin:${entry.key}`} className="group-item-row">
                    <div className="group-item-info">
                      <span className="group-item-name">
                        {hidden && <span className="group-private-badge" title="隐藏入口"><Icon name="eyeOff" /></span>}
                        {isAll ? '全部' : '未分组'}
                      </span>
                      <span className="group-item-count">内置分组</span>
                    </div>
                    <div className="group-item-actions">
                      <button
                        type="button"
                        className={`subtle-button ${hidden ? 'active' : ''}`}
                        onClick={() => onToggle?.(!hidden)}
                        title={hidden ? '显示分组入口' : '隐藏分组入口'}
                      >
                        <Icon name={hidden ? 'eyeOff' : 'eye'} />
                      </button>
                      {onReorderAllGroups && (
                        <>
                          <button
                            type="button"
                            className="subtle-button"
                            disabled={idx === 0 || busy}
                            onClick={() => void handleMoveUnified(idx, 'up')}
                            title="上移"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="subtle-button"
                            disabled={idx === orderedEntries.length - 1 || busy}
                            onClick={() => void handleMoveUnified(idx, 'down')}
                            title="下移"
                          >
                            ↓
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )
              }
              const group = entry.group!
              return (
                <div key={group.id} className="group-item-row">
                  {editingId === group.id ? (
                    <div className="group-item-editing">
                      <input
                        type="text"
                        value={editingName}
                        onChange={e => setEditingName(e.target.value)}
                        autoFocus
                        maxLength={20}
                        onKeyDown={e => {
                          if (e.key === 'Enter') void handleRename(group)
                          if (e.key === 'Escape') setEditingId(null)
                        }}
                      />
                      <button type="button" className="subtle-button confirm-btn" onClick={() => void handleRename(group)} disabled={busy} title="保存">
                        <Icon name="check" />
                      </button>
                      <button type="button" className="subtle-button" onClick={() => setEditingId(null)} title="取消">
                        <Icon name="close" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="group-item-info">
                        <span className="group-item-name">
                          {group.isPrivate && <span className="group-private-badge" title="隐藏入口"><Icon name="eyeOff" /></span>}
                          {group.name}
                        </span>
                        <span className="group-item-count">{`${group.bookCount} 本书`}</span>
                      </div>
                      <div className="group-item-actions">
                        <button
                          type="button"
                          className={`subtle-button ${group.isPrivate ? 'active' : ''}`}
                          disabled={busy}
                          onClick={() => void handleTogglePrivacy(group)}
                          title={group.isPrivate ? '显示分组入口' : '隐藏分组入口（不隐藏书籍）'}
                        >
                          <Icon name={group.isPrivate ? 'eyeOff' : 'eye'} />
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          disabled={idx === 0 || busy}
                          onClick={() => void handleMoveUnified(idx, 'up')}
                          title="上移"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          disabled={idx === orderedEntries.length - 1 || busy}
                          onClick={() => void handleMoveUnified(idx, 'down')}
                          title="下移"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          onClick={() => {
                            setEditingId(group.id)
                            setEditingName(group.name)
                          }}
                          title="重命名"
                        >
                          <Icon name="edit" />
                        </button>
                        <button
                          type="button"
                          className="subtle-button danger-icon-btn"
                          onClick={() => void handleDelete(group)}
                          title="删除分组"
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )
            })}
            {groups.length === 0 && (
              <p className="group-list-empty">暂无自定义分组，创建后可自由归类书籍</p>
            )}
          </div>
        </div>

        <footer className="group-manage-footer">
          <button type="button" className="subtle-button" onClick={onClose}>完成</button>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}


import React, { FormEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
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
  hideAllGroupTab,
  onToggleHideAllGroupTab,
  onClose,
  onGroupsChanged,
}: {
  groups: BookGroup[]
  theme?: ReaderTheme
  hideAllGroupTab?: boolean
  onToggleHideAllGroupTab?: (next: boolean) => void
  onClose: () => void
  onGroupsChanged: () => Promise<void>
}) {
  const { t } = useTranslation()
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
      toast.success(t('shelf.groupCreated', '分组「{{name}}」创建成功', { name: trimmed }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.createGroupFailed', '创建分组失败'))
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
      toast.success(t('shelf.groupRenamed', '分组已重命名为「{{name}}」', { name: trimmed }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.renameGroupFailed', '重命名失败'))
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
        ? t('shelf.groupSetPrivateEntry', '已隐藏分组入口「{{name}}」（书籍仍保留在书架）', { name: group.name })
        : t('shelf.groupSetPublicEntry', '已恢复显示分组入口「{{name}}」', { name: group.name }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.togglePrivacyFailed', '更新分组隐藏状态失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (group: BookGroup) => {
    const confirmMsg = group.bookCount > 0
      ? t('shelf.deleteGroupConfirmWithCount', '确定删除分组「{{name}}」吗？组内 {{count}} 本书籍将自动归入“未分组”，书籍不会被删除。', { name: group.name, count: group.bookCount })
      : t('shelf.deleteGroupConfirm', '确定删除分组「{{name}}」吗？', { name: group.name })
    const ok = await confirm({ message: confirmMsg, tone: 'danger' })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      await api.deleteBookGroup(group.name)
      await onGroupsChanged()
      toast.info(t('shelf.groupDeleted', '已删除分组「{{name}}」', { name: group.name }))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.deleteGroupFailed', '删除失败'))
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
      toast.error(err instanceof Error ? err.message : t('shelf.reorderGroupFailed', '调整排序失败'))
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <div ref={groupBackdropRef} className={`modal-backdrop top-layer-modal-backdrop${theme ? ` theme-${theme}` : ''}`} onClick={onClose}>
      <div className="group-manage-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.manageGroups', '管理书架分组')}>
        <header className="group-manage-header">
          <div>
            <span className="section-kicker">{t('shelf.groupManageKicker', '书架分类')}</span>
            <h2>{t('shelf.groupManageTitle', '书架分组管理')}</h2>
          </div>
          <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label={t('common.close', '关闭')}><Icon name="close" /></button>
        </header>

        <div className="group-manage-body" ref={groupScrollRef}>
          <form className="group-add-form" onSubmit={handleAddGroup}>
            <input
              type="text"
              value={newGroupName}
              onChange={e => setNewGroupName(e.target.value)}
              placeholder={t('shelf.groupNamePlaceholder', '输入新分组名称...')}
              maxLength={20}
              disabled={adding || busy}
            />
            <button type="submit" className="primary-button" disabled={!newGroupName.trim() || adding || busy}>
              {adding ? t('shelf.creatingGroup', '创建中...') : t('shelf.createGroup', '新建分组')}
            </button>
          </form>

          {error && <p className="form-error">{error}</p>}

          <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--muted)' }}>
            {t('shelf.groupHideScopeHint', '隐藏分组仅隐藏书架顶部的分组入口，不会隐藏书籍本身；如需隐藏书籍，请使用「隐私空间」。')}
          </p>

          <div className="group-list">
            {onToggleHideAllGroupTab && (
              <div className="group-item-row">
                <div className="group-item-info">
                  <span className="group-item-name">
                    {hideAllGroupTab && <span className="group-private-badge" title={t('shelf.hiddenGroupBadge', '隐藏入口')}><Icon name="eyeOff" /></span>}
                    {t('common.all', '全部')}
                  </span>
                  <span className="group-item-count">{t('shelf.builtinGroup', '内置分组')}</span>
                </div>
                <div className="group-item-actions">
                  <button
                    type="button"
                    className={`subtle-button ${hideAllGroupTab ? 'active' : ''}`}
                    onClick={() => onToggleHideAllGroupTab(!hideAllGroupTab)}
                    title={hideAllGroupTab ? t('shelf.showGroupEntry', '显示分组入口') : t('shelf.hideGroupEntry', '隐藏分组入口')}
                  >
                    <Icon name={hideAllGroupTab ? 'eyeOff' : 'eye'} />
                  </button>
                </div>
              </div>
            )}
            {groups.length === 0 ? (
              <p className="group-list-empty">{t('shelf.groupEmptyTip', '暂无自定义分组，创建后可自由归类书籍')}</p>
            ) : (
              groups.map((group, idx) => (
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
                      <button type="button" className="subtle-button confirm-btn" onClick={() => void handleRename(group)} disabled={busy} title={t('common.save', '保存')}>
                        <Icon name="check" />
                      </button>
                      <button type="button" className="subtle-button" onClick={() => setEditingId(null)} title={t('common.cancel', '取消')}>
                        <Icon name="close" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="group-item-info">
                        <span className="group-item-name">
                          {group.isPrivate && <span className="group-private-badge" title={t('shelf.hiddenGroupBadge', '隐藏入口')}><Icon name="eyeOff" /></span>}
                          {group.name}
                        </span>
                        <span className="group-item-count">{t('shelf.booksInGroup', '{{count}} 本', { count: group.bookCount })}</span>
                      </div>
                      <div className="group-item-actions">
                        <button
                          type="button"
                          className={`subtle-button ${group.isPrivate ? 'active' : ''}`}
                          disabled={busy}
                          onClick={() => void handleTogglePrivacy(group)}
                          title={group.isPrivate ? t('shelf.showGroupEntry', '显示分组入口') : t('shelf.hideGroupEntry', '隐藏分组入口（不隐藏书籍）')}
                        >
                          <Icon name={group.isPrivate ? 'eyeOff' : 'eye'} />
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          disabled={idx === 0 || busy}
                          onClick={() => void handleMove(idx, 'up')}
                          title={t('shelf.moveUp', '上移')}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          disabled={idx === groups.length - 1 || busy}
                          onClick={() => void handleMove(idx, 'down')}
                          title={t('shelf.moveDown', '下移')}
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
                          title={t('shelf.rename', '重命名')}
                        >
                          <Icon name="edit" />
                        </button>
                        <button
                          type="button"
                          className="subtle-button danger-icon-btn"
                          onClick={() => void handleDelete(group)}
                          title={t('shelf.deleteGroup', '删除分组')}
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <footer className="group-manage-footer">
          <button type="button" className="subtle-button" onClick={onClose}>{t('common.done', '完成')}</button>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}


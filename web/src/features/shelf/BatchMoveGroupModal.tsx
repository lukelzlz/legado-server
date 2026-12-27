import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { BookGroup } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { Icon } from '../../icons'
import { useEscapeKey } from '../../ui/useEscapeKey'

export function BatchMoveGroupModal({
  groups,
  selectedCount,
  theme,
  onClose,
  onSelectGroup,
}: {
  groups: BookGroup[]
  selectedCount: number
  theme?: ReaderTheme
  onClose: () => void
  onSelectGroup: (groupName: string | null) => Promise<void>
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  useEscapeKey(!busy, onClose)

  const handleSelect = async (groupName: string | null) => {
    setBusy(true)
    try {
      await onSelectGroup(groupName)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <div className={`modal-backdrop top-layer-modal-backdrop${theme ? ` theme-${theme}` : ''}`} onClick={busy ? undefined : onClose}>
      <div className="batch-move-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.batchMoveToGroup', '移动书籍至分组')}>
        <header className="group-manage-header">
          <div>
            <span className="section-kicker">{t('shelf.batchKicker', '批量操作')}</span>
            <h2>{t('shelf.batchMoveToGroup', '移动到分组')}</h2>
            <small>{t('shelf.selectedBooksCount', '已选择 {{count}} 本书籍', { count: selectedCount })}</small>
          </div>
          <button type="button" className="subtle-button close-btn" disabled={busy} onClick={onClose} aria-label={t('common.close', '关闭')}><Icon name="close" /></button>
        </header>

        <div className="batch-move-list">
          <button type="button" className="batch-move-option" disabled={busy} onClick={() => void handleSelect(null)}>
            <div className="option-name">{t('search.scopeUngrouped', '未分组')}</div>
            <small>{t('shelf.clearGroupBelonging', '清除当前分组归属')}</small>
          </button>
          {groups.map(g => (
            <button key={g.id} type="button" className="batch-move-option" disabled={busy} onClick={() => void handleSelect(g.name)}>
              <div className="option-name">{g.name}</div>
              <small>{t('shelf.booksInGroup', '{{count}} 本书', { count: g.bookCount })}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}

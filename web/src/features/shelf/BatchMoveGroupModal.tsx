import React, { useState } from 'react'
import { createPortal } from 'react-dom'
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
      <div className="batch-move-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="移动到分组">
        <header className="group-manage-header">
          <div>
            <span className="section-kicker">批量操作</span>
            <h2>移动到分组</h2>
            <small>{`已选择 ${selectedCount} 本书籍`}</small>
          </div>
          <button type="button" className="subtle-button close-btn" disabled={busy} onClick={onClose} aria-label="关闭"><Icon name="close" /></button>
        </header>

        <div className="batch-move-list">
          <button type="button" className="batch-move-option" disabled={busy} onClick={() => void handleSelect(null)}>
            <div className="option-name">未分组</div>
            <small>清除当前分组归属</small>
          </button>
          {groups.map(g => (
            <button key={g.id} type="button" className="batch-move-option" disabled={busy} onClick={() => void handleSelect(g.name)}>
              <div className="option-name">{g.name}</div>
              <small>{`${g.bookCount} 本书`}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}

import React from 'react'
import { createPortal } from 'react-dom'
import type { ReaderTheme } from '../../readerSettings'
import { useEscapeKey } from '../../ui/useEscapeKey'

/** 详情页「已在书架」再次点击 = 移出书架，先弹这个二次确认。 */
export function RemoveBookConfirmModal({
  itemName,
  theme,
  onClose,
  onConfirm,
}: {
  itemName: string
  theme: ReaderTheme
  onClose: () => void
  onConfirm: () => void
}) {
  useEscapeKey(true, onClose)
  const content = (
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={onClose}>
      <div
        className="book-remove-confirm-dialog"
        onClick={event => event.stopPropagation()}
        role="alertdialog"
        aria-modal="true"
        aria-label="移出书架"
      >
        <header className="book-remove-confirm-header">
          <h3>移出书架</h3>
        </header>
        <p className="book-remove-confirm-message">
          {`移出“${itemName}”将清除书架、阅读进度和缓存封面，确定继续吗？`}
        </p>
        <footer className="book-remove-confirm-actions">
          <button type="button" className="subtle-button" onClick={onClose}>取消</button>
          <button type="button" className="danger-button" onClick={onConfirm}>移出书架</button>
        </footer>
      </div>
    </div>
  )
  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}

import React from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../icons'
import type { ReaderTheme } from '../../readerSettings'

/** 详情页「已在书架」再次点击 = 移出书架，先弹这个二次确认（禁用 ESC，只能按钮/点遮罩关闭）。 */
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
  const { t } = useTranslation()
  return createPortal(
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={onClose}>
      <div
        className="book-remove-confirm-dialog"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.removeFromShelf', '移出书架')}
      >
        <header className="book-remove-confirm-header">
          <h3>{t('shelf.removeFromShelf', '移出书架')}</h3>
        </header>
        <p className="book-remove-confirm-message">
          {t('shelf.removeFromShelfConfirmDetailed', '移出“{{name}}”将清除书架、阅读进度和缓存封面，确定继续吗？', { name: itemName })}
        </p>
        <footer className="book-remove-confirm-actions">
          <button type="button" className="subtle-button" onClick={onClose}>{t('common.cancel', '取消')}</button>
          <button type="button" className="danger-button" onClick={onConfirm}>{t('shelf.removeFromShelf', '移出书架')}</button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}

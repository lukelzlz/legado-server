import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ReaderTheme } from '../../readerSettings'
import { Icon } from '../../icons'
import { useEscapeKey } from '../../ui/useEscapeKey'

/** 源变量 / 书籍变量共用的填写弹窗（主题跟随、portal 到 body 避开 backdrop-filter 包含块）。 */
export function VariableEditorModal({
  title,
  hint,
  value,
  busy,
  theme,
  onClose,
  onSave,
}: {
  title: string
  hint: string
  value: string
  busy: boolean
  theme: ReaderTheme
  onClose: () => void
  onSave: (value: string) => void
}) {
  const { t } = useTranslation()
  const [text, setText] = useState(value)
  useEscapeKey(!busy, onClose)

  useEffect(() => {
    setText(value)
  }, [value])


  const content = (
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={busy ? undefined : onClose}>
      <div
        className="variable-editor-dialog"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="variable-editor-header">
          <h3>{title}</h3>
          <button type="button" className="subtle-button close-btn" disabled={busy} onClick={onClose} aria-label={t('common.close', '关闭')}>
            <Icon name="close" />
          </button>
        </header>
        <div className="variable-editor-body">
          <textarea
            className="variable-editor-textarea"
            value={text}
            onChange={event => setText(event.target.value)}
            rows={8}
            spellCheck={false}
            autoFocus
          />
          <p className="variable-editor-hint">{hint}</p>
        </div>
        <footer className="variable-editor-actions">
          <button type="button" className="subtle-button" disabled={busy} onClick={onClose}>{t('common.cancel', '取消')}</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => onSave(text)}>
            {busy ? t('common.saving', '保存中…') : t('common.save', '保存')}
          </button>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}


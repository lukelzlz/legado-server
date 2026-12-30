import React from 'react'
import { Icon } from '../../../../icons'
import { useEscapeKey } from '../../../../ui/useEscapeKey'

export interface OfflineTtsConfirmDialogProps {
  onCancel: () => void
  onConfirm: () => void
}

export function OfflineTtsConfirmDialog({ onCancel, onConfirm }: OfflineTtsConfirmDialogProps) {
  useEscapeKey(true, onCancel)
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="source-login-modal reader-offline-tts-dialog"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="离线朗读提示"
      >
        <header className="source-login-header reader-flat-modal-header">
          <div className="reader-flat-modal-title-wrap">
            <span className="reader-flat-modal-icon"><Icon name="volume2" /></span>
            <div className="reader-flat-modal-heading">
              <h2>离线朗读提示</h2>
              <small>当前设备处于离线状态</small>
            </div>
          </div>
          <button
            type="button"
            className="subtle-button close-btn reader-modal-close-btn"
            onClick={onCancel}
            aria-label="关闭"
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="source-login-body">
          <p className="reader-offline-tts-message">
            当前未连接到互联网，云端 Edge-TTS 朗读不可用。是否切换使用设备本地自带的系统语音 (Web Speech) 进行脱机朗读？
          </p>
        </div>
        <footer className="source-login-footer reader-flat-modal-footer">
          <button type="button" className="subtle-button" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="primary-button" onClick={onConfirm}>
            使用系统离线语音
          </button>
        </footer>
      </div>
    </div>
  )
}

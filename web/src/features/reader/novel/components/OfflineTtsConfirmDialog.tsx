import React from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../../../icons'

export interface OfflineTtsConfirmDialogProps {
  onCancel: () => void
  onConfirm: () => void
}

export function OfflineTtsConfirmDialog({ onCancel, onConfirm }: OfflineTtsConfirmDialogProps) {
  const { t } = useTranslation()
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="source-login-modal reader-offline-tts-dialog"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('reader.offlineTtsTitle', '离线语音提示')}
      >
        <header className="source-login-header">
          <div className="source-login-title">
            <span className="source-login-icon"><Icon name="volume2" /></span>
            <div className="source-login-heading">
              <h2>{t('reader.offlineTtsTitle', '离线语音提示')}</h2>
              <small>{t('reader.offlineTtsDesc', '当前设备处于离线状态')}</small>
            </div>
          </div>
          <button
            type="button"
            className="subtle-button close-btn"
            onClick={onCancel}
            aria-label={t('common.close', '关闭')}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="source-login-body">
          <p className="reader-offline-tts-message">
            {t('reader.offlineTtsMessage', '当前未连接到互联网，云端 Edge-TTS 朗读不可用。是否切换使用设备本地自带的系统语音 (Web Speech) 进行脱机朗读？')}
          </p>
        </div>
        <footer className="source-login-footer">
          <button type="button" className="subtle-button" onClick={onCancel}>
            {t('common.cancel', '取消')}
          </button>
          <button type="button" className="primary-button" onClick={onConfirm}>
            {t('reader.useOfflineVoice', '使用系统离线语音')}
          </button>
        </footer>
      </div>
    </div>
  )
}

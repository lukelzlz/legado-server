import React from 'react'
import { useTranslation } from 'react-i18next'

export function ReaderContentSkeleton() {
  const { t } = useTranslation()
  return (
    <div className="reader-loading-container" aria-label={t('reader.loadingChapter', '正在加载正文')}>
      <div className="reader-loading-badge">
        <span className="reader-loading-spinner-ring" />
        <span>{t('reader.fetchingContent', '正在从书源拉取正文...')}</span>
      </div>
      <div className="reader-skeleton-paragraphs">
        <div className="skeleton-line" style={{ width: '100%' }} />
        <div className="skeleton-line" style={{ width: '94%' }} />
        <div className="skeleton-line" style={{ width: '98%' }} />
        <div className="skeleton-line" style={{ width: '91%' }} />
        <div className="skeleton-line" style={{ width: '62%' }} />
        <div className="skeleton-gap" />
        <div className="skeleton-line" style={{ width: '100%' }} />
        <div className="skeleton-line" style={{ width: '96%' }} />
        <div className="skeleton-line" style={{ width: '92%' }} />
        <div className="skeleton-line" style={{ width: '48%' }} />
      </div>
    </div>
  )
}

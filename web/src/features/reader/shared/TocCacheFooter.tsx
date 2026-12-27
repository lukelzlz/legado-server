import React, { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ButtonSpinner } from '../../../ButtonSpinner'
import { Icon } from '../../../icons'

export interface CacheProgressViewProps {
  percent: number
  done: number
  planned: number
  serverCachingLabel: string
  unitLabel: string
  cancelLabel: string
  onCancel: () => void
}

/**
 * Shared server-caching progress view (reused across Novel, Manga, and Audiobook TOC footers).
 * Exported as a pure element builder so static rendering tests can assert running state directly.
 */
export function CacheProgressView(props: CacheProgressViewProps): React.ReactElement {
  const percent = Math.min(100, Math.max(0, Number.isFinite(props.percent) ? props.percent : 0))
  return (
    <div className="drawer-cache-progress">
      <div className="cache-progress-text">
        <span>{props.serverCachingLabel}</span>
        <strong>{percent}% ({props.done}/{props.planned}{props.unitLabel})</strong>
      </div>
      <div className="cache-progress-bar-track">
        <div className="cache-progress-bar-fill" style={{ width: `${percent}%` }} />
      </div>
      <button type="button" className="cache-cancel-btn" onClick={props.onCancel}>{props.cancelLabel}</button>
    </div>
  )
}

export interface TocCacheFooterProps {
  /**
   * 'device' (Novel): primary sync button downloads chapters into browser IndexedDB for offline use.
   * 'server' (Manga / Audiobook): primary sync button triggers full-book server-side prefetch.
   */
  cacheTarget: 'device' | 'server'
  /** Hide the entire cache control section for local books (`isLocalBook`). */
  isLocal?: boolean
  totalChapters: number
  /** Server-side caching progress state */
  serverCaching: boolean
  serverPercent: number
  serverDone: number
  serverPlanned: number
  onCancelServerCache: () => void
  /** Local PWA IndexedDB download progress state (Novel only) */
  localSyncing?: boolean
  localSyncCurrent?: number
  localSyncTotal?: number
  onCancelLocalSync?: () => void
  /** Optional 5th range button for caching current chapter (Manga / Audiobook) */
  includeCurrentButton?: boolean
  currentButtonLabel?: string
  currentButtonTitle?: string
  onCacheCurrent?: () => void
  allButtonTitle?: string
  onCacheNext50: () => void
  onCacheNext100: () => void
  onCacheAll: () => void
  onCacheCustomRange: (start: number, end: number) => void
  requestingRange?: string | null
  rangeDisabled?: boolean
  onPrimaryCacheAction: () => void
  onOpenManageCache: () => void
  hint?: ReactNode
  failureHint?: ReactNode
  inShelf: boolean
  onSwitchSource: () => void
  onToggleShelf: () => void
}

/**
 * Unified TOC drawer footer shared across Novel, Manga, and Audiobook readers.
 * - Completely hides `.drawer-cache-section` when `isLocal` is true
 * - Clicking cache range buttons NEVER closes the TOC drawer
 * - Uses accurate labels for `cacheTarget="device"` vs `cacheTarget="server"`
 * - Preserves `[Switch Source, Shelf]` action order in `.drawer-footer-actions`
 */
export function TocCacheFooter({
  cacheTarget,
  isLocal = false,
  totalChapters,
  serverCaching,
  serverPercent,
  serverDone,
  serverPlanned,
  onCancelServerCache,
  localSyncing = false,
  localSyncCurrent = 0,
  localSyncTotal = 0,
  onCancelLocalSync,
  includeCurrentButton = false,
  currentButtonLabel,
  currentButtonTitle,
  onCacheCurrent,
  allButtonTitle,
  onCacheNext50,
  onCacheNext100,
  onCacheAll,
  onCacheCustomRange,
  requestingRange = null,
  rangeDisabled = false,
  onPrimaryCacheAction,
  onOpenManageCache,
  hint,
  failureHint,
  inShelf,
  onSwitchSource,
  onToggleShelf,
}: TocCacheFooterProps) {
  const { t } = useTranslation()
  const [customRangeOpen, setCustomRangeOpen] = useState(false)
  const [customRangeStart, setCustomRangeStart] = useState(1)
  const [customRangeEnd, setCustomRangeEnd] = useState(50)

  const disabled = rangeDisabled || requestingRange !== null
  const primaryLabel = cacheTarget === 'server'
    ? t('reader.prefetchAllToServer', '缓存全本至服务端')
    : t('reader.downloadToDevice', '下载到本设备 (离线脱机)')
  const primaryTitle = cacheTarget === 'server'
    ? t('reader.prefetchAllToServerTitle', '在服务端预取全本内容，阅读或播放时优先命中服务端缓存')
    : t('reader.downloadToDeviceTitle', '将已缓存章节下载到手机或电脑本地，断网脱机可读')

  return (
    <footer className="drawer-footer">
      {!isLocal && (
        <div className="drawer-cache-section">
          {serverCaching ? (
            <CacheProgressView
              percent={serverPercent}
              done={serverDone}
              planned={serverPlanned}
              serverCachingLabel={t('reader.serverCaching', '正在服务端缓存')}
              unitLabel={t('reader.cacheCustomUnit', '章')}
              cancelLabel={t('reader.cancelCache', '取消缓存')}
              onCancel={onCancelServerCache}
            />
          ) : localSyncing ? (
            <div className="drawer-cache-progress">
              <div className="cache-progress-text">
                <span>{t('reader.localDownloading', '正在下载到本设备 (PWA)')}</span>
                <strong>{localSyncCurrent} / {localSyncTotal} {t('reader.cacheCustomUnit', '章')}</strong>
              </div>
              <div className="cache-progress-bar-track">
                <div
                  className="cache-progress-bar-fill"
                  style={{ width: `${Math.min(100, Math.round((localSyncCurrent / Math.max(1, localSyncTotal)) * 100))}%` }}
                />
              </div>
              <button
                type="button"
                className="cache-cancel-btn"
                onClick={onCancelLocalSync}
              >
                {t('reader.cancelLocalDownload', '取消本地下载')}
              </button>
            </div>
          ) : (
            <div className="drawer-cache-idle">
              <div className="cache-range-btn-grid">
                {includeCurrentButton && onCacheCurrent && (
                  <button
                    type="button"
                    className="cache-range-btn"
                    disabled={disabled}
                    title={currentButtonTitle}
                    onClick={onCacheCurrent}
                  >
                    {currentButtonLabel}
                  </button>
                )}
                <button
                  type="button"
                  className="cache-range-btn"
                  disabled={disabled || (totalChapters > 0 && totalChapters <= 50)}
                  aria-busy={requestingRange === 'next50'}
                  title={t('reader.cacheNext50Title', '缓存当前章节后续 50 章')}
                  onClick={onCacheNext50}
                >
                  {requestingRange === 'next50' && <ButtonSpinner size={12} />}
                  {t('reader.cacheNext50', '后 50 章')}
                </button>
                <button
                  type="button"
                  className="cache-range-btn"
                  disabled={disabled || (totalChapters > 0 && totalChapters <= 100)}
                  aria-busy={requestingRange === 'next100'}
                  title={t('reader.cacheNext100Title', '缓存当前章节后续 100 章')}
                  onClick={onCacheNext100}
                >
                  {requestingRange === 'next100' && <ButtonSpinner size={12} />}
                  {t('reader.cacheNext100', '后 100 章')}
                </button>
                <button
                  type="button"
                  className="cache-range-btn"
                  disabled={disabled}
                  aria-busy={requestingRange === 'all'}
                  title={allButtonTitle ?? t('reader.cacheAllTitle', '缓存全本小说')}
                  onClick={onCacheAll}
                >
                  {requestingRange === 'all' && <ButtonSpinner size={12} />}
                  {t('reader.cacheAll', '全本缓存')}
                </button>
                <button
                  type="button"
                  className="cache-range-btn"
                  disabled={disabled}
                  title={t('reader.cacheCustomTitle', '自定义章节范围')}
                  onClick={() => setCustomRangeOpen(prev => !prev)}
                >
                  {t('reader.cacheCustom', '自定义...')}
                </button>
              </div>

              {customRangeOpen && (
                <div className="cache-custom-range-box">
                  <div className="range-inputs">
                    <span>{t('reader.cacheCustomFrom', '第')}</span>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, totalChapters)}
                      value={customRangeStart}
                      onChange={e => setCustomRangeStart(Number(e.target.value))}
                    />
                    <span>{t('reader.cacheCustomTo', '至')}</span>
                    <input
                      type="number"
                      min={customRangeStart}
                      max={Math.max(1, totalChapters)}
                      value={customRangeEnd}
                      onChange={e => setCustomRangeEnd(Number(e.target.value))}
                    />
                    <span>{t('reader.cacheCustomUnit', '章')}</span>
                  </div>
                  <button
                    type="button"
                    className={`primary-button range-start-btn ${requestingRange === 'custom' ? 'is-loading' : ''}`}
                    disabled={disabled}
                    aria-busy={requestingRange === 'custom'}
                    onClick={() => {
                      setCustomRangeOpen(false)
                      onCacheCustomRange(customRangeStart, customRangeEnd)
                    }}
                  >
                    {requestingRange === 'custom' && <ButtonSpinner size={12} />}
                    {t('reader.startCache', '开始缓存')}
                  </button>
                </div>
              )}

              <div className="cache-local-sync-row">
                <button
                  type="button"
                  className="cache-sync-btn"
                  data-cache-target={cacheTarget}
                  onClick={onPrimaryCacheAction}
                  title={primaryTitle}
                >
                  <Icon name={cacheTarget === 'server' ? 'cloudDownload' : 'download'} />
                  <span>{primaryLabel}</span>
                </button>
                <button
                  type="button"
                  className="cache-manage-btn"
                  onClick={onOpenManageCache}
                  title={t('reader.manageOfflineCache', '管理本设备离线缓存')}
                  aria-label={t('reader.manageOfflineCache', '管理本设备离线缓存')}
                >
                  <Icon name="database" />
                </button>
              </div>
            </div>
          )}

          {hint && <small className="setting-hint">{hint}</small>}
          {failureHint && (
            <small className="setting-hint cache-failure-hint" role="status">
              {failureHint}
            </small>
          )}
        </div>
      )}

      <div className="drawer-footer-actions">
        <button
          type="button"
          className="shelf-button switch-source-btn"
          onClick={onSwitchSource}
        >
          <Icon name="compass" />{t('reader.switchSource', '换源')}
        </button>
        <button
          type="button"
          className="shelf-button"
          onClick={onToggleShelf}
        >
          <Icon name={inShelf ? 'check' : 'plus'} />{inShelf ? t('reader.inShelf', '已在书架') : t('reader.addToShelf', '加书架')}
        </button>
      </div>
    </footer>
  )
}

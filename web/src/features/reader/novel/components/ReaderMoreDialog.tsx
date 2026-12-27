import React, { type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon, type IconName } from '../../../../icons'
import { ReaderIconButton } from '../../shared/ReaderHeader'

export interface ReaderMoreDialogProps {
  dialogRef: RefObject<HTMLDialogElement | null>
  refreshingChapter: boolean
  onAddBookmark: () => void
  onOpenBookmarks: () => void
  onOpenSwitchSource: () => void
  onRefreshChapter: () => void
  onOpenOfflineCache: () => void
}

export function ReaderMoreDialog({
  dialogRef,
  refreshingChapter,
  onAddBookmark,
  onOpenBookmarks,
  onOpenSwitchSource,
  onRefreshChapter,
  onOpenOfflineCache,
}: ReaderMoreDialogProps) {
  const { t } = useTranslation()

  const actions: ReadonlyArray<readonly [IconName, string, () => void, boolean?]> = [
    ['bookmark', t('reader.addBookmark', '添加书签'), onAddBookmark],
    ['bookmark', t('reader.bookmarks', '书签'), onOpenBookmarks],
    ['refresh', t('reader.switchSource', '切换书源'), onOpenSwitchSource],
    ['refresh', t('reader.refreshChapter', '刷新当前章节'), onRefreshChapter, refreshingChapter],
    ['database', t('reader.manageOfflineCache', '管理本设备离线缓存'), onOpenOfflineCache],
  ]

  return (
    <dialog
      ref={dialogRef}
      className="reader-more-dialog"
      aria-labelledby="reader-more-title"
      onClick={event => {
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}
    >
      <div className="reader-more-content">
        <header className="drawer-header">
          <strong id="reader-more-title">{t('reader.readingTools', '阅读工具')}</strong>
          <ReaderIconButton label={t('common.close', '关闭')} icon="close" onClick={() => dialogRef.current?.close()} />
        </header>
        <div className="reader-more-actions">
          {actions.map(([icon, label, action, disabled]) => (
            <button
              key={label}
              type="button"
              className="subtle-button"
              disabled={disabled}
              onClick={() => {
                dialogRef.current?.close()
                action()
              }}
            >
              <Icon name={icon} />{label}
            </button>
          ))}
        </div>
      </div>
    </dialog>
  )
}

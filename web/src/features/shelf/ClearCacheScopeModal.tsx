import React from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { BookshelfItem } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import type { ClearCacheScope } from '../../shelfClearCache'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'
import { BookCover } from '../../BookCover'
import { isLocalBook } from '../../localBook'
import { useEscapeKey } from '../../ui/useEscapeKey'

/**
 * 「清除缓存」的范围选择弹窗：**服务器 / 浏览器 / 两者**三选一。
 *
 * 用户原话：「删除时添加新弹窗三个选项，清除服务器缓存，清除浏览器缓存，清理服务器和浏览器缓存」
 * 「并且也都是红色配色」⇒ 三个选项一律 `manage-action-row danger`（红色与「移出书架」同源，
 * 都来自 `.manage-action-row.danger { color: var(--danger) }`），**取消**用中性 `manage-action-row`。
 *
 * 为什么用弹窗而不是 `confirm()`：原生 confirm 只能"确定/取消"，表达不了三种范围。
 *
 * 样式铁律（AGENTS.md）：① 浮层用 `createPortal(..., document.body)` 逃出带 `backdrop-filter`
 * 的包含块，并**显式**绑 `theme-${theme}` —— 否则脱离 `.app-shell` 后主题变量回退，夜间模式下
 * 会出现透光背景 + 隐形黑字；② 本弹窗由书架页按**互斥层级**挂载（此时一级「书籍管理」不渲染，
 * 但它的书由状态机保留）⇒ 一层 backdrop，杜绝"带动画的 `modal-backdrop` 里再嵌一层"；
 * ③ 所有按钮显式 `type="button"`。
 *
 * 关闭语义（issue #66）：取消 / ESC / 点遮罩三者**完全等价** —— 都只调 `onClose`，
 * 由父级把它解释成「退回一级书籍管理」，不做任何清理；清理执行完也走同一个转移。
 */
export function ClearCacheScopeModal({
  item,
  theme,
  busy,
  busyScope,
  onPick,
  onClose,
}: {
  item: BookshelfItem
  theme: ReaderTheme
  busy: boolean
  busyScope?: ClearCacheScope | null
  onPick: (scope: ClearCacheScope) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  useEscapeKey(!busy, onClose)

  return createPortal(
    <div className={`modal-backdrop top-layer-modal-backdrop theme-${theme}`} onClick={busy ? undefined : onClose}>
      <div
        className="book-manage-sheet"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.clearCacheTitle', '清除缓存')}
      >
        <header className="manage-sheet-header">
          <div className="manage-sheet-cover">
            <BookCover coverKey={item.coverKey} coverUrl={item.coverUrl} name={item.name} />
          </div>
          <div className="manage-sheet-info">
            <h3>{item.name}</h3>
            <p>{t('shelf.clearCacheTitle', '清除缓存')}</p>
          </div>
        </header>

        <div className="manage-sheet-actions">
          {/* 三个选项一律 danger（红色与「移出书架」同源），互斥三选一 */}
          <button type="button" className="manage-action-row danger" disabled={busy} aria-busy={busyScope === 'server'} onClick={() => onPick('server')}>
            <div className="action-icon"><Icon name="cloudDownload" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheServer', '清除服务器缓存')}</strong>
              <small>{isLocalBook(item) ? t('shelf.clearCacheServerLocalDesc', '只清理可重建的图片缓存；本地书正文由原文件解析而来，清除缓存不会删除') : t('shelf.clearCacheServerDesc', '清掉服务端已下载的图片、音频与正文，下次阅读会重新下载')}</small>
            </div>
            {busyScope === 'server' ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
          </button>

          <button type="button" className="manage-action-row danger" disabled={busy} aria-busy={busyScope === 'browser'} onClick={() => onPick('browser')}>
            <div className="action-icon"><Icon name="download" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheBrowser', '清除浏览器缓存')}</strong>
              <small>{t('shelf.clearCacheBrowserDesc', '只清本机已下载的离线正文，不影响服务端')}</small>
            </div>
            {busyScope === 'browser' ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
          </button>

          <button type="button" className="manage-action-row danger" disabled={busy} aria-busy={busyScope === 'both'} onClick={() => onPick('both')}>
            <div className="action-icon"><Icon name="trash" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheBoth', '清理服务器和浏览器缓存')}</strong>
              <small>{t('shelf.clearCacheBothDesc', '一次清干净：服务端与本机一起清')}</small>
            </div>
            {busyScope === 'both' ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
          </button>

          {/* 取消：中性色（**不**加 danger），点了什么都不做，只关弹窗 */}
          <button type="button" className="manage-action-row" disabled={busy} onClick={onClose}>
            <div className="action-icon"><Icon name="close" /></div>
            <div className="action-text">
              <strong>{t('shelf.clearCacheCancel', '取消')}</strong>
              <small>{t('shelf.clearCacheCancelDesc', '不做任何清理，返回书籍管理')}</small>
            </div>
            <Icon name="arrowRight" />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}


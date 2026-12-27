import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { api, type BookshelfItem } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { cleanIntroText, clearCachedIntro, readCachedIntro, writeCachedIntro } from '../../shelfBookText'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'
import { toast } from '../../Toast'
import { useEscapeKey } from '../../ui/useEscapeKey'

/**
 * 书籍详情弹窗：只显示简介，独立于「书籍管理」面板挂载（两级弹窗互斥，避免嵌套 modal-backdrop）。
 * 简介优先取书架缓存 `book_shelf.details`（`BookshelfItem.intro`），没有再请求书源并回写缓存。
 */
export function BookIntroModal({
  item,
  theme,
  onClose,
  onIntroUpdated,
}: {
  item: BookshelfItem
  theme?: ReaderTheme
  onClose: () => void
  onIntroUpdated?: (intro: string | null) => void
}) {
  const { t } = useTranslation()
  useEscapeKey(true, onClose)
  // 空值统一成 null：否则「接口返回空简介」会把状态写成 ""，一旦 effect 依赖里含 intro
  // 就会立刻再发一次完全相同的详情请求（review 指出的重复请求）。
  const [intro, setIntro] = useState<string | null>(() =>
    cleanIntroText(item.intro || readCachedIntro(item.sourceId, item.bookUrl) || '') || null)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const introRef = useRef(intro)
  introRef.current = intro

  /** 手动刷新：绕过缓存重新跑一次书源详情（服务端会顺手把简介写回 book_shelf.details） */
  const refreshIntro = async () => {
    setRefreshing(true)
    try {
      const details = await api.details(item.sourceId, item.bookUrl)
      const text = cleanIntroText(details?.intro || '')
      if (text) {
        setIntro(text)
        writeCachedIntro(item.sourceId, item.bookUrl, text)
        onIntroUpdated?.(text)
        toast.success(t('shelf.introRefreshed', '简介已刷新'))
      } else {
        setIntro(null)
        clearCachedIntro(item.sourceId, item.bookUrl)
        onIntroUpdated?.(null)
        toast.info(t('shelf.bookIntroEmpty', '这本书没有简介'))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.introRefreshFailed', '刷新简介失败'))
    } finally {
      setRefreshing(false)
    }
  }

  // 只在「这本书变了」时兜底拉一次：intro 不进依赖数组，避免空结果反复重试。
  useEffect(() => {
    if (introRef.current) return
    if (item.sourceId === 'loc_book' || item.bookUrl.startsWith('local://')) return
    let active = true
    setLoading(true)
    void api.details(item.sourceId, item.bookUrl)
      .then(details => {
        if (!active) return
        const text = cleanIntroText(details?.intro || '')
        if (text) {
          setIntro(text)
          writeCachedIntro(item.sourceId, item.bookUrl, text)
          onIntroUpdated?.(text)
        } else {
          setIntro(null)
          clearCachedIntro(item.sourceId, item.bookUrl)
          onIntroUpdated?.(null)
        }
      })
      .catch(() => undefined)
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [item.sourceId, item.bookUrl])


  const content = (
    <div className={`modal-backdrop top-layer-modal-backdrop${theme ? ` theme-${theme}` : ''}`} onClick={onClose}>
      <div
        className="book-intro-sheet"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.bookIntro', '书籍详情')}
      >
        <header className="book-intro-header">
          <div className="book-intro-title">
            <h3>{item.name}</h3>
            <p>{item.author || t('common.unknownAuthor', '未知作者')}</p>
          </div>
          <div className="book-intro-actions">
            <button
              type="button"
              className="subtle-button"
              onClick={() => void refreshIntro()}
              disabled={refreshing}
              title={t('shelf.introRefresh', '刷新简介')}
              aria-label={t('shelf.introRefresh', '刷新简介')}
            >
              {refreshing ? <ButtonSpinner /> : <Icon name="refresh" />}
            </button>
            <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label={t('common.close', '关闭')}>
              <Icon name="close" />
            </button>
          </div>
        </header>
        <div className="book-intro-body">
          {intro
            ? <p>{intro}</p>
            : <p className="book-intro-empty">{loading ? t('common.loading', '加载中…') : t('shelf.bookIntroEmpty', '这本书没有简介')}</p>}
        </div>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}

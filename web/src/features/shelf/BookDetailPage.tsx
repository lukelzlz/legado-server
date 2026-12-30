import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type BookDetails, type BookGroup, type BookshelfItem, type Chapter, type SourceSummary } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { isLocalBook } from '../../localBook'
import { cleanIntroText, clearCachedIntro, readCachedIntro, splitBookGroups, writeCachedIntro } from '../../shelfBookText'
import { ClearCacheScope, stepsForScope } from '../../shelfClearCache'
import { SHELF_MODAL_SHELF, shelfModalReducer } from '../../shelfModalStack'
import { clearOfflineBook } from '../../offlineStorage'
import { useBackdropWheelForward } from '../../useBackdropWheel'
import { BookCover } from '../../BookCover'
import { ShelfKindTag } from '../../ShelfKindTag'
import { SourceSwitchModal } from '../../SourceSwitchModal'
import { SourceLoginModal } from '../../SourceLoginModal'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'
import { toast } from '../../Toast'
import { useConfirm } from '../../ui/ConfirmDialog'
import { useEscapeKey } from '../../ui/useEscapeKey'
import { readDetailTarget, type DetailTarget } from '../../app/router'
import { BookInfoEditModal } from './BookInfoEditModal'
import { BookIntroModal } from './BookIntroModal'
import { RemoveBookConfirmModal } from './RemoveBookConfirmModal'
import { BookTocModal } from './BookTocModal'
import { VariableEditorModal } from './VariableEditorModal'
import { ClearCacheScopeModal } from './ClearCacheScopeModal'
import { CACHE_POLL_GRACE_MS, computeBookProgressPercent, formatSourceLabel, readCustomVariable, resolveShelfCover, type BookmarkJumpTarget } from './shelfHelpers'

export function BookManageModal({
  item,
  groups,
  onClose,
  onRead,
  onOpenChapter,
  onSwitchSource,
  onCache,
  onCancelCache,
  onToggleCompleted,
  onUpdateInfo,
  onClearCache,
  onRemove,
  inShelf,
  onAddToShelf,
  theme,
  clearingCache,
  clearingScope,
  onPickClearCache,
}: {
  item: BookshelfItem
  groups: BookGroup[]
  onClose: () => void
  onRead: () => void
  onOpenChapter: (chapter: Chapter) => void
  onSwitchSource: () => void
  onCache: () => void
  onCancelCache: () => void
  onToggleCompleted: () => void
  onUpdateInfo: (updated: BookshelfItem) => void
  onClearCache: () => void
  onRemove: () => void
  inShelf: boolean
  onAddToShelf: () => void
  theme: ReaderTheme
  clearingCache: boolean
  clearingScope: ClearCacheScope | null
  onPickClearCache: (scope: ClearCacheScope) => Promise<void> | void
}) {
  const { t } = useTranslation()
  const [editingInfo, setEditingInfo] = useState(false)
  /** 书籍详情（简介）单独开一个弹窗，而不是塞在管理面板里 */
  const [introOpen, setIntroOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [refreshingDetails, setRefreshingDetails] = useState(false)
  /** 详情页标签（字数/状态/评分/分类）：服务端落库在 source_tags，刷新详情时更新。 */
  const [sourceTags, setSourceTags] = useState<string[]>(() => item.sourceTags || [])
  const [detailsLoading, setDetailsLoading] = useState<boolean>(() => !isLocalBook(item) && !(item.intro || readCachedIntro(item.sourceId, item.bookUrl)))
  const [allowUpdate, setAllowUpdate] = useState(true)
  const [deleteAlert, setDeleteAlert] = useState(true)
  const [loginSource, setLoginSource] = useState<{ id: string; name: string } | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [tocOpen, setTocOpen] = useState(false)
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false)
  const [variableEditor, setVariableEditor] = useState<{ kind: 'source' | 'book'; value: string } | null>(null)
  const [savingVariable, setSavingVariable] = useState(false)
  const [recleaning, setRecleaning] = useState(false)
  const [reparsing, setReparsing] = useState(false)
  /** 分组多选面板 */
  const [groupPickerOpen, setGroupPickerOpen] = useState(false)
  const [pickedGroups, setPickedGroups] = useState<string[]>(() => splitBookGroups(item.groupName))
  const [savingGroups, setSavingGroups] = useState(false)

  const shareBook = async () => {
    try {
      await navigator.clipboard.writeText(item.bookUrl)
      toast.success(t('common.copied', '已复制'))
    } catch {
      toast.warning(t('common.clipboardNotSupported', '当前环境不支持剪贴板，请手动复制'))
    }
  }
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('common.copied', '已复制'))
    } catch {
      toast.warning(t('common.clipboardNotSupported', '当前环境不支持剪贴板，请手动复制'))
    }
  }

  const refreshDetails = async () => {
    setMenuOpen(false)
    setRefreshingDetails(true)
    try {
      const details = await api.details(item.sourceId, item.bookUrl)
      const tags = details?.tags || []
      setSourceTags(tags)
      const text = cleanIntroText(details?.intro || '')
      if (text) writeCachedIntro(item.sourceId, item.bookUrl, text)
      else clearCachedIntro(item.sourceId, item.bookUrl)
      onUpdateInfo({
        ...item,
        name: details?.name?.trim() || item.name,
        author: details?.author?.trim() || item.author,
        coverUrl: details?.coverUrl?.trim() || item.coverUrl,
        intro: text || undefined,
        sourceTags: tags,
      })
      if (text) toast.success(t('shelf.menuRefreshDone', '书籍详情已刷新'))
      else toast.info(t('shelf.bookIntroEmpty', '这本书没有简介'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.menuRefreshFailed', '刷新书籍详情失败'))
    } finally {
      setRefreshingDetails(false)
    }
  }

  useEscapeKey(menuOpen, () => setMenuOpen(false))
  useEscapeKey(groupPickerOpen, () => {
    setPickedGroups(splitBookGroups(item.groupName))
    setGroupPickerOpen(false)
  })
  useEscapeKey(logOpen, () => setLogOpen(false))

  // 详情页的标签必须来自书源对这本书的详情规则（kind/wordCount），不能用书架表里的
  // 章节数/缓存数/分组冒充；进入页面时拉一次，失败静默（标签只是可选的展示信息）。
  useEffect(() => {
    if (isLocalBook(item)) {
      setSourceTags([])
      setDetailsLoading(false)
      return
    }
    let active = true
    const hasCachedIntro = Boolean(item.intro || readCachedIntro(item.sourceId, item.bookUrl))
    setDetailsLoading(!hasCachedIntro)
    // 先用已落库的标签秒出（旧版没有 source_tags 时为空），再用书源详情刷新一遍。
    setSourceTags(item.sourceTags || [])
    void api.details(item.sourceId, item.bookUrl)
      .then(details => {
        if (!active) return
        setSourceTags(details?.tags || [])
        const text = cleanIntroText(details?.intro || '')
        if (text) writeCachedIntro(item.sourceId, item.bookUrl, text)
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setDetailsLoading(false)
      })
    return () => { active = false }
  }, [item.sourceId, item.bookUrl])

  const openLogin = async () => {
    setMenuOpen(false)
    let name = item.sourceId
    try {
      const record = await api.source(item.sourceId)
      const parsed = JSON.parse(record.json) as { bookSourceName?: string; sourceName?: string; name?: string }
      name = parsed.bookSourceName || parsed.sourceName || parsed.name || name
    } catch {
      // fall back to sourceId as the display name
    }
    setLoginSource({ id: item.sourceId, name })
  }

  const openBookVariable = () => {
    setMenuOpen(false)
    setVariableEditor({ kind: 'book', value: readCustomVariable(item.variable) })
  }

  const toggleShelfFlag = async (field: 'allowUpdate' | 'deleteAlert', next: boolean) => {
    if (field === 'allowUpdate') setAllowUpdate(next)
    else setDeleteAlert(next)
    try {
      const updated = await api.updateBookshelfFlags({ sourceId: item.sourceId, bookUrl: item.bookUrl, [field]: next })
      onUpdateInfo(updated)
    } catch (err) {
      if (field === 'allowUpdate') setAllowUpdate(!next)
      else setDeleteAlert(!next)
      toast.error(err instanceof Error ? err.message : t('shelf.flagUpdateFailed', '更新设置失败'))
    }
  }

  const topBook = async () => {
    setMenuOpen(false)
    try {
      const updated = await api.topBookshelfBook(item.sourceId, item.bookUrl)
      onUpdateInfo(updated)
      toast.success(t('shelf.pinDone', '已置顶'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.pinFailed', '置顶操作失败'))
    }
  }

  const syncRemoteBook = async () => {
    setMenuOpen(false)
    try {
      const res = await api.syncRemoteBook(item.sourceId, item.bookUrl)
      // 后端只在重新解析出章节时才返回 synced；没章节就把提示说清楚，不要假报成功。
      if (res.status !== 'synced' || res.chapters <= 0) {
        toast.warning(t('shelf.syncRemoteEmpty', '重新解析后仍没有章节'))
        return
      }
      onUpdateInfo({ ...item, totalChapters: res.chapters })
      toast.success(t('shelf.syncRemoteDoneCount', '同步完成，共 {{count}} 章', { count: res.chapters }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.syncRemoteFailed', '同步远程书籍失败'))
    }
  }

  const openSourceVariable = async () => {
    setMenuOpen(false)
    try {
      const res = await api.getSourceVariable(item.sourceId)
      setVariableEditor({ kind: 'source', value: res.variable ?? '' })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.sourceVariableFailed', '保存源变量失败'))
    }
  }

  const saveVariable = async (value: string) => {
    if (!variableEditor) return
    setSavingVariable(true)
    try {
      if (variableEditor.kind === 'source') {
        await api.saveSourceVariable(item.sourceId, value)
        toast.success(t('shelf.sourceVariableSaved', '源变量已保存'))
      } else {
        const updated = await api.updateBookshelfInfo({
          sourceId: item.sourceId,
          bookUrl: item.bookUrl,
          name: item.name,
          author: item.author,
          customVariable: value,
        })
        onUpdateInfo(updated)
        toast.success(t('shelf.bookVariableSaved', '书籍变量已更新'))
      }
      setVariableEditor(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.updateBookVariableFailed', '更新书籍变量失败'))
    } finally {
      setSavingVariable(false)
    }
  }

  const bookLogText = [
    `name: ${item.name}`,
    `sourceId: ${item.sourceId}`,
    `bookUrl: ${item.bookUrl}`,
    `tocUrl: ${item.tocUrl}`,
    `cacheState: ${item.cacheState}`,
    `cachedChapters: ${item.cachedChapters}/${item.totalChapters}`,
    `cacheError: ${item.cacheError || '-'}`,
    `chapterIndex: ${item.chapterIndex ?? '-'}`,
    `lastReadAt: ${item.lastReadAt}`,
    `groupName: ${item.groupName || '-'}`,
    `allowUpdate: ${item.allowUpdate ?? true}`,
    `deleteAlert: ${item.deleteAlert ?? true}`,
    `intro: ${item.intro ? 'cached' : '-'}`,
  ].join('\n')

  useEffect(() => {
    setAllowUpdate(item.allowUpdate ?? true)
    setDeleteAlert(item.deleteAlert ?? true)
  }, [item.allowUpdate, item.deleteAlert])

  useEffect(() => {
    const names = splitBookGroups(item.groupName)
    setPickedGroups(names)
  }, [item.groupName])

  const saveGroups = async () => {
    setSavingGroups(true)
    try {
      const updated = await api.updateBookGroup(item.sourceId, item.bookUrl, pickedGroups.length ? pickedGroups.join(',') : null)
      onUpdateInfo(updated)
      setGroupPickerOpen(false)
      toast.success(pickedGroups.length
        ? t('shelf.groupSaved', '分组已更新')
        : t('shelf.movedToUngrouped', '已移入「未分组」'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.updateGroupFailed', '更新分组失败'))
    } finally {
      setSavingGroups(false)
    }
  }
  const isCaching = item.cacheState === 'caching'
  const isReady = item.cacheState === 'ready'
  const isFailed = item.cacheState === 'failed'
  const percent = Math.min(100, Math.round((item.cachedChapters / Math.max(1, item.totalChapters || 1)) * 100))
  const readPercent = computeBookProgressPercent(item)
  const groupNames = splitBookGroups(item.groupName)
  const sourceLabel = formatSourceLabel(item.sourceId)
  const resolvedIntro = cleanIntroText(item.intro || readCachedIntro(item.sourceId, item.bookUrl) || '')
  const [vaultBusy, setVaultBusy] = useState(false)

  const toggleVault = async () => {
    setMenuOpen(false)
    setVaultBusy(true)
    try {
      const target = !item.inVault
      await api.setBooksVault([{ sourceId: item.sourceId, bookUrl: item.bookUrl }], target)
      onUpdateInfo({ ...item, inVault: target })
      toast.success(target ? t('shelf.movedToVault', '已移入隐私空间') : t('shelf.removedFromVault', '已移出隐私空间'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.vaultActionFailed', '隐私空间操作失败'))
    } finally {
      setVaultBusy(false)
    }
  }


  // 编辑 / 简介弹窗不能提前 return 掉详情页：它们必须作为详情页的兄弟节点挂载，
  // 这样遮罩是半透明的，后面的详情页仍然可见（与书架页其它二级弹窗一致）。
  // 严禁把 modal-backdrop 嵌在另一个 modal-backdrop 内部。
  return (
    <>
      <div className="book-detail-page" role="dialog" aria-modal="true" aria-label={t('shelf.bookManageWithTitle', '书籍管理: {{name}}', { name: item.name })}>
      <header className="book-detail-topbar">
        <button type="button" className="subtle-button book-detail-back-btn" onClick={onClose} aria-label={t('common.back', '返回')}>
          <Icon name="arrowLeft" />
          <span>{t('common.back', '返回')}</span>
        </button>
        <div className="book-detail-topbar-spacer" />
        <button type="button" className="subtle-button detail-icon-btn" onClick={() => void shareBook()} aria-label={t('common.copy', '复制链接')} title={t('common.copy', '复制链接')}>
          <Icon name="share" />
        </button>
        <button type="button" className="subtle-button detail-icon-btn" onClick={() => setMenuOpen(v => !v)} aria-label={t('shelf.bookManage', '更多操作')} title={t('shelf.bookManage', '更多操作')}>
          <Icon name="more" />
        </button>
      </header>

      <div className="book-detail-sheet" onClick={e => e.stopPropagation()}>
        <div className="book-detail-body">
          <section className="book-detail-hero">
            <div className="book-detail-cover">
              <BookCover coverKey={item.coverKey} coverUrl={item.coverUrl} name={item.name} fallbackClassName="cover-fallback" />
              <ShelfKindTag bookKind={item.bookKind} local={isLocalBook(item)} />
            </div>
            <div className="book-detail-hero-info">
              <h2>{item.name}</h2>
              <p>{item.author || t('common.unknownAuthor', '未知作者')}</p>
              <div className="book-detail-hero-meta-row">
                {groupNames.length > 0 && (
                  <span className="book-detail-group-pill">
                    <Icon name="bookmark" width={12} height={12} />
                    {groupNames.join('·')}
                  </span>
                )}
                {sourceLabel && <span className="book-detail-source-chip" title={item.sourceId}>{sourceLabel}</span>}
              </div>
            </div>
          </section>

          {sourceTags.length > 0 && (
            <div className="book-detail-chips">
              {sourceTags.map(tag => <span key={tag}>{tag}</span>)}
            </div>
          )}

          <div className="book-detail-quick-actions">
            {inShelf ? (
              <button type="button" className="book-quick-action" onClick={() => setRemoveConfirmOpen(true)}>
                <Icon name="check" />
                <span>{t('shelf.inShelf', '已在书架')}</span>
              </button>
            ) : (
              <button type="button" className="book-quick-action" onClick={() => void onAddToShelf()}>
                <Icon name="book" />
                <span>{t('shelf.addToShelf', '加入书架')}</span>
              </button>
            )}
            <button type="button" className="book-quick-action" onClick={() => setTocOpen(true)}>
              <Icon name="list" />
              <span>{t('reader.toc', '目录')}</span>
            </button>
            <button type="button" className="book-quick-action" onClick={() => setGroupPickerOpen(true)}>
              <Icon name="bookmark" />
              <span>{splitBookGroups(item.groupName).join('·') || t('search.scopeUngrouped', '未分组')}</span>
            </button>
            <button type="button" className="book-quick-action" onClick={onSwitchSource}>
              <Icon name="refresh" />
              <span>{t('source.switchSourceTitle', '切换书源')}</span>
            </button>
          </div>

          <div className="book-detail-progress">
            <div className="book-detail-progress-main">
              {item.chapterIndex === undefined
                ? t('shelf.justAdded', '刚加入书架')
                : t('shelf.readingProgress', '读至：{{chapter}}', {
                    chapter: item.chapterTitle || t('shelf.chapterAt', '第 {{count}} 章', { count: item.chapterIndex + 1 }),
                  })}
            </div>
            <div className="book-detail-progress-track" role="progressbar" aria-valuenow={readPercent} aria-valuemin={0} aria-valuemax={100}>
              <div className="book-detail-progress-fill" style={{ width: `${readPercent}%` }} />
            </div>
            <div className="book-detail-progress-sub">
              {[
                item.completed ? t('shelf.statusCompleted', '已读完') : t('shelf.readingPercent', '已读 {{percent}}%', { percent: readPercent }),
                t('reader.totalChapters', { count: item.totalChapters || item.cachedChapters }),
                item.cachedChapters > 0 ? t('shelf.chaptersCached', { count: item.cachedChapters }) : null,
              ].filter(Boolean).join(' · ')}
            </div>
          </div>

          <div className="book-detail-intro">
            {resolvedIntro
              ? <p>{resolvedIntro}</p>
              : detailsLoading
                ? <p className="book-detail-intro-skeleton" aria-busy="true">{t('common.loading', '加载中…')}</p>
                : <p className="book-detail-intro-empty">{t('shelf.bookIntroEmpty', '这本书没有简介')}</p>}
            <button
              type="button"
              className="book-detail-intro-more"
              onClick={() => setIntroOpen(true)}
            >
              <span>{t('shelf.bookIntro', '查看完整简介')}</span>
              <Icon name="arrowRight" />
            </button>
          </div>

          <section className="book-detail-secondary-actions" aria-label={t('shelf.moreActions', '更多操作')}>
            <div className="manage-sheet-actions">
              <button className="manage-action-row" type="button" onClick={() => setEditingInfo(true)}>
                <div className="action-icon"><Icon name="edit" /></div>
                <div className="action-text">
                  <strong>{t('shelf.editBookInfo', '编辑书籍信息')}</strong>
                  <small>{t('shelf.editBookInfoDesc', '修改书名、作者或更换封面')}</small>
                </div>
                <Icon name="arrowRight" />
              </button>

              <button className="manage-action-row" type="button" onClick={openBookVariable}>
                <div className="action-icon"><Icon name="sliders" /></div>
                <div className="action-text">
                  <strong>{t('shelf.menuBookVariable', '设置书籍变量')}</strong>
                  <small>{t('shelf.bookVariableEditorHint', '这里填写书籍变量 custom，书源 JS 通过 book.getVariable("custom") 读取')}</small>
                </div>
                <Icon name="arrowRight" />
              </button>

              {!isLocalBook(item) && (
                isCaching ? (
                  <div className="manage-cache-box">
                    <div className="manage-cache-info-row">
                      <div className="action-icon"><Icon name="download" /></div>
                      <div className="action-text">
                        <strong>{t('shelf.cachingAll', '正在离线缓存全本')}</strong>
                        <small>{percent}% ({item.cachedChapters} / {item.totalChapters || '?'}) {t('reader.cacheCustomUnit', '章')}</small>
                      </div>
                      <button type="button" className="subtle-button cancel-cache-link" onClick={onCancelCache}>{t('shelf.cancelCacheLink', '取消缓存')}</button>
                    </div>
                    <div className="manage-cache-bar-track">
                      <div className="manage-cache-bar-fill" style={{ width: `${percent}%` }} />
                    </div>
                  </div>
                ) : (
                  <button className="manage-action-row" type="button" onClick={() => onCache()}>
                    <div className="action-icon"><Icon name="download" /></div>
                    <div className="action-text">
                      <strong>{isReady ? t('shelf.recacheOrVerify', '重新缓存 / 校验全本') : isFailed ? t('shelf.retryCache', '重试离线缓存') : t('shelf.cacheAllTitle', '离线缓存全本')}</strong>
                      <small>{isReady ? t('shelf.cacheAllDescReady', '已离线缓存 {{count}} 章 ✓', { count: item.cachedChapters }) : isFailed ? (item.cacheError || t('shelf.cacheAllDescFailed', '部分章节未缓存，点击重试')) : t('shelf.cacheAllDescIdle', '预先下载全书正文以供离线阅读')}</small>
                    </div>
                    <Icon name="arrowRight" />
                  </button>
                )
              )}

              <button
                className={`manage-action-row ${recleaning ? 'is-loading' : ''}`}
                type="button"
                disabled={recleaning}
                aria-busy={recleaning}
                onClick={async () => {
                  setRecleaning(true)
                  try {
                    const res = await api.recleanBookCache(item.sourceId, item.bookUrl)
                    if (res.recleanedChapters > 0) {
                      toast.success(t('shelf.recleanSuccess', '《{{name}}》重新清洗完成，共处理 {{count}} 章', { name: item.name, count: res.recleanedChapters }))
                    } else {
                      toast.info(t('shelf.recleanNoChapters', '《{{name}}》暂无已缓存章节', { name: item.name }))
                    }
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : t('shelf.recleanFailed', '重新清洗失败'))
                  } finally {
                    setRecleaning(false)
                  }
                }}
              >
                <div className="action-icon"><Icon name="sliders" /></div>
                <div className="action-text">
                  <strong>{recleaning ? t('shelf.recleaningDesc', '正在重新清洗正文...') : t('shelf.recleanRules', '重新应用净化规则')}</strong>
                  <small>{t('shelf.recleanRulesDesc', '基于原文副本重新运行当前启用的替换规则')}</small>
                </div>
                {recleaning ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
              </button>

              {isLocalBook(item) && (
                <button
                  className={`manage-action-row ${reparsing ? 'is-loading' : ''}`}
                  type="button"
                  disabled={reparsing}
                  aria-busy={reparsing}
                  onClick={async () => {
                    setReparsing(true)
                    try {
                      const res = await api.reparseLocalBooks({ sourceId: item.sourceId, bookUrl: item.bookUrl })
                      if (res.reparsed > 0) {
                        toast.success(t('shelf.reparseLocalSuccess', '《{{name}}》已重新解析，共 {{count}} 章', { name: item.name, count: res.chapters }))
                        onUpdateInfo(item)
                      } else {
                        toast.info(res.items[0]?.error ?? t('shelf.reparseLocalSkipped', '《{{name}}》无需重新解析', { name: item.name }))
                      }
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : t('shelf.reparseLocalFailed', '重新解析失败'))
                    } finally {
                      setReparsing(false)
                    }
                  }}
                >
                  <div className="action-icon"><Icon name="refresh" /></div>
                  <div className="action-text">
                    <strong>{reparsing ? t('shelf.reparsingDesc', '正在重新解析本地文件...') : t('shelf.reparseLocalRules', '重新解析本地文件')}</strong>
                    <small>{t('shelf.reparseLocalRulesDesc', '按留存的 TXT / EPUB 原文件重建目录与正文，阅读进度保留')}</small>
                  </div>
                  {reparsing ? <ButtonSpinner size={14} /> : <Icon name="arrowRight" />}
                </button>
              )}

              <button className="manage-action-row" type="button" onClick={onToggleCompleted}>
                <div className="action-icon"><Icon name="check" /></div>
                <div className="action-text">
                  <strong>{item.completed ? t('shelf.markAsReading', '恢复为正在阅读') : t('shelf.markAsCompleted', '标记为已读完')}</strong>
                  <small>{item.completed ? t('shelf.markAsReadingDesc', '状态恢复为正在阅读') : t('shelf.markAsCompletedDesc', '状态标记为已读完')}</small>
                </div>
                <Icon name="arrowRight" />
              </button>

              {!isLocalBook(item) && (
                <button className="manage-action-row danger" type="button" onClick={() => onClearCache()}>
                  <div className="action-icon"><Icon name="trash" /></div>
                  <div className="action-text">
                    <strong>{t('shelf.clearCache', '清除缓存')}</strong>
                    <small>{t('shelf.clearCacheDesc', '清除本书已下载的图片、音频与正文缓存（含本机离线）')}</small>
                  </div>
                  <Icon name="arrowRight" />
                </button>
              )}

              <button className="manage-action-row danger" type="button" onClick={() => setRemoveConfirmOpen(true)}>
                <div className="action-icon"><Icon name="close" /></div>
                <div className="action-text">
                  <strong>{t('shelf.removeFromShelf', '移出书架')}</strong>
                  <small>{t('shelf.removeFromShelfDesc', '清除阅读进度与离线缓存')}</small>
                </div>
                <Icon name="arrowRight" />
              </button>
            </div>
          </section>
        </div>

        <button type="button" className="book-detail-fab" onClick={onRead}>
          <Icon name="book" />
          <span>{t('shelf.continueReading', '继续阅读')}</span>
        </button>

        {menuOpen && (
          <div className="book-detail-menu-backdrop" onClick={() => setMenuOpen(false)}>
            <aside className="book-detail-menu-panel" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.bookManage', '书籍管理')}>
              <nav className="book-detail-menu-list" aria-label={t('shelf.menuAria', '书籍操作菜单')}>
                <button type="button" className="book-detail-menu-item" onClick={() => void syncRemoteBook()}><span>{t('shelf.menuReSync', '重新同步远程书籍')}</span></button>
                <button type="button" className="book-detail-menu-item" disabled={refreshingDetails} onClick={() => void refreshDetails()}><span>{t('common.refresh', '刷新')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void openLogin()}><span>{t('source.loginButton', '登录')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void topBook()}><span>{t('shelf.menuPin', '置顶')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void openSourceVariable()}><span>{t('shelf.menuSourceVariable', '设置源变量')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={openBookVariable}><span>{t('shelf.menuBookVariable', '设置书籍变量')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void copyText(item.bookUrl)}><span>{t('shelf.menuCopyBookUrl', '拷贝书籍 URL')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => void copyText(item.tocUrl)}><span>{t('shelf.menuCopyTocUrl', '拷贝目录 URL')}</span></button>
                <button type="button" className="book-detail-menu-item" role="checkbox" aria-checked={allowUpdate} onClick={() => void toggleShelfFlag('allowUpdate', !allowUpdate)}><span>{t('shelf.menuAllowUpdate', '允许更新')}</span><span className={`book-detail-menu-check${allowUpdate ? ' on' : ''}`} /></button>
                <button type="button" className="book-detail-menu-item" role="checkbox" aria-checked={deleteAlert} onClick={() => void toggleShelfFlag('deleteAlert', !deleteAlert)}><span>{t('shelf.menuDeleteAlert', '删除提醒')}</span><span className={`book-detail-menu-check${deleteAlert ? ' on' : ''}`} /></button>
                {inShelf && (
                  <button type="button" className="book-detail-menu-item" disabled={vaultBusy} onClick={() => void toggleVault()}>
                    <span>{item.inVault ? t('shelf.removeFromVault', '移出隐私空间') : t('shelf.moveToVault', '移入隐私空间')}</span>
                  </button>
                )}
                <button type="button" className="book-detail-menu-item" onClick={() => { setMenuOpen(false); setClearOpen(true) }}><span>{t('shelf.menuClearCache', '清理缓存')}</span></button>
                <button type="button" className="book-detail-menu-item" onClick={() => { setMenuOpen(false); setLogOpen(true) }}><span>{t('shelf.menuLog', '日志')}</span></button>
              </nav>
            </aside>
          </div>
        )}

        {groupPickerOpen && (
          <div className="book-detail-menu-backdrop" onClick={() => {
            setPickedGroups(splitBookGroups(item.groupName))
            setGroupPickerOpen(false)
          }}>
            <div className="book-detail-group-dialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.group', '所属分组')}>
              <div className="manage-group-list">
                <label className="manage-group-option">
                  <input
                    type="checkbox"
                    checked={pickedGroups.length === 0}
                    onChange={() => setPickedGroups([])}
                  />
                  <span>{t('search.scopeUngrouped', '未分组')}</span>
                </label>
                {groups.map(group => {
                  const checked = pickedGroups.includes(group.name)
                  return (
                    <label key={group.id} className="manage-group-option">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setPickedGroups(prev => checked
                          ? prev.filter(name => name !== group.name)
                          : [...prev, group.name])}
                      />
                      <span>{group.name}</span>
                    </label>
                  )
                })}
              </div>
              <div className="book-detail-group-actions">
                <button
                  type="button"
                  className="subtle-button"
                  onClick={() => {
                    setPickedGroups(splitBookGroups(item.groupName))
                    setGroupPickerOpen(false)
                  }}
                >
                  {t('common.cancel', '取消')}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={savingGroups}
                  onClick={() => void saveGroups()}
                >
                  {savingGroups ? t('common.saving', '保存中…') : t('common.confirm', '确认')}
                </button>
              </div>
            </div>
          </div>
        )}

        {removeConfirmOpen && (
          <RemoveBookConfirmModal
            itemName={item.name}
            theme={theme}
            onClose={() => setRemoveConfirmOpen(false)}
            onConfirm={() => {
              setRemoveConfirmOpen(false)
              onRemove()
            }}
          />
        )}

        {tocOpen && (
          <BookTocModal
            item={item}
            theme={theme}
            onClose={() => setTocOpen(false)}
            onPick={chapter => {
              setTocOpen(false)
              onOpenChapter(chapter)
            }}
          />
        )}

        {variableEditor && (
          <VariableEditorModal
            theme={theme}
            title={variableEditor.kind === 'source' ? t('shelf.menuSourceVariable', '设置源变量') : t('shelf.menuBookVariable', '设置书籍变量')}
            hint={variableEditor.kind === 'source'
              ? t('shelf.sourceVariableEditorHint', '源变量以 JSON 文本保存，书源 JS 可通过 source.getVariable() 读取')
              : t('shelf.bookVariableEditorHint', '这里填写书籍变量 custom，书源 JS 通过 book.getVariable("custom") 读取') }
            value={variableEditor.value}
            busy={savingVariable}
            onClose={() => { if (!savingVariable) setVariableEditor(null) }}
            onSave={value => void saveVariable(value)}
          />
        )}

        {clearOpen && (
          <ClearCacheScopeModal
            item={item}
            theme={theme}
            busy={clearingCache}
            busyScope={clearingScope}
            onClose={() => setClearOpen(false)}
            onPick={scope => {
              void Promise.resolve(onPickClearCache(scope)).then(() => setClearOpen(false))
            }}
          />
        )}

        {logOpen && (
          <div className="book-detail-menu-backdrop" onClick={() => setLogOpen(false)}>
            <div className="book-detail-group-dialog book-detail-log-dialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.menuLog', '日志')}>
              <div className="book-detail-log-head">
                <strong>{t('shelf.menuLog', '日志')}</strong>
                <button type="button" className="subtle-button close-btn" onClick={() => setLogOpen(false)} aria-label={t('common.close', '关闭')}>
                  <Icon name="close" />
                </button>
              </div>
              <pre className="book-detail-log-body">{bookLogText}</pre>
            </div>
          </div>
        )}

        {loginSource && (
          <SourceLoginModal
            sourceId={loginSource.id}
            sourceName={loginSource.name}
            onClose={() => setLoginSource(null)}
            onToast={(msg, type) => {
              if (type === 'error') toast.error(msg)
              else if (type === 'success') toast.success(msg)
              else toast.info(msg)
            }}
          />
        )}
      </div>
    </div>
    {introOpen && (
      <BookIntroModal
        item={item}
        theme={theme}
        onClose={() => setIntroOpen(false)}
        onIntroUpdated={intro => onUpdateInfo({ ...item, intro: intro ?? undefined })}
      />
    )}
    {editingInfo && (
      <BookInfoEditModal
        item={item}
        groups={groups}
        theme={theme}
        onSaved={updated => {
          onUpdateInfo(updated)
          setEditingInfo(false)
        }}
        onClose={() => setEditingInfo(false)}
      />
    )}
    </>
  )
}

/**
 * First-class `#detail` route component.
 * Renders directly from `App.tsx` without any `.shelf-page.detail-mode` CSS hiding hack.
 */
export function BookDetailPage({
  theme,
  onBack,
  onOpen,
}: {
  theme: ReaderTheme
  onBack: () => void
  onOpen: (item: BookshelfItem, jump?: BookmarkJumpTarget) => void
}) {
  const { t } = useTranslation()
  const [items, setItems] = useState<BookshelfItem[]>([])
  const [groups, setGroups] = useState<BookGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [shelfModal, dispatchShelfModal] = useReducer(shelfModalReducer, SHELF_MODAL_SHELF)
  const [switchingItem, setSwitchingItem] = useState<BookshelfItem | null>(null)
  const [clearingCache, setClearingCache] = useState(false)
  const [clearingScope, setClearingScope] = useState<ClearCacheScope | null>(null)
  const pollGraceRef = useRef(0)
  const previousStateRef = useRef<Map<string, string>>(new Map())

  const load = useCallback(async () => {
    try {
      const [list, groupList] = await Promise.all([
        api.bookshelf(),
        api.bookGroups(),
      ])
      list.forEach(curr => {
        const key = `${curr.sourceId}\u0000${curr.bookUrl}`
        const prevState = previousStateRef.current.get(key)
        if (prevState === 'caching' && curr.cacheState === 'ready') {
          toast.success(t('shelf.allCachedDone', '《{{name}}》全本离线缓存完成（共 {{count}} 章）', { name: curr.name, count: curr.cachedChapters }))
        }
        previousStateRef.current.set(key, curr.cacheState)
      })
      setItems(list)
      setGroups(groupList)
      const target = readDetailTarget()
      const matched = target
        ? list.find(i => i.sourceId === target.sourceId && i.bookUrl === target.bookUrl)
        : undefined
      if (matched) {
        dispatchShelfModal({ type: 'openManage', item: matched })
      }
    } catch {
      // Keep existing state on transient errors
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (loading) return
    if (shelfModal.layer !== 'shelf') return
    const target = readDetailTarget()
    const matched = target
      ? items.find(i => i.sourceId === target.sourceId && i.bookUrl === target.bookUrl)
      : undefined
    if (matched) {
      dispatchShelfModal({ type: 'openManage', item: matched })
    } else {
      onBack()
    }
  }, [loading, items, shelfModal.layer, onBack])

  useEffect(() => {
    dispatchShelfModal({ type: 'syncSnapshot', items })
  }, [items])

  const activeItem = shelfModal.layer === 'manage' || shelfModal.layer === 'clearCacheScope'
    ? shelfModal.item
    : null
  const isCaching = activeItem?.cacheState === 'caching'
  const cachingRef = useRef(isCaching)
  cachingRef.current = isCaching

  useEffect(() => {
    if (!isCaching && Date.now() > pollGraceRef.current) return
    const timer = window.setInterval(() => {
      if (!cachingRef.current && Date.now() > pollGraceRef.current) {
        window.clearInterval(timer)
        return
      }
      void load()
    }, 1200)
    return () => window.clearInterval(timer)
  }, [isCaching, load])

  const cache = async (item: BookshelfItem) => {
    try {
      await api.cacheBookshelfBook(item.sourceId, item.bookUrl)
      pollGraceRef.current = Date.now() + CACHE_POLL_GRACE_MS
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? { ...value, cacheState: 'caching', cacheError: undefined } : value))
      previousStateRef.current.set(`${item.sourceId}\u0000${item.bookUrl}`, 'caching')
      toast.info(t('shelf.addedToCacheQueue', '已加入离线缓存队列，正在下载《{{name}}》...', { name: item.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.cannotStartCache', '无法开始缓存'))
    }
  }

  const cancelCache = async (item: BookshelfItem) => {
    try {
      await api.cancelBookCache(item.sourceId, item.bookUrl)
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? { ...value, cacheState: 'failed', cacheError: t('shelf.cacheErrorCancelled', '已取消缓存') } : value))
      previousStateRef.current.set(`${item.sourceId}\u0000${item.bookUrl}`, 'failed')
      toast.info(t('shelf.cacheCancelled', '已取消《{{name}}》的离线缓存', { name: item.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.cancelCacheFailed', '取消缓存失败'))
    }
  }

  const clearCache = async (item: BookshelfItem, scope: ClearCacheScope) => {
    setClearingCache(true)
    setClearingScope(scope)
    const failedParts: string[] = []
    try {
      for (const step of stepsForScope(scope)) {
        try {
          if (step === 'images') {
            await api.clearImageCache(item.sourceId, item.bookUrl)
          } else if (step === 'audio') {
            await api.clearAudioCache(item.sourceId, item.bookUrl)
          } else if (step === 'content') {
            await api.clearBookCacheData(item.sourceId, item.bookUrl)
          } else {
            await clearOfflineBook(item.sourceId, item.bookUrl)
          }
        } catch {
          failedParts.push(
            step === 'images' ? t('shelf.clearCachePartImages', '图片缓存')
              : step === 'audio' ? t('shelf.clearCachePartAudio', '音频缓存')
                : step === 'content' ? t('shelf.clearCachePartContent', '正文缓存')
                  : t('shelf.clearCachePartLocal', '本机离线正文'),
          )
        }
      }
    } finally {
      setClearingCache(false)
      setClearingScope(null)
      dispatchShelfModal({ type: 'closeClearCacheScope' })
    }
    if (failedParts.length === 0) {
      toast.success(t('shelf.clearCacheSuccess', '《{{name}}》缓存已清除', { name: item.name }))
    } else {
      toast.warning(t('shelf.clearCachePartial', '《{{name}}》部分缓存未清除：{{parts}}，可稍后重试', { name: item.name, parts: failedParts.join('、') }))
    }
    void load()
  }

  const setCompleted = async (item: BookshelfItem, completed: boolean) => {
    try {
      const updated = await api.setBookshelfCompleted(item.sourceId, item.bookUrl, completed)
      setItems(values => values.map(value => value.sourceId === item.sourceId && value.bookUrl === item.bookUrl ? updated : value))
      dispatchShelfModal({ type: 'updateItem', item: updated })
      toast.success(completed ? t('shelf.updateReadingStatusSuccess', '已将《{{name}}》标记为已读完', { name: item.name }) : t('shelf.updateReadingStatusResume', '已将《{{name}}》恢复为正在阅读', { name: item.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.updateReadingStatusFailed', '更新阅读状态失败'))
    }
  }

  const addBack = async (item: BookshelfItem) => {
    try {
      const added = await api.addToBookshelf({
        sourceId: item.sourceId,
        bookUrl: item.bookUrl,
        name: item.name,
        author: item.author,
        tocUrl: item.tocUrl,
        coverUrl: item.coverUrl,
        alternateSources: item.alternateSources,
        groupName: item.groupName,
        bookKind: item.bookKind,
        intro: item.intro,
      })
      dispatchShelfModal({ type: 'updateItem', item: added })
      await load()
      toast.success(t('shelf.addedToShelfToast', { name: item.name, defaultValue: `《${item.name}》已加入书架` }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.toggleShelfFailed', { defaultValue: '操作书架失败' }))
    }
  }

  const remove = async (item: BookshelfItem) => {
    try {
      await api.removeFromBookshelf(item.sourceId, item.bookUrl)
      setItems(values => values.filter(value => value.sourceId !== item.sourceId || value.bookUrl !== item.bookUrl))
      toast.info(t('shelf.bookRemoved', '《{{name}}》已移出书架', { name: item.name }))
      void load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('shelf.removeFailed', '移出失败'))
    }
  }

  const handleSwitchShelfSource = async (chosen: { result: { sourceId: string; bookUrl: string; kind?: string }; chapters: Chapter[]; targetChapterIndex: number }) => {
    if (!switchingItem) return
    const details = await api.details(chosen.result.sourceId, chosen.result.bookUrl)
    const fallbackCover = details.coverUrl?.trim() ||
      switchingItem.alternateSources?.find(s => s.coverUrl?.trim())?.coverUrl?.trim()

    const switched = await api.switchBookshelfSource({
      oldSourceId: switchingItem.sourceId,
      oldBookUrl: switchingItem.bookUrl,
      book: {
        sourceId: details.sourceId,
        bookUrl: chosen.result.bookUrl,
        name: details.name?.trim() || switchingItem.name,
        author: details.author?.trim() || switchingItem.author,
        tocUrl: details.tocUrl,
        coverUrl: fallbackCover || undefined,
        groupName: switchingItem.groupName,
        sourceKind: chosen.result.kind,
      },
      alternateSources: switchingItem.alternateSources,
    })
    setSwitchingItem(null)
    try {
      sessionStorage.setItem('legado-shelf-detail-target-v1', JSON.stringify({ sourceId: switched.sourceId, bookUrl: switched.bookUrl }))
    } catch {
      // Ignore storage errors
    }
    dispatchShelfModal({ type: 'updateItem', item: switched })
    await load()
  }

  const managingItem = shelfModal.layer === 'manage' ? shelfModal.item : null
  const clearingCacheItem = shelfModal.layer === 'clearCacheScope' ? shelfModal.item : null

  return (
    <main className="book-detail-route">
      {loading && !activeItem && (
        <div className="book-detail-route__loading">{t('common.loading', '加载中...')}</div>
      )}

      {managingItem && (
        <BookManageModal
          item={managingItem}
          groups={groups}
          onClose={onBack}
          theme={theme}
          clearingCache={clearingCache}
          clearingScope={clearingScope}
          onPickClearCache={scope => clearCache(managingItem, scope)}
          onRead={() => onOpen(managingItem)}
          onOpenChapter={chapter => onOpen(managingItem, { chapterIndex: chapter.index, chapterPos: 0, chapterName: chapter.title })}
          onSwitchSource={() => setSwitchingItem(managingItem)}
          onCache={() => {
            void cache(managingItem)
            dispatchShelfModal({ type: 'updateItem', item: { ...managingItem, cacheState: 'caching' } })
          }}
          onCancelCache={() => {
            void cancelCache(managingItem)
            dispatchShelfModal({ type: 'updateItem', item: { ...managingItem, cacheState: 'failed', cacheError: t('shelf.cacheErrorCancelled', '已取消缓存') } })
          }}
          onToggleCompleted={() => void setCompleted(managingItem, !managingItem.completed)}
          onUpdateInfo={updated => {
            setItems(values => values.map(v => v.sourceId === updated.sourceId && v.bookUrl === updated.bookUrl ? updated : v))
            dispatchShelfModal({ type: 'updateItem', item: updated })
            void load()
          }}
          onClearCache={() => dispatchShelfModal({ type: 'openClearCacheScope' })}
          onRemove={() => void remove(managingItem)}
          inShelf={items.some(item => item.sourceId === managingItem.sourceId && item.bookUrl === managingItem.bookUrl)}
          onAddToShelf={() => void addBack(managingItem)}
        />
      )}

      {clearingCacheItem && (
        <ClearCacheScopeModal
          item={clearingCacheItem}
          theme={theme}
          busy={clearingCache}
          busyScope={clearingScope}
          onClose={() => dispatchShelfModal({ type: 'closeClearCacheScope' })}
          onPick={scope => void clearCache(clearingCacheItem, scope)}
        />
      )}

      {switchingItem && (
        <SourceSwitchModal
          bookName={switchingItem.name}
          author={switchingItem.author}
          currentSourceId={switchingItem.sourceId}
          currentBookUrl={switchingItem.bookUrl}
          currentChapterIndex={switchingItem.chapterIndex}
          knownAlternateSources={switchingItem.alternateSources}
          onSwitch={handleSwitchShelfSource}
          onClose={() => setSwitchingItem(null)}
        />
      )}
    </main>
  )
}



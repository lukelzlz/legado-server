import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ALL_NAV_PAGE_IDS,
  BOTTOM_NAV_CHANGED_EVENT,
  DEFAULT_PINNED_TABS,
  MAX_PINNED_TABS,
  MIN_PINNED_TABS,
  getBottomNavItems,
  loadBottomNavConfig,
  normalizeBottomNavPinned,
  resetBottomNavConfig,
  saveBottomNavConfig,
  type NavPageId,
} from '../../app/bottomNavConfig'
import { Icon, type IconName } from '../../icons'
import { Button } from '../../ui/Button'

interface PageMeta {
  icon: IconName
  labelKey: string
  fallback: string
}

export const NAV_PAGE_META: Record<NavPageId, PageMeta> = {
  shelf: { icon: 'book', labelKey: 'header.shelf', fallback: '书架' },
  library: { icon: 'search', labelKey: 'header.library', fallback: '书库' },
  explore: { icon: 'compass', labelKey: 'header.explore', fallback: '发现' },
  bookmarks: { icon: 'bookmark', labelKey: 'header.bookmarks', fallback: '书签' },
  sources: { icon: 'grid', labelKey: 'header.sources', fallback: '书源' },
  subscriptions: { icon: 'list', labelKey: 'header.subscriptions', fallback: '订阅' },
  rules: { icon: 'sliders', labelKey: 'header.rules', fallback: '规则' },
  webdav: { icon: 'settings', labelKey: 'header.settings', fallback: '数据与设置' },
}

/** Pure helper: toggles a page in/out of pinned tabs while enforcing 1..5 pinned (2..6 total). */
export function toggleBottomNavPage(current: readonly NavPageId[], pageId: NavPageId): NavPageId[] {
  const normalized = normalizeBottomNavPinned(current)
  const idx = normalized.indexOf(pageId)
  if (idx >= 0) {
    if (normalized.length <= MIN_PINNED_TABS) return normalized
    return normalized.filter(id => id !== pageId)
  }
  if (normalized.length >= MAX_PINNED_TABS) return normalized
  return [...normalized, pageId]
}

/** Pure helper: moves a pinned page one position left (-1) or right (+1). */
export function moveBottomNavPage(
  current: readonly NavPageId[],
  pageId: NavPageId,
  delta: -1 | 1,
): NavPageId[] {
  const normalized = normalizeBottomNavPinned(current)
  const idx = normalized.indexOf(pageId)
  if (idx < 0) return normalized
  const target = idx + delta
  if (target < 0 || target >= normalized.length) return normalized
  const next = [...normalized]
  const [moved] = next.splice(idx, 1)
  next.splice(target, 0, moved)
  return next
}

export function isDefaultBottomNav(pinned: readonly NavPageId[]): boolean {
  const norm = normalizeBottomNavPinned(pinned)
  if (norm.length !== DEFAULT_PINNED_TABS.length) return false
  return norm.every((id, i) => id === DEFAULT_PINNED_TABS[i])
}

export interface BottomNavConfiguratorProps {
  initialPinned?: readonly NavPageId[]
  onChange?: (next: NavPageId[]) => void
}

export function BottomNavConfigurator({ initialPinned, onChange }: BottomNavConfiguratorProps) {
  const { t } = useTranslation()
  const [pinned, setPinned] = useState<NavPageId[]>(() =>
    initialPinned ? normalizeBottomNavPinned(initialPinned) : loadBottomNavConfig(),
  )

  useEffect(() => {
    if (initialPinned) {
      setPinned(normalizeBottomNavPinned(initialPinned))
      return
    }
    if (typeof window === 'undefined') return
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<NavPageId[]>).detail
      setPinned(Array.isArray(detail) ? normalizeBottomNavPinned(detail) : loadBottomNavConfig())
    }
    window.addEventListener(BOTTOM_NAV_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(BOTTOM_NAV_CHANGED_EVENT, onChanged)
  }, [initialPinned])

  const commit = (next: NavPageId[]) => {
    const saved = saveBottomNavConfig(next)
    setPinned(saved)
    onChange?.(saved)
  }

  const handleToggle = (pageId: NavPageId) => {
    const next = toggleBottomNavPage(pinned, pageId)
    if (next !== pinned) commit(next)
  }

  const handleMove = (pageId: NavPageId, delta: -1 | 1) => {
    const next = moveBottomNavPage(pinned, pageId, delta)
    if (next !== pinned) commit(next)
  }

  const handleReset = () => {
    const defaults = resetBottomNavConfig()
    setPinned(defaults)
    onChange?.(defaults)
  }

  const previewItems = getBottomNavItems(pinned)
  const totalTabs = previewItems.length
  const atMin = pinned.length <= MIN_PINNED_TABS
  const atMax = pinned.length >= MAX_PINNED_TABS
  const pinnedSet = new Set(pinned)
  const isDefault = isDefaultBottomNav(pinned)

  return (
    <div className="bnav-config" data-testid="bottom-nav-configurator">
      <div className="bnav-config__header">
        <div>
          <h3 className="settings-card__title">
            <Icon name="columns" />
            <span>{t('bottomNav.title', '底部导航栏')}</span>
          </h3>
          <p className="settings-card__desc">
            {t('bottomNav.desc', '自定义移动端底部显示的入口数量（2–6 项，含固定的“更多”入口）。')}
          </p>
        </div>
        <div className="bnav-config__meta">
          <span className="bnav-config__badge" data-testid="bottom-nav-count">
            {t('bottomNav.tabCount', { count: totalTabs, defaultValue: `当前 ${totalTabs} / 6 项` })}
          </span>
          <span className="settings-meta-note">
            {t('bottomNav.pinnedCount', { count: pinned.length, defaultValue: `已固定 ${pinned.length} / 5 个页面` })}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleReset}
            disabled={isDefault}
            leftIcon={<Icon name="refresh" />}
          >
            {t('bottomNav.reset', '恢复默认')}
          </Button>
        </div>
      </div>

      {/* Live visual preview of the mobile bottom bar */}
      <div className="bnav-preview-wrap">
        <span className="bnav-preview-label">{t('bottomNav.previewLabel', '移动端底部栏预览')}</span>
        <div className="bnav-preview-bar" role="group" aria-label={t('bottomNav.previewLabel', '移动端底部栏预览')}>
          {previewItems.map((itemId, index) => {
            if (itemId === 'more') {
              return (
                <div key="more" className="bnav-preview-item is-more">
                  <Icon name="more" />
                  <span>{t('common.more', '更多')}</span>
                </div>
              )
            }
            const meta = NAV_PAGE_META[itemId]
            return (
              <div key={itemId} className={`bnav-preview-item ${index === 0 ? 'is-first' : ''}`}>
                <Icon name={meta.icon} />
                <span>{t(meta.labelKey, meta.fallback)}</span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Pinned pages order controls */}
      <div className="bnav-list-group">
        <span className="bnav-list-label">{t('bottomNav.pinnedLabel', '已固定入口')}</span>
        <div className="bnav-pinned-list">
          {pinned.map((pageId, idx) => {
            const meta = NAV_PAGE_META[pageId]
            const label = t(meta.labelKey, meta.fallback)
            return (
              <div key={pageId} className="bnav-pinned-pill" data-page-id={pageId}>
                <Icon name={meta.icon} />
                <span>{label}</span>
                <div className="bnav-pill-actions">
                  <button
                    type="button"
                    className="bnav-pill-btn"
                    disabled={idx === 0}
                    onClick={() => handleMove(pageId, -1)}
                    title={t('bottomNav.moveLeft', '左移')}
                    aria-label={`${label} ${t('bottomNav.moveLeft', '左移')}`}
                  >
                    <Icon name="chevronLeft" />
                  </button>
                  <button
                    type="button"
                    className="bnav-pill-btn"
                    disabled={idx === pinned.length - 1}
                    onClick={() => handleMove(pageId, 1)}
                    title={t('bottomNav.moveRight', '右移')}
                    aria-label={`${label} ${t('bottomNav.moveRight', '右移')}`}
                  >
                    <Icon name="chevronRight" />
                  </button>
                  <button
                    type="button"
                    className="bnav-pill-btn"
                    disabled={atMin}
                    onClick={() => handleToggle(pageId)}
                    title={t('bottomNav.toggleOff', '移至更多')}
                    aria-label={`${label} ${t('bottomNav.toggleOff', '移至更多')}`}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              </div>
            )
          })}
          <div className="bnav-pinned-pill is-more-fixed">
            <Icon name="more" />
            <span>{t('bottomNav.moreFixed', '更多（固定）')}</span>
          </div>
        </div>
      </div>

      {/* All 8 top-level pages toggle grid */}
      <div className="bnav-list-group">
        <span className="bnav-list-label">{t('bottomNav.availableLabel', '可添加入口')}</span>
        <div className="bnav-available-grid">
          {ALL_NAV_PAGE_IDS.map(pageId => {
            const meta = NAV_PAGE_META[pageId]
            const label = t(meta.labelKey, meta.fallback)
            const isPinned = pinnedSet.has(pageId)
            const disabled = isPinned ? atMin : atMax
            return (
              <button
                key={pageId}
                type="button"
                className={`bnav-available-btn ${isPinned ? 'is-pinned' : ''}`}
                aria-pressed={isPinned}
                disabled={disabled}
                onClick={() => handleToggle(pageId)}
                title={isPinned ? t('bottomNav.toggleOff', '移至更多') : t('bottomNav.toggleOn', '固定到栏')}
              >
                <Icon name={isPinned ? 'check' : meta.icon} />
                <span>{label}</span>
              </button>
            )
          })}
        </div>
      </div>

      <p className="bnav-config__hint">
        {atMin
          ? t('bottomNav.minHint', '至少保留 1 个固定入口（共 2 项）。')
          : atMax
            ? t('bottomNav.maxHint', '最多可固定 5 个入口（共 6 项）。')
            : t('bottomNav.moreSlotDesc', '未固定的页面会自动收纳在「更多」中，确保任何入口都不会丢失。')}
      </p>
    </div>
  )
}

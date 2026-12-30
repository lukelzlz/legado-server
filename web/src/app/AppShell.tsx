import React, { useEffect, useState } from 'react'
import { APP_THEMES, type AppPage, type AppTheme } from '../AppHeader'
import { Icon, type IconName } from '../icons'
import { Logo } from '../Logo'
import { checkForAppUpdate, promptPwaInstall, subscribePwaInstall } from '../PwaManager'
import type { ReaderSettings } from '../readerSettings'
import { toast } from '../Toast'
import { Drawer, type DrawerSide } from '../ui/Drawer'
import { useConfirm } from '../ui/ConfirmDialog'
import {
  BOTTOM_NAV_CHANGED_EVENT,
  BOTTOM_NAV_STORAGE_KEY,
  getBottomNavItems,
  getOverflowNavPages,
  loadBottomNavConfig,
  normalizeBottomNavPinned,
  type NavPageId,
} from './bottomNavConfig'

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'legado.sidebarCollapsed.v1'

interface NavItemMeta {
  id: NavPageId
  icon: IconName
  label: string
  title?: string
}

const READING_NAV_ITEMS: readonly NavItemMeta[] = [
  { id: 'shelf', icon: 'book', label: '书架' },
  { id: 'library', icon: 'search', label: '书库' },
  { id: 'explore', icon: 'compass', label: '发现' },
  { id: 'bookmarks', icon: 'bookmark', label: '书签' },
]

const MANAGE_NAV_ITEMS: readonly NavItemMeta[] = [
  { id: 'sources', icon: 'grid', label: '书源' },
  { id: 'subscriptions', icon: 'list', label: '订阅' },
  { id: 'rules', icon: 'sliders', label: '规则' },
  { id: 'webdav', icon: 'settings', label: '数据与设置', title: 'WebDAV 文件服务' },
]

const NAV_META_MAP: ReadonlyMap<NavPageId, NavItemMeta> = new Map(
  [...READING_NAV_ITEMS, ...MANAGE_NAV_ITEMS].map(item => [item.id, item]),
)

function readSidebarCollapsed(initial?: boolean): boolean {
  if (typeof initial === 'boolean') return initial
  if (typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeSidebarCollapsed(collapsed: boolean): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0')
  } catch {
    // Ignore storage errors
  }
}

export interface AppShellProps {
  page: AppPage
  settings: ReaderSettings
  searching?: boolean
  pinnedTabs?: readonly NavPageId[]
  initialSidebarCollapsed?: boolean
  onSettingsChange: (next: ReaderSettings) => void
  onNavigate: (page: AppPage) => void
  onOpenOfflineCache?: () => void
  onLogout: () => void
  children: React.ReactNode
}

function isNavActive(currentPage: AppPage, itemId: NavPageId): boolean {
  if (itemId === 'shelf') return currentPage === 'shelf' || currentPage === 'detail'
  return currentPage === itemId
}

export function AppShell({
  page,
  settings,
  searching = false,
  pinnedTabs: pinnedTabsProp,
  initialSidebarCollapsed,
  onSettingsChange,
  onNavigate,
  onOpenOfflineCache,
  onLogout,
  children,
}: AppShellProps) {
  const confirm = useConfirm()
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => readSidebarCollapsed(initialSidebarCollapsed))
  const [sidebarExplicitlyExpanded, setSidebarExplicitlyExpanded] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [drawerSide, setDrawerSide] = useState<DrawerSide>(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(min-width: 720px)').matches ? 'right' : 'bottom'
    }
    return 'bottom'
  })
  const [canInstall, setCanInstall] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [storedPinned, setStoredPinned] = useState<NavPageId[]>(() =>
    pinnedTabsProp ? normalizeBottomNavPinned(pinnedTabsProp) : loadBottomNavConfig(),
  )

  const pinnedTabs = pinnedTabsProp ? normalizeBottomNavPinned(pinnedTabsProp) : storedPinned
  const bottomItems = getBottomNavItems(pinnedTabs)
  const overflowPages = getOverflowNavPages(pinnedTabs)

  useEffect(() => {
    if (pinnedTabsProp) {
      setStoredPinned(normalizeBottomNavPinned(pinnedTabsProp))
      return
    }
    setStoredPinned(loadBottomNavConfig())
    if (typeof window === 'undefined') return
    const handleChanged = (event: Event) => {
      const detail = (event as CustomEvent<NavPageId[]>).detail
      setStoredPinned(Array.isArray(detail) ? normalizeBottomNavPinned(detail) : loadBottomNavConfig())
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === BOTTOM_NAV_STORAGE_KEY || event.key === null) {
        setStoredPinned(loadBottomNavConfig())
      }
    }
    window.addEventListener(BOTTOM_NAV_CHANGED_EVENT, handleChanged)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener(BOTTOM_NAV_CHANGED_EVENT, handleChanged)
      window.removeEventListener('storage', handleStorage)
    }
  }, [pinnedTabsProp])

  useEffect(() => {
    return subscribePwaInstall(setCanInstall)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(min-width: 720px)')
    const syncSide = () => setDrawerSide(mq.matches ? 'right' : 'bottom')
    syncSide()
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', syncSide)
      return () => mq.removeEventListener('change', syncSide)
    }
    return undefined
  }, [])

  const toggleSidebar = () => {
    const isTablet =
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(min-width: 720px) and (max-width: 959px)').matches
    if (isTablet && !sidebarCollapsed && !sidebarExplicitlyExpanded) {
      setSidebarExplicitlyExpanded(true)
      writeSidebarCollapsed(false)
      return
    }
    setSidebarCollapsed(prev => {
      const next = !prev
      setSidebarExplicitlyExpanded(!next)
      writeSidebarCollapsed(next)
      return next
    })
  }

  const handleNavigate = (target: AppPage) => {
    setMoreOpen(false)
    onNavigate(target)
  }

  const handleThemeChange = (theme: AppTheme) => {
    onSettingsChange({ ...settings, theme })
  }

  const handlePwaInstall = async () => {
    setMoreOpen(false)
    await promptPwaInstall()
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    try {
      const res = await checkForAppUpdate()
      if (res.hasUpdate) toast.success(res.message)
      else toast.info(res.message)
    } catch {
      toast.error('检查更新失败')
    } finally {
      setCheckingUpdate(false)
    }
  }

  const handleLogout = async () => {
    const ok = await confirm({
      title: '退出登录',
      message: '确定要退出登录吗？',
      confirmText: '退出登录',
      cancelText: '取消',
      tone: 'danger',
      theme: settings.theme,
    })
    if (ok) {
      setMoreOpen(false)
      onLogout()
    }
  }

  const overflowActive = overflowPages.some(id => isNavActive(page, id))
  const bottomHasMore = bottomItems.includes('more')

  const renderSidebarItem = (item: NavItemMeta) => {
    const active = isNavActive(page, item.id)
    const label = item.label
    const title = item.title ?? label
    return (
      <button
        key={item.id}
        type="button"
        className={`app-sidebar__item${active ? ' is-active' : ''}`}
        aria-current={active ? 'page' : undefined}
        title={title}
        onClick={() => handleNavigate(item.id)}
      >
        <span className="app-sidebar__item-icon" aria-hidden="true">
          <Icon name={item.icon} width={18} height={18} />
          {item.id === 'library' && searching && (
            <span
              className="app-nav-pulse"
              title="后台正在搜索..."
            />
          )}
        </span>
        <span className="app-sidebar__item-label">{label}</span>
      </button>
    )
  }

  return (
    <div className="app-layout">
      {/* Desktop / Tablet Collapsible Sidebar */}
      <aside
        className={`app-sidebar${sidebarCollapsed ? ' is-collapsed' : sidebarExplicitlyExpanded ? ' is-expanded-tablet' : ''}`}
        aria-label="主导航"
      >
        <div className="app-sidebar__header">
          <button
            type="button"
            className="app-sidebar__brand"
            onClick={() => handleNavigate('shelf')}
            aria-label="阅读服务器"
          >
            <Logo size={24} />
            <span className="app-sidebar__brand-text">阅读服务器</span>
          </button>
          <button
            type="button"
            className="app-sidebar__collapse-btn"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            title={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            aria-expanded={!sidebarCollapsed}
          >
            <Icon name="sidebar" width={18} height={18} />
          </button>
        </div>

        <nav className="app-sidebar__nav" aria-label="主导航">
          <div className="app-sidebar__group" role="group" aria-label="阅读">
            <div className="app-sidebar__group-label">阅读</div>
            {READING_NAV_ITEMS.map(renderSidebarItem)}
          </div>
          <div className="app-sidebar__group" role="group" aria-label="管理">
            <div className="app-sidebar__group-label">管理</div>
            {MANAGE_NAV_ITEMS.map(renderSidebarItem)}
          </div>
        </nav>

        <div className="app-sidebar__footer">
          <div className="app-sidebar__footer-row">
            <button
              type="button"
              className="app-sidebar__footer-btn app-sidebar__footer-btn--menu"
              onClick={() => setMoreOpen(true)}
              aria-label="功能菜单"
              title="功能菜单"
            >
              <Icon name="palette" width={18} height={18} />
              <span className="app-sidebar__footer-label">全站主题</span>
            </button>
            <button
              type="button"
              className="app-sidebar__footer-btn is-danger"
              onClick={() => void handleLogout()}
              aria-label="退出登录"
              title="退出登录"
            >
              <Icon name="logOut" width={18} height={18} />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="app-layout__main">
        {/* Compact Mobile Top Bar (< 720px) */}
        <header className="app-mobile-topbar">
          <button
            type="button"
            className="app-mobile-topbar__brand"
            onClick={() => handleNavigate('shelf')}
            aria-label="阅读服务器"
          >
            <Logo size={22} />
            <strong>阅读服务器</strong>
          </button>
          <div className="app-mobile-topbar__actions">
            {!bottomHasMore && (
              <button
                type="button"
                className={`header-menu-btn${moreOpen ? ' active' : ''}`}
                aria-label={moreOpen ? '关闭功能菜单' : '打开功能菜单'}
                aria-expanded={moreOpen}
                aria-haspopup="dialog"
                onClick={() => setMoreOpen(prev => !prev)}
              >
                <Icon name="menu" width={18} height={18} />
              </button>
            )}
          </div>
        </header>

        <div className="app-layout__content">
          {children}
        </div>
      </div>

      {/* Mobile Configurable Bottom Tab Bar (< 720px, 2–6 tabs) */}
      <nav className="app-bottom-nav" aria-label="主导航">
        {bottomItems.map(itemId => {
          if (itemId === 'more') {
            const label = '更多'
            return (
              <button
                key="more"
                type="button"
                className={`app-bottom-nav__item${moreOpen || overflowActive ? ' is-active' : ''}`}
                aria-expanded={moreOpen}
                aria-haspopup="dialog"
                onClick={() => setMoreOpen(true)}
              >
                <span className="app-bottom-nav__icon" aria-hidden="true">
                  <Icon name="menu" width={20} height={20} />
                </span>
                <span className="app-bottom-nav__label">{label}</span>
              </button>
            )
          }
          const meta = NAV_META_MAP.get(itemId)
          if (!meta) return null
          const active = isNavActive(page, itemId)
          const label = meta.label
          return (
            <button
              key={itemId}
              type="button"
              className={`app-bottom-nav__item${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => handleNavigate(itemId)}
            >
              <span className="app-bottom-nav__icon" aria-hidden="true">
                <Icon name={meta.icon} width={20} height={20} />
                {itemId === 'library' && searching && (
                  <span
                    className="app-nav-pulse"
                    title="后台正在搜索..."
                  />
                )}
              </span>
              <span className="app-bottom-nav__label">{label}</span>
            </button>
          )
        })}
      </nav>

      {/* More / Controls Drawer (Bottom Sheet on mobile, Right panel on desktop) */}
      <Drawer
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        side={drawerSide}
        title="功能菜单"
        theme={settings.theme}
      >
        <div className="app-more-drawer">
          {overflowPages.length > 0 && (
            <div className="app-more-section">
              <div className="app-more-section__label">更多</div>
              <div className="app-more-pages">
                {overflowPages.map(id => {
                  const meta = NAV_META_MAP.get(id)
                  if (!meta) return null
                  const active = isNavActive(page, id)
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`app-more-page-btn${active ? ' is-active' : ''}`}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => handleNavigate(id)}
                    >
                      <Icon name={meta.icon} width={18} height={18} />
                      <span>{meta.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="app-more-section">
            <div className="app-more-section__label">全站主题</div>
            <div className="menu-theme-grid" role="radiogroup" aria-label="全站主题">
              {APP_THEMES.map(themeItem => {
                const isSelected = settings.theme === themeItem.id
                return (
                  <button
                    key={themeItem.id}
                    type="button"
                    className={`menu-theme-btn theme-option-${themeItem.id}${isSelected ? ' selected' : ''}`}
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => handleThemeChange(themeItem.id)}
                  >
                    <span className={`theme-swatch theme-swatch-${themeItem.id}`} />
                    <span className="theme-name">{themeItem.name}</span>
                    {isSelected && <Icon name="check" className="theme-check-icon" />}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="app-more-divider" />

          <div className="app-more-links">
            {canInstall && (
              <button
                type="button"
                className="menu-item-btn accent-text"
                onClick={() => void handlePwaInstall()}
              >
                <Icon name="download" />
                <span>安装桌面端应用</span>
              </button>
            )}
            <button
              type="button"
              className="menu-item-btn"
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdate()}
            >
              <Icon name="refresh" />
              <span>{checkingUpdate ? '检查更新中...' : '检查系统更新'}</span>
            </button>
            {onOpenOfflineCache && (
              <button
                type="button"
                className="menu-item-btn"
                onClick={() => {
                  setMoreOpen(false)
                  onOpenOfflineCache()
                }}
              >
                <Icon name="database" />
                <span>本地离线缓存管理</span>
              </button>
            )}
            <a
              href="/simple/"
              className="menu-link-btn"
              title="切换到 Kindle / 墨水屏极简阅读器"
            >
              <Icon name="externalLink" />
              <span>Kindle / 墨水屏版</span>
            </a>
          </div>

          <div className="app-more-divider" />

          <button
            type="button"
            className="menu-logout-btn"
            onClick={() => void handleLogout()}
          >
            <Icon name="logOut" />
            <span>退出登录</span>
          </button>
        </div>
      </Drawer>
    </div>
  )
}

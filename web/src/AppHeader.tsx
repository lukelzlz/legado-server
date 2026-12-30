import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons'
import { Logo } from './Logo'
import { checkForAppUpdate, promptPwaInstall, subscribePwaInstall } from './PwaManager'
import { toast } from './Toast'
import { useConfirm } from './ui/ConfirmDialog'
import type { ReaderSettings } from './readerSettings'

export type AppPage = 'sources' | 'subscriptions' | 'library' | 'shelf' | 'detail' | 'reader' | 'rules' | 'webdav' | 'explore' | 'bookmarks'

export interface AppHeaderProps {
  page: AppPage
  settings: ReaderSettings
  searching?: boolean
  onSettingsChange: (next: ReaderSettings) => void
  onNavigate: (page: AppPage) => void
  onOpenOfflineCache?: () => void
  onLogout: () => void
}

export type AppTheme = 'light' | 'sepia' | 'paper' | 'dark' | 'ink' | 'auto'
export type ResolvedAppTheme = Exclude<AppTheme, 'auto'>

export const RESOLVED_THEME_IDS: ReadonlyArray<ResolvedAppTheme> = [
  'light',
  'sepia',
  'paper',
  'dark',
  'ink',
]

export const APP_THEMES: ReadonlyArray<{ id: AppTheme; name: string }> = [
  { id: 'light', name: '晓白' },
  { id: 'sepia', name: '羊皮' },
  { id: 'paper', name: '护眼' },
  { id: 'dark', name: '夜读' },
  { id: 'ink', name: '墨黑' },
  { id: 'auto', name: '跟随系统' },
]

export function resolveAppTheme(theme: AppTheme): ResolvedAppTheme {
  if (theme !== 'auto') return theme
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  }
  return 'light'
}

export function syncDocumentTheme(theme: AppTheme): ResolvedAppTheme {
  const resolved = resolveAppTheme(theme)
  if (typeof document !== 'undefined') {
    const classesToRemove = [...RESOLVED_THEME_IDS.map(id => `theme-${id}`), 'theme-auto']
    document.documentElement.classList.remove(...classesToRemove)
    document.documentElement.classList.add(`theme-${resolved}`)
    if (document.body) {
      document.body.classList.remove(...classesToRemove)
      document.body.classList.add(`theme-${resolved}`)
    }
  }
  return resolved
}

export function AppHeader({
  page,
  settings,
  searching,
  onSettingsChange,
  onNavigate,
  onOpenOfflineCache,
  onLogout,
}: AppHeaderProps) {
  const confirm = useConfirm()
  const [menuOpen, setMenuOpen] = useState(false)
  const [canInstall, setCanInstall] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const navRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const nav = navRef.current
    const active = nav?.querySelector('[aria-current="page"]')
    if (!nav || !active) return
    const viewport = nav.getBoundingClientRect()
    const item = active.getBoundingClientRect()
    if (item.left < viewport.left || item.right > viewport.right) {
      nav.scrollLeft += (item.left + item.right - viewport.left - viewport.right) / 2
    }
  }, [page])

  useEffect(() => {
    return subscribePwaInstall(setCanInstall)
  }, [])

  const handlePwaInstall = async () => {
    setMenuOpen(false)
    await promptPwaInstall()
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    try {
      const res = await checkForAppUpdate()
      if (res.hasUpdate) {
        toast.success(res.message)
      } else {
        toast.info(res.message)
      }
    } catch {
      toast.error('检查更新失败')
    } finally {
      setCheckingUpdate(false)
    }
  }

  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const menuContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
      }
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(target) &&
        !menuButtonRef.current?.contains(target)
      ) {
        setMenuOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('pointerdown', handlePointerDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [menuOpen])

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
      setMenuOpen(false)
      onLogout()
    }
  }

  const handleThemeChange = (theme: AppTheme) => {
    onSettingsChange({ ...settings, theme })
  }

  const canUseDOM = typeof document !== 'undefined'

  const menuDropdownContent = menuOpen ? (
    <div className={`header-menu-portal-wrapper theme-${settings.theme}`}>
      <div
        className="header-menu-backdrop"
        onClick={() => setMenuOpen(false)}
        aria-hidden="true"
      />
      <div className={`header-menu-dropdown theme-${settings.theme}`} ref={menuContainerRef} role="menu" aria-label="功能菜单">
        <div className="menu-header">
          <div className="menu-status-badge">
            <span className="menu-status-dot" />
            <span className="menu-header-title">已登录服务</span>
          </div>
        </div>

        <div className="menu-section">
          <div className="menu-section-label">全站主题</div>
          <div className="menu-theme-grid" role="radiogroup" aria-label="全站主题">
            {APP_THEMES.map(themeItem => {
              const isSelected = settings.theme === themeItem.id
              return (
                <button
                  key={themeItem.id}
                  type="button"
                  className={`menu-theme-btn theme-option-${themeItem.id} ${isSelected ? 'selected' : ''}`}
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

        <div className="menu-divider" />

        <div className="menu-section">
          {canInstall && (
            <button
              type="button"
              className="menu-item-btn accent-text"
              role="menuitem"
              onClick={() => void handlePwaInstall()}
            >
              <Icon name="download" />
              <span>安装桌面端应用</span>
            </button>
          )}
          <button
            type="button"
            className="menu-item-btn"
            role="menuitem"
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
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                onOpenOfflineCache()
              }}
            >
              <Icon name="book" />
              <span>本地离线缓存管理</span>
            </button>
          )}
          <a
            href="/simple/"
            className="menu-link-btn"
            role="menuitem"
            title="切换到 Kindle / 墨水屏极简阅读器"
          >
            <Icon name="book" />
            <span>Kindle / 墨水屏版</span>
          </a>
        </div>

        <div className="menu-divider" />

        <div className="menu-section">
          <button
            type="button"
            className="menu-logout-btn"
            role="menuitem"
            onClick={() => void handleLogout()}
          >
            <Icon name="logOut" />
            <span>退出登录</span>
          </button>
        </div>
      </div>
    </div>
  ) : null

  return (
    <header className="app-page-header">
      <button
        type="button"
        className="app-brand"
        onClick={() => onNavigate('library')}
        aria-label="阅读服务器"
      >
        <Logo size={22} />
        <strong>阅读服务器</strong>
      </button>

      <nav ref={navRef} aria-label="主导航">
        <button
          type="button"
          className={page === 'library' ? 'active' : ''}
          aria-current={page === 'library' ? "page" : undefined}
          onClick={() => onNavigate('library')}
        >
          书库
          {searching && (
            <span
              className="nav-search-indicator"
              title="后台正在搜索..."
              aria-label="后台正在搜索..."
            />
          )}
        </button>
        <button
          type="button"
          className={page === 'explore' ? 'active' : ''}
          aria-current={page === 'explore' ? "page" : undefined}
          onClick={() => onNavigate('explore')}
        >
          发现
        </button>
        <button
          type="button"
          className={page === 'shelf' || page === 'detail' ? 'active' : ''}
          aria-current={page === 'shelf' || page === 'detail' ? "page" : undefined}
          onClick={() => onNavigate('shelf')}
        >
          书架
        </button>
        <button
          type="button"
          className={page === 'bookmarks' ? 'active' : ''}
          aria-current={page === 'bookmarks' ? "page" : undefined}
          onClick={() => onNavigate('bookmarks')}
        >
          书签
        </button>
        <button
          type="button"
          className={page === 'sources' ? 'active' : ''}
          aria-current={page === 'sources' ? "page" : undefined}
          onClick={() => onNavigate('sources')}
        >
          书源
        </button>
        <button
          type="button"
          className={page === 'subscriptions' ? 'active' : ''}
          aria-current={page === 'subscriptions' ? "page" : undefined}
          onClick={() => onNavigate('subscriptions')}
        >
          订阅
        </button>
        <button
          type="button"
          className={page === 'rules' ? 'active' : ''}
          aria-current={page === 'rules' ? "page" : undefined}
          onClick={() => onNavigate('rules')}
        >
          规则
        </button>
        <button
          type="button"
          className={page === 'webdav' ? 'active' : ''}
          aria-current={page === 'webdav' ? "page" : undefined}
          title="WebDAV 文件服务"
          onClick={() => onNavigate('webdav')}
        >
          文件
        </button>
      </nav>

      <div className="header-actions">
        <button
          type="button"
          ref={menuButtonRef}
          className={`header-menu-btn ${menuOpen ? 'active' : ''}`}
          aria-label={menuOpen ? '关闭功能菜单' : '打开功能菜单'}
          aria-expanded={menuOpen}
          aria-haspopup="true"
          onClick={() => setMenuOpen(prev => !prev)}
        >
          <Icon name="menu" />
        </button>

        {menuDropdownContent && (canUseDOM ? createPortal(menuDropdownContent, document.body) : menuDropdownContent)}
      </div>
    </header>
  )
}

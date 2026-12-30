import React, { useEffect, useState } from 'react'
import { api } from '../../api'
import { APP_THEMES, syncDocumentTheme, type AppTheme } from '../../AppHeader'
import { Icon } from '../../icons'
import { checkForAppUpdate, promptPwaInstall, subscribePwaInstall } from '../../PwaManager'
import { defaultReaderSettings, loadReaderSettings, saveReaderSettings, type ReaderSettings } from '../../readerSettings'
import { toast } from '../../Toast'
import { Button } from '../../ui/Button'
import { BottomNavConfigurator } from './BottomNavConfigurator'

export interface GeneralSettingsSectionProps {
  settings?: ReaderSettings
  onSettingsChange?: (next: ReaderSettings) => void
  onOpenOfflineCache?: () => void
}

function readSafeSettings(propSettings?: ReaderSettings): ReaderSettings {
  if (propSettings) return propSettings
  if (typeof window === 'undefined') {
    return { ...defaultReaderSettings }
  }
  return loadReaderSettings()
}

export function GeneralSettingsSection({
  settings: settingsProp,
  onSettingsChange,
  onOpenOfflineCache,
}: GeneralSettingsSectionProps) {
  const [localSettings, setLocalSettings] = useState<ReaderSettings>(() => readSafeSettings(settingsProp))
  const [canInstall, setCanInstall] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [autoCoverBackfill, setAutoCoverBackfill] = useState<boolean>(true)
  const [savingCoverSetting, setSavingCoverSetting] = useState(false)

  useEffect(() => {
    if (settingsProp) setLocalSettings(settingsProp)
  }, [settingsProp])

  useEffect(() => {
    if (typeof window === 'undefined') return
    void api.coverBackfillSettings()
      .then(res => setAutoCoverBackfill(res.enabled))
      .catch(() => undefined)
  }, [])

  const handleToggleAutoCover = async () => {
    const next = !autoCoverBackfill
    setAutoCoverBackfill(next)
    setSavingCoverSetting(true)
    try {
      const saved = await api.updateCoverBackfillSettings(next)
      setAutoCoverBackfill(saved.enabled)
      toast.success(saved.enabled
        ? '已开启自动补封面'
        : '已关闭自动补封面')
    } catch (err) {
      setAutoCoverBackfill(!next)
      toast.error(err instanceof Error ? err.message : '保存设置失败')
    } finally {
      setSavingCoverSetting(false)
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return
    return subscribePwaInstall(setCanInstall)
  }, [])

  const settings = settingsProp ?? localSettings

  const handleThemeChange = (themeId: AppTheme) => {
    const next: ReaderSettings = { ...settings, theme: themeId }
    setLocalSettings(next)
    saveReaderSettings(next)
    syncDocumentTheme(themeId)
    onSettingsChange?.(next)
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    try {
      const result = await checkForAppUpdate()
      if (result.hasUpdate) {
        toast.info(result.message || '发现新版本，正在后台更新…')
      } else {
        toast.success(result.message || '当前已是最新版本')
      }
    } finally {
      setCheckingUpdate(false)
    }
  }

  return (
    <section id="section-general" className="settings-section" aria-labelledby="settings-general-title">
      <div className="settings-section__head">
        <div>
          <h2 id="settings-general-title" className="settings-section__title">
            外观与通用
          </h2>
          <p className="settings-section__desc">
            自定义全站主题色板、移动端底部导航栏与 PWA 应用入口。
          </p>
        </div>
      </div>

      <div className="settings-card-grid">
        {/* 5+1 Theme Picker */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="palette" />
              <span>主题色板</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            切换后全站与阅读器即时生效，选择「跟随系统」自动匹配明暗模式。
          </p>
          <div className="settings-theme-grid" role="radiogroup" aria-label="主题色板">
            {APP_THEMES.map(item => {
              const active = settings.theme === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`settings-theme-chip ${active ? 'is-active' : ''}`}
                  onClick={() => handleThemeChange(item.id)}
                >
                  <span className={`settings-theme-swatch swatch-${item.id}`} aria-hidden="true" />
                  <span>{item.name}</span>
                </button>
              )
            })}
          </div>
        </article>

        {/* Mobile Bottom Nav Configurator (2-6 tabs) */}
        <article className="settings-card settings-card--full">
          <BottomNavConfigurator />
        </article>

        {/* Auto Cover Backfill Toggle */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="image" />
              <span>自动补封面</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            控制后台定时封面自愈与备份导入时是否自动向书源补抓缺失封面；手动「请求封面」按钮始终可用。
          </p>
          <div className="settings-action-row">
            <Button
              variant={autoCoverBackfill ? 'primary' : 'secondary'}
              size="sm"
              loading={savingCoverSetting}
              onClick={() => void handleToggleAutoCover()}
              aria-pressed={autoCoverBackfill}
            >
              {autoCoverBackfill ? '已开启' : '已关闭'}
            </Button>
          </div>
        </article>

        {/* E-Ink Mode (/simple/) */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="book" />
              <span>墨水屏极简模式</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            专为墨水屏与低性能浏览器优化的轻量静态界面（/simple/）。
          </p>
          <div className="settings-action-row">
            <a href="/simple/" className="ui-btn ui-btn--secondary ui-btn--sm">
              <Icon name="externalLink" />
              <span>打开 /simple/</span>
            </a>
          </div>
        </article>

        {/* PWA & Updates */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="cloudDownload" />
              <span>应用与更新</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            检查是否有可用的新版本，或将本应用安装到主屏幕。
          </p>
          <div className="settings-action-row">
            <Button
              variant="secondary"
              size="sm"
              loading={checkingUpdate}
              onClick={() => void handleCheckUpdate()}
              leftIcon={<Icon name="refresh" />}
            >
              {checkingUpdate
                ? '检查中…'
                : '检查更新'}
            </Button>
            {canInstall && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => void promptPwaInstall()}
                leftIcon={<Icon name="download" />}
              >
                安装应用
              </Button>
            )}
            {onOpenOfflineCache && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onOpenOfflineCache}
                leftIcon={<Icon name="database" />}
              >
                管理本机缓存
              </Button>
            )}
          </div>
        </article>
      </div>
    </section>
  )
}

import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../../api'
import { APP_THEMES, syncDocumentTheme, type AppTheme } from '../../AppHeader'
import { SUPPORTED_LOCALES, changeAppLanguage, getCurrentLocale, type SupportedLocale } from '../../i18n'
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
  const { t, i18n } = useTranslation()
  const [localSettings, setLocalSettings] = useState<ReaderSettings>(() => readSafeSettings(settingsProp))
  const [canInstall, setCanInstall] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [autoCoverBackfill, setAutoCoverBackfill] = useState<boolean>(true)
  const [savingCoverSetting, setSavingCoverSetting] = useState(false)
  const activeLocale = getCurrentLocale()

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
        ? t('settings.autoCoverEnabled', '已开启自动补封面')
        : t('settings.autoCoverDisabled', '已关闭自动补封面'))
    } catch (err) {
      setAutoCoverBackfill(!next)
      toast.error(err instanceof Error ? err.message : t('settings.saveFailed', '保存设置失败'))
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

  const handleLocaleChange = async (code: SupportedLocale) => {
    await changeAppLanguage(code)
    void api.setLocale(code).catch(() => undefined)
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    try {
      const result = await checkForAppUpdate()
      if (result.hasUpdate) {
        toast.info(result.message || t('settings.pwaUpdateFound', '发现新版本，正在后台更新…'))
      } else {
        toast.success(result.message || t('settings.pwaUpToDate', '当前已是最新版本'))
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
            {t('settings.sectionGeneral', '外观与通用')}
          </h2>
          <p className="settings-section__desc">
            {t('settings.sectionGeneralDesc', '自定义全站主题色板、界面语言、移动端底部导航栏与 PWA 应用入口。')}
          </p>
        </div>
      </div>

      <div className="settings-card-grid">
        {/* 5+1 Theme Picker */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="palette" />
              <span>{t('settings.themeTitle', '主题色板')}</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            {t('settings.themeDesc', '切换后全站与阅读器即时生效，选择「跟随系统」自动匹配明暗模式。')}
          </p>
          <div className="settings-theme-grid" role="radiogroup" aria-label={t('settings.themeTitle', '主题色板')}>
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
                  <span>{t(item.key, item.name)}</span>
                </button>
              )
            })}
          </div>
        </article>

        {/* 4-Locale Switcher */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="compass" />
              <span>{t('settings.languageTitle', '界面语言')}</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            {t('settings.languageDesc', '选择界面显示语言，保存后会同步至服务端。')}
          </p>
          <div className="settings-locale-grid" role="radiogroup" aria-label={t('settings.languageTitle', '界面语言')} data-lang={i18n.resolvedLanguage ?? activeLocale}>
            {SUPPORTED_LOCALES.map(loc => {
              const active = activeLocale === loc.code
              return (
                <button
                  key={loc.code}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`settings-locale-btn ${active ? 'is-active' : ''}`}
                  onClick={() => void handleLocaleChange(loc.code)}
                >
                  {loc.nativeName}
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
              <span>{t('settings.autoCoverTitle', '自动补封面')}</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            {t('settings.autoCoverDesc', '控制后台定时封面自愈与备份导入时是否自动向书源补抓缺失封面；手动「请求封面」按钮始终可用。')}
          </p>
          <div className="settings-action-row">
            <Button
              variant={autoCoverBackfill ? 'primary' : 'secondary'}
              size="sm"
              loading={savingCoverSetting}
              onClick={() => void handleToggleAutoCover()}
              aria-pressed={autoCoverBackfill}
            >
              {autoCoverBackfill ? t('common.enabled', '已开启') : t('common.disabled', '已关闭')}
            </Button>
          </div>
        </article>

        {/* E-Ink Mode (/simple/) */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="book" />
              <span>{t('settings.einkEntry', '墨水屏极简模式')}</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            {t('settings.einkDesc', '专为墨水屏与低性能浏览器优化的轻量静态界面（/simple/）。')}
          </p>
          <div className="settings-action-row">
            <a href="/simple/" className="ui-btn ui-btn--secondary ui-btn--sm">
              <Icon name="externalLink" />
              <span>{t('settings.openEink', '打开 /simple/')}</span>
            </a>
          </div>
        </article>

        {/* PWA & Updates */}
        <article className="settings-card">
          <div className="settings-card__head">
            <h3 className="settings-card__title">
              <Icon name="cloudDownload" />
              <span>{t('settings.pwaTitle', '应用与更新')}</span>
            </h3>
          </div>
          <p className="settings-card__desc">
            {t('settings.pwaDesc', '检查是否有可用的新版本，或将本应用安装到主屏幕。')}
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
                ? t('settings.pwaChecking', '检查中…')
                : t('settings.pwaCheckUpdate', '检查更新')}
            </Button>
            {canInstall && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => void promptPwaInstall()}
                leftIcon={<Icon name="download" />}
              >
                {t('settings.pwaInstall', '安装应用')}
              </Button>
            )}
            {onOpenOfflineCache && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onOpenOfflineCache}
                leftIcon={<Icon name="database" />}
              >
                {t('settings.openOfflineCache', '管理本机缓存')}
              </Button>
            )}
          </div>
        </article>
      </div>
    </section>
  )
}

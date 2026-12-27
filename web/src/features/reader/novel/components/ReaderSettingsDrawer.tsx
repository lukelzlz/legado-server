import React from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../../../icons'
import {
  defaultReaderSettings,
  parseReaderFont,
  type ReaderSettings,
  type ReaderTheme,
} from '../../../../readerSettings'
import { ReaderDrawer } from '../../shared/ReaderDrawer'

function SettingRange({
  label,
  value,
  min,
  max,
  step,
  onChange,
  display,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  display: string
}) {
  return (
    <label className="setting-range">
      <span>{label}</span>
      <output>{display}</output>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={event => onChange(Number(event.target.value))}
      />
    </label>
  )
}

export interface ReaderSettingsDrawerProps {
  open: boolean
  onClose: () => void
  settings: ReaderSettings
  onChange: (next: ReaderSettings) => void
  onOpenReplaceRules?: () => void
}

export function ReaderSettingsDrawer({
  open,
  onClose,
  settings,
  onChange,
  onOpenReplaceRules,
}: ReaderSettingsDrawerProps) {
  const { t } = useTranslation()

  const themes: ReadonlyArray<readonly [ReaderTheme, string]> = [
    ['light', t('reader.themeLight', '晓白')],
    ['sepia', t('reader.themeSepia', '羊皮')],
    ['paper', t('reader.themePaper', '护眼')],
    ['dark', t('reader.themeDark', '夜读')],
    ['ink', t('reader.themeInk', '墨黑')],
    ['auto', t('reader.themeAuto', '跟随系统')],
  ]

  const update = (value: Partial<ReaderSettings>) => onChange({ ...settings, ...value })

  const presets = [
    {
      id: 'paper',
      label: t('reader.presetPaper', '纸页'),
      values: { theme: 'paper' as const, fontSize: 19, lineHeight: 1.95, paragraphSpacing: 1.15, maxWidth: 760 },
    },
    {
      id: 'night',
      label: t('reader.themeDark', '夜读'),
      values: { theme: 'dark' as const, fontSize: 19, lineHeight: 2.05, paragraphSpacing: 1.15, maxWidth: 760 },
    },
    {
      id: 'large',
      label: t('reader.presetLarge', '大字'),
      values: { fontSize: 26, lineHeight: 2.05, paragraphSpacing: 1.15, maxWidth: 860 },
    },
  ] as const

  return (
    <ReaderDrawer
      side="right"
      open={open}
      onClose={onClose}
      ariaLabel={t('reader.settingsDrawer', '阅读设置')}
      icon="settings"
      title={t('reader.settingsDrawer', '阅读设置')}
      closeLabel={t('reader.closeSettings', '关闭设置')}
    >
      <div className="drawer-scroll-content">
        <section className="setting-section">
          <span className="setting-label">{t('reader.presets', '排版预设')}</span>
          <div className="page-modes reader-presets">
            {presets.map(({ id, label, values }) => {
              const selected = Object.entries(values).every(([key, value]) => settings[key as keyof ReaderSettings] === value)
              return (
                <button
                  key={id}
                  type="button"
                  className={selected ? 'selected' : ''}
                  aria-pressed={selected}
                  onClick={() => update(values)}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </section>

        <section className="setting-section">
          <span className="setting-label">{t('reader.themeSection', '主题')}</span>
          <div className="theme-grid">
            {themes.map(([theme, label]) => (
              <button
                key={theme}
                type="button"
                aria-pressed={settings.theme === theme}
                className={`theme-choice theme-${theme} ${settings.theme === theme ? 'selected' : ''}`}
                onClick={() => update({ theme })}
              >
                <i>{settings.theme === theme && <Icon name="check" />}</i>
                <small>{label}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="setting-section">
          <span className="setting-label">{t('reader.fontSection', '字体')}</span>
          <label className="font-select">
            <select
              aria-label={t('reader.fontSection', '字体')}
              value={settings.font}
              onChange={event => update({ font: parseReaderFont(event.target.value) })}
            >
              <option value="song">{t('reader.fontSong', '思源宋体')}</option>
              <option value="source-han-sans-sc">{t('reader.fontSourceHanSans', '思源黑体')}</option>
              <option value="lxgw-neoxihei">{t('reader.fontNeoXiHei', '霞鹜新晰黑')}</option>
              <option value="ipaex-gothic">{t('reader.fontIpaex', 'IPAex 黑体（原版）')}</option>
              <option value="lxgw-wenkai">{t('reader.fontWenKai', '霞鹜文楷')}</option>
              <option value="hei">{t('reader.fontHei', '黑体 / 苹方')}</option>
              <option value="kai">{t('reader.fontKai', '华文楷体')}</option>
              <option value="fangsong">{t('reader.fontFangsong', '华文仿宋')}</option>
              <option value="system">{t('reader.fontSystem', '系统字体')}</option>
            </select>
            <Icon name="chevronDown" />
          </label>
          <small>
            <a className="reader-font-license" href="/fonts/licenses.html#lxgw-neoxihei" target="_blank" rel="noreferrer">
              {t('reader.fontLicenses', '字体许可与 IPA 恢复说明')}
            </a>
          </small>
        </section>

        <section className="setting-section compact-settings">
          <div className="font-stepper">
            <span>{t('reader.fontSize', '字号')}</span>
            <button
              type="button"
              className="subtle-button font-step-btn"
              aria-label={t('reader.decreaseFontSize', '减小字号')}
              onClick={() => update({ fontSize: Math.max(15, settings.fontSize - 1) })}
            >
              −
            </button>
            <output>{settings.fontSize}px</output>
            <button
              type="button"
              className="subtle-button font-step-btn"
              aria-label={t('reader.increaseFontSize', '增大字号')}
              onClick={() => update({ fontSize: Math.min(28, settings.fontSize + 1) })}
            >
              +
            </button>
          </div>
        </section>

        <section className="setting-section">
          <span className="setting-label">{t('reader.preview', '排版预览')}</span>
          <div className="reader-type-preview">
            <p>{t('reader.previewFirst', '窗外落了细雨，远处的灯依次亮起。')}</p>
            <p>{t('reader.previewSecond', '她翻了一页，任夜色慢慢沉下来。')}</p>
          </div>
        </section>

        <details className="reader-advanced">
          <summary>
            <span>{t('reader.advancedTypography', '高级排版')}</span>
            <Icon name="chevronDown" className="reader-advanced-chevron" />
          </summary>
          <SettingRange
            label={t('reader.letterSpacing', '字间距')}
            value={settings.letterSpacing}
            min={-0.25}
            max={1.5}
            step={0.05}
            display={settings.letterSpacing.toFixed(2)}
            onChange={letterSpacing => update({ letterSpacing })}
          />
          <SettingRange
            label={t('reader.lineHeight', '行间距')}
            value={settings.lineHeight}
            min={1.45}
            max={2.4}
            step={0.05}
            display={settings.lineHeight.toFixed(2)}
            onChange={lineHeight => update({ lineHeight })}
          />
          <SettingRange
            label={t('reader.paragraphSpacing', '段间距')}
            value={settings.paragraphSpacing}
            min={0.7}
            max={2}
            step={0.05}
            display={settings.paragraphSpacing.toFixed(2)}
            onChange={paragraphSpacing => update({ paragraphSpacing })}
          />
          <SettingRange
            label={t('reader.contentPadding', '左右边距')}
            value={settings.contentPadding}
            min={20}
            max={120}
            step={2}
            display={`${settings.contentPadding}px`}
            onChange={contentPadding => update({ contentPadding })}
          />
          <SettingRange
            label={t('reader.maxWidth', '版心宽度')}
            value={settings.maxWidth}
            min={560}
            max={1400}
            step={20}
            display={`${settings.maxWidth}px`}
            onChange={maxWidth => update({ maxWidth })}
          />
        </details>

        <section className="setting-section">
          <span className="setting-label">{t('reader.pageMode', '翻页方式')}</span>
          <div className="page-modes">
            <button
              type="button"
              className={settings.pageMode === 'scroll' ? 'selected' : ''}
              aria-pressed={settings.pageMode === 'scroll'}
              onClick={() => update({ pageMode: 'scroll' })}
            >
              {t('reader.pageScroll', '连续滚动')}
            </button>
            <button
              type="button"
              className={settings.pageMode === 'paginate' ? 'selected' : ''}
              aria-pressed={settings.pageMode === 'paginate'}
              onClick={() => update({ pageMode: 'paginate' })}
            >
              {t('reader.pagePaginate', '平移分页')}
            </button>
          </div>
          <small className="setting-hint">
            {settings.pageMode === 'paginate'
              ? t('reader.pagePaginateHint', '左右轻扫或点击屏幕两侧平滑翻页')
              : t('reader.pageScrollHint', '垂直滚动阅读，点击上下可快速翻滚')}
          </small>
        </section>

        {settings.pageMode === 'paginate' && (
          <section className="setting-section">
            <span className="setting-label">{t('reader.columnMode', '分栏排版')}</span>
            <div className="page-modes column-modes">
              <button
                type="button"
                className={settings.columnMode === 'auto' ? 'selected' : ''}
                aria-pressed={settings.columnMode === 'auto'}
                onClick={() => update({ columnMode: 'auto' })}
              >
                {t('reader.columnAuto', '自适应')}
              </button>
              <button
                type="button"
                className={settings.columnMode === 'single' ? 'selected' : ''}
                aria-pressed={settings.columnMode === 'single'}
                onClick={() => update({ columnMode: 'single' })}
              >
                {t('reader.columnSingle', '单栏')}
              </button>
              <button
                type="button"
                className={settings.columnMode === 'double' ? 'selected' : ''}
                aria-pressed={settings.columnMode === 'double'}
                onClick={() => update({ columnMode: 'double' })}
              >
                {t('reader.columnDouble', '双栏')}
              </button>
            </div>
            <small className="setting-hint">
              {settings.columnMode === 'auto'
                ? t('reader.columnAutoHint', '宽屏 (≥800px) 自动开启双页分栏')
                : settings.columnMode === 'double'
                  ? t('reader.columnDoubleHint', '固定双栏双页排版')
                  : t('reader.columnSingleHint', '固定单栏排版')}
            </small>
          </section>
        )}

        <section className="setting-section reader-chrome-options">
          <span className="setting-label">{t('reader.chromeSection', '界面与沉浸')}</span>
          <label className="reader-toggle-option reader-desktop-only-option">
            <span>{t('reader.dockToolbars', '常驻工具栏')}</span>
            <input
              type="checkbox"
              className="reader-flat-switch"
              role="switch"
              checked={settings.dockToolbars}
              onChange={event => update({ dockToolbars: event.target.checked })}
            />
          </label>
          <small className="setting-hint reader-desktop-only-option">
            {t('reader.dockToolbarsHint', '桌面端保持顶底工具栏常驻；关闭后轻触正文中央呼出或隐藏')}
          </small>
          <label className="reader-toggle-option reader-desktop-only-option">
            <span>{t('reader.sidebarPinned', '固定目录抽屉')}</span>
            <input
              type="checkbox"
              className="reader-flat-switch"
              role="switch"
              checked={settings.sidebarPinned}
              onChange={event => update({ sidebarPinned: event.target.checked })}
            />
          </label>
          <small className="setting-hint reader-desktop-only-option">
            {t('reader.sidebarPinnedHint', '宽屏下将目录常驻在页面左侧')}
          </small>
        </section>

        {onOpenReplaceRules && (
          <section className="setting-section">
            <span className="setting-label">{t('reader.contentPurify', '内容净化')}</span>
            <button
              type="button"
              className="rules-setting-btn"
              onClick={onOpenReplaceRules}
            >
              <span className="rules-setting-btn__label">
                <Icon name="edit" />
                <span>{t('reader.replaceRulesManage', '替换净化规则管理')}</span>
              </span>
              <Icon name="arrowRight" />
            </button>
            <small className="setting-hint">{t('reader.replaceRulesHint', '针对当前书籍/书源过滤广告与特定字符')}</small>
          </section>
        )}

        <button
          type="button"
          className="reset-settings"
          onClick={() => onChange({ ...defaultReaderSettings, theme: settings.theme })}
        >
          {t('reader.restoreDefaults', '恢复默认设置')}
        </button>
      </div>
    </ReaderDrawer>
  )
}

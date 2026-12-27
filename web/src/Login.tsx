import React, { FormEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, setCsrfToken } from './api'
import { APP_THEMES, syncDocumentTheme, type AppTheme } from './AppHeader'
import { Logo } from './Logo'
import { SUPPORTED_LOCALES, changeAppLanguage, getCurrentLocale } from './i18n'
import { loadReaderSettings, saveReaderSettings } from './readerSettings'

export interface LoginProps {
  onLogin: () => void
}

const LOGIN_THEME_IDS: readonly AppTheme[] = ['light', 'dark', 'auto']

export function Login({ onLogin }: LoginProps) {
  const { t } = useTranslation()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<AppTheme>(() => loadReaderSettings().theme)

  const handleThemeChange = (next: AppTheme) => {
    setTheme(next)
    const current = loadReaderSettings()
    saveReaderSettings({ ...current, theme: next })
    syncDocumentTheme(next)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await api.login(password)
      setCsrfToken(result.csrfToken)
      onLogin()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('login.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className={`login-shell theme-${theme}`}>
      <form className="login-panel" onSubmit={submit}>
        <div className="login-mark">
          <Logo size={28} />
          <strong>{t('login.brand')}</strong>
        </div>
        <h1>{t('login.title')}</h1>
        <p>{t('login.desc')}</p>
        <label className="login-field">
          <span>{t('login.password')}</span>
          <input
            autoFocus
            type="password"
            value={password}
            onChange={event => setPassword(event.target.value)}
            required
            placeholder={t('login.passwordPlaceholder')}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary-button login-submit-btn" disabled={busy}>
          {busy ? t('login.submitting') : t('login.submit')}
        </button>
        <div className="login-meta-bar">
          <div className="login-lang-switch" role="radiogroup" aria-label={t('header.language')}>
            {SUPPORTED_LOCALES.map(loc => (
              <button
                key={loc.code}
                type="button"
                role="radio"
                aria-checked={getCurrentLocale() === loc.code}
                className={`login-lang-btn ${getCurrentLocale() === loc.code ? 'active' : ''}`}
                onClick={() => void changeAppLanguage(loc.code)}
              >
                {loc.nativeName}
              </button>
            ))}
          </div>
          <div className="login-theme-switch" role="radiogroup" aria-label={t('header.themeSection', '全站主题')}>
            {LOGIN_THEME_IDS.map(id => {
              const meta = APP_THEMES.find(item => item.id === id)
              if (!meta) return null
              const active = theme === id
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`login-theme-btn${active ? ' active' : ''}`}
                  onClick={() => handleThemeChange(id)}
                  title={t(meta.key, meta.name)}
                >
                  <span className={`theme-swatch theme-swatch-${id}`} aria-hidden="true" />
                </button>
              )
            })}
          </div>
        </div>
      </form>
    </main>
  )
}

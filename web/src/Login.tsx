import React, { FormEvent, useState } from 'react'
import { api, setCsrfToken } from './api'
import { APP_THEMES, syncDocumentTheme, type AppTheme } from './AppHeader'
import { Logo } from './Logo'
import { loadReaderSettings, saveReaderSettings } from './readerSettings'

export interface LoginProps {
  onLogin: () => void
}

const LOGIN_THEME_IDS: readonly AppTheme[] = ['light', 'dark', 'auto']

export function Login({ onLogin }: LoginProps) {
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
      setError(cause instanceof Error ? cause.message : '登录失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className={`login-shell theme-${theme}`}>
      <form className="login-panel" onSubmit={submit}>
        <div className="login-mark">
          <Logo size={28} />
          <strong>阅读服务器</strong>
        </div>
        <h1>回到你的阅读空间</h1>
        <p>输入部署时设置的单用户密码继续。</p>
        <label className="login-field">
          <span>密码</span>
          <input
            autoFocus
            type="password"
            value={password}
            onChange={event => setPassword(event.target.value)}
            required
            placeholder="请输入管理员密码"
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary-button login-submit-btn" disabled={busy}>
          {busy ? '正在验证...' : '登录'}
        </button>
        <div className="login-meta-bar">
          <div className="login-theme-switch" role="radiogroup" aria-label="全站主题">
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
                  title={meta.name}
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

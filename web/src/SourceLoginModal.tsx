import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { api, SourceLoginUiItem, SourceLoginUiResponse } from './api'
import { SourceWebViewModal } from './SourceWebViewModal'
import { useOnlineImport } from './onlineImport'
import { isInlineBrowserTarget } from './sourceSettingsResult'
import { ButtonSpinner } from './ButtonSpinner'
import { Icon } from './icons'
import { useConfirm, useEscapeKey } from './ui'

interface SourceLoginModalProps {
  sourceId: string
  sourceName: string
  onClose: () => void
  onToast: (message: string, type?: 'info' | 'success' | 'error') => void
}

export const SourceLoginModal: React.FC<SourceLoginModalProps> = ({
  sourceId,
  sourceName,
  onClose,
  onToast,
}) => {
  const confirm = useConfirm()
  useEscapeKey(true, onClose)
  const [loading, setLoading] = useState(true)
  const [executing, setExecuting] = useState(false)
  const [executingAction, setExecutingAction] = useState<string | null>(null)
  const [uiResponse, setUiResponse] = useState<SourceLoginUiResponse | null>(null)
  const [formData, setFormData] = useState<Record<string, string>>({})
  const [menuOpen, setMenuOpen] = useState(false)
  const [activeSubView, setActiveSubView] = useState<'form' | 'header' | 'cookie' | 'bookmarklet' | 'webview'>('form')
  const [headerEditText, setHeaderEditText] = useState('')
  const [cookieInputText, setCookieInputText] = useState('')
  const [showPasswords, setShowPasswords] = useState<Record<string, boolean>>({})
  const [webViewStartUrl, setWebViewStartUrl] = useState<string | undefined>(undefined)
  const webViewOpen = activeSubView === 'webview'
  /** 触发内置浏览器的登录动作，登录完成后需要带 Cookie 重跑一次 */
  const pendingBrowserActionRef = useRef<string | null>(null)
  /** 内置浏览器里点了「更新书源」线路后要导入的地址；非 null 即打开网络导入弹窗。 */
  // 内置浏览器里点到的一键导入链接（书源 / 订阅源 / 替换规则 / 朗读引擎）统一交给它按类型导入
  const onlineImport = useOnlineImport({ onToast, onImported: () => { void loadLoginUi() } })

  const loadLoginUi = useCallback(async () => {
    try {
      setLoading(true)
      const res = await api.getSourceLoginUi(sourceId)
      setUiResponse(res)
      setHeaderEditText(res.loginHeader || '')
      const initialData: Record<string, string> = { ...(res.loginInfo || {}) }
      res.loginUi.forEach(item => {
        const key = item.key || item.name
        if (key && initialData[key] === undefined && item.default) {
          initialData[key] = item.default
        }
      })
      setFormData(initialData)
    } catch (err: any) {
      onToast(err.message || '获取登录表单失败', 'error')
    } finally {
      setLoading(false)
    }
  }, [sourceId, onToast])

  useEffect(() => {
    loadLoginUi()
  }, [loadLoginUi])

  /** 用户手动打开内置浏览器（不带触发动作），入口地址交给书源配置决定 */
  const openBuiltInBrowser = useCallback(() => {
    pendingBrowserActionRef.current = null
    setWebViewStartUrl(undefined)
    setActiveSubView('webview')
  }, [])

  const bookmarkletCode = useMemo(() => {
    const serverOrigin = window.location.origin
    const targetSourceId = encodeURIComponent(sourceId)
    const noCookie = JSON.stringify('⚠️ 当前页面未检测到任何 Cookie！')
    const successMsg = JSON.stringify('✅ 成功将当前站点的 Cookie 同步至阅读服务器！')
    const failMsg = JSON.stringify('❌ 同步失败: ')
    return `javascript:(function(){var c=document.cookie;var u=location.href;if(!c){alert(${noCookie});return;}fetch('${serverOrigin}/api/sources/${targetSourceId}/login-cookie',{method:'POST',mode:'cors',headers:{'Content-Type':'application/json'},body:JSON.stringify({cookie:c,url:u})}).then(function(r){return r.json()}).then(function(d){alert(${successMsg})}).catch(function(e){alert(${failMsg}+e)});})();`
  }, [sourceId])

  const handleInputChange = (key: string, val: string) => {
    setFormData(prev => ({ ...prev, [key]: val }))
  }

  const handleAction = async (actionCode?: string, isLongClick = false, allowBuiltInBrowser = true) => {
    if (!actionCode && actionCode !== '') return
    try {
      setExecuting(true)
      setExecutingAction(actionCode)
      const trimmed = actionCode.trim()
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        window.open(trimmed, '_blank', 'noopener,noreferrer')
        return
      }

      const res = await api.executeSourceLoginAction(sourceId, actionCode, formData, isLongClick)
      if (res.error) {
        // 书源脚本失败时必须显式告知，否则按钮会「看起来成功但毫无反应」
        onToast('脚本执行失败', 'error')
      } else if (res.toastMessages && res.toastMessages.length > 0) {
        res.toastMessages.forEach(msg => onToast(msg, res.success ? 'success' : 'info'))
      } else if (res.success) {
        onToast('操作成功', 'success')
      }

      if (res.openUrl) {
        // 书源 JS 通过 java.startBrowserAwait(url) 请求打开网页：在本应用内置浏览器中打开，
        // 而不是弹到外部标签页，这样登录产生的 Cookie 能直接落到书源 Credential 里。
        // 书源自生成的内联页（data:text/html;base64,…）只能由代理层在 iframe 里渲染——
        // 直接 window.open 只会开出一个空白新标签，且拿不到任何回传结果。
        if (allowBuiltInBrowser || isInlineBrowserTarget(res.openUrl)) {
          pendingBrowserActionRef.current = actionCode
          setWebViewStartUrl(res.openUrl)
          setActiveSubView('webview')
        } else {
          window.open(res.openUrl, '_blank', 'noopener,noreferrer')
        }
      }
      if (res.copyText) {
        await navigator.clipboard.writeText(res.copyText)
        onToast(`已复制 ${res.copyText} 到剪贴板`, 'info')
      }
      if (res.updatedLoginInfo) {
        setFormData(prev => ({ ...prev, ...res.updatedLoginInfo }))
      }
      if (res.reRenderUi) {
        await loadLoginUi()
      }
    } catch (err: any) {
      onToast(err.message || '执行动作失败', 'error')
    } finally {
      setExecuting(false)
      setExecutingAction(null)
    }
  }

  const handleSaveAndLogin = async () => {
    try {
      setExecuting(true)
      setExecutingAction('login(true)')
      await api.saveSourceLoginInfo(sourceId, formData)
      const res = await api.executeSourceLoginAction(sourceId, 'login(true)', formData, false)
      if (res.error) {
        onToast('脚本执行失败', 'error')
      } else if (res.toastMessages && res.toastMessages.length > 0) {
        res.toastMessages.forEach(msg => onToast(msg, res.success ? 'success' : 'info'))
      } else {
        onToast('登录信息已保存，正在尝试登录...', 'success')
      }
      if (res.openUrl) {
        pendingBrowserActionRef.current = 'login(true)'
        setWebViewStartUrl(res.openUrl)
        setActiveSubView('webview')
      }
      if (res.copyText) {
        await navigator.clipboard.writeText(res.copyText)
      }
      if (res.updatedLoginInfo) {
        setFormData(prev => ({ ...prev, ...res.updatedLoginInfo }))
      }
      if (res.reRenderUi) {
        await loadLoginUi()
      }
    } catch (err: any) {
      onToast(err.message || '保存或登录失败', 'error')
    } finally {
      setExecuting(false)
      setExecutingAction(null)
    }
  }

  const handleCopyLoginHeader = async () => {
    const header = uiResponse?.loginHeader
    if (!header) {
      onToast('当前无登录头', 'info')
      return
    }
    await navigator.clipboard.writeText(header)
    onToast('登录头 JSON 已复制到剪贴板', 'success')
    setMenuOpen(false)
  }

  const handleSaveHeader = async () => {
    try {
      setExecuting(true)
      await api.saveSourceLoginHeader(sourceId, headerEditText.trim())
      onToast('登录头已更新保存', 'success')
      setActiveSubView('form')
      await loadLoginUi()
    } catch (err: any) {
      onToast(err.message || '保存登录头失败', 'error')
    } finally {
      setExecuting(false)
    }
  }

  const handleSaveCookie = async () => {
    if (!cookieInputText.trim()) {
      onToast('请输入 Cookie 内容', 'error')
      return
    }
    try {
      setExecuting(true)
      await api.saveSourceCookie(sourceId, cookieInputText.trim())
      onToast('Cookie 已保存并更新到该书源', 'success')
      setActiveSubView('form')
      setCookieInputText('')
      await loadLoginUi()
    } catch (err: any) {
      onToast(err.message || '保存 Cookie 失败', 'error')
    } finally {
      setExecuting(false)
    }
  }

  const handleDeleteLoginHeader = async () => {
    const ok = await confirm({ message: '确定要删除该书源的登录头吗？删除后将失去自定义身份凭证。', tone: 'danger' })
    if (!ok) return
    try {
      await api.clearSourceLoginHeader(sourceId)
      onToast('登录头已删除', 'success')
      setMenuOpen(false)
      loadLoginUi()
    } catch (err: any) {
      onToast(err.message || '删除登录头失败', 'error')
    }
  }

  const handleClearLoginInfo = async () => {
    const ok = await confirm({ message: '确定要清空该书源的全部登录凭证（表单与 Cookie）吗？', tone: 'danger' })
    if (!ok) return
    try {
      await api.clearSourceLoginInfo(sourceId)
      setFormData({})
      onToast('登录凭证已彻底清空', 'success')
      setMenuOpen(false)
    } catch (err: any) {
      onToast(err.message || '清空登录凭证失败', 'error')
    }
  }

  const copyBookmarklet = async () => {
    await navigator.clipboard.writeText(bookmarkletCode)
    onToast('书签代码已复制，请在浏览器书签中新建书签并粘贴！', 'success')
  }

  const renderControl = (item: SourceLoginUiItem, index: number) => {
    const key = item.key || item.name
    const label = item.viewName || item.name
    const type = (item.type || 'text').toLowerCase()
    const value = formData[key] ?? ''

    const basisPercent = item.style?.layout_flexBasisPercent ?? -1
    let flexStyle: React.CSSProperties = {}
    if (basisPercent > 0) {
      if (basisPercent >= 0.9) {
        flexStyle = { flex: '1 1 100%', width: '100%' }
      } else if (basisPercent >= 0.4 && basisPercent <= 0.6) {
        flexStyle = { flex: '1 1 calc(50% - 8px)', minWidth: '180px' }
      } else {
        flexStyle = { flex: `1 1 ${Math.round(basisPercent * 100)}%` }
      }
    } else {
      flexStyle = { flex: item.style?.layout_flexGrow ? `${item.style.layout_flexGrow} 1 auto` : '1 1 100%', width: '100%' }
    }

    if (item.style?.layout_wrapBefore) {
      flexStyle.breakBefore = 'always'
    }

    if (type === 'button') {
      const isThisAction = executing && executingAction === item.action
      return (
        <div key={`${key}-${index}`} style={flexStyle} className="login-ui-item-btn">
          <button
            type="button"
            className={`source-login-btn primary-subtle ${isThisAction ? 'is-loading' : ''}`}
            disabled={executing}
            aria-busy={isThisAction}
            onClick={() => handleAction(item.action, false)}
            onContextMenu={e => {
              e.preventDefault()
              handleAction(item.action, true)
            }}
          >
            {isThisAction && <ButtonSpinner size={12} />}
            {label}
          </button>
        </div>
      )
    }

    if (type === 'toggle' || type === 'switch' || type === 'checkbox') {
      const isChecked = value === 'true' || value === '1'
      return (
        <div key={`${key}-${index}`} style={flexStyle} className="login-ui-item-toggle-container">
          <label className="login-ui-toggle-label">
            <span>{label}</span>
            <input
              type="checkbox"
              checked={isChecked}
              onChange={e => handleInputChange(key, e.target.checked ? 'true' : 'false')}
            />
          </label>
        </div>
      )
    }

    if (type === 'select' || type === 'dropdown') {
      const options = item.options || (item.chars ? item.chars.filter((c): c is string => c !== null) : [])
      return (
        <div key={`${key}-${index}`} style={flexStyle} className="login-ui-item-field">
          <label className="login-ui-field-label">{label}</label>
          <select
            className="login-ui-select"
            value={value}
            onChange={e => handleInputChange(key, e.target.value)}
          >
            {options.map((opt, i) => (
              <option key={`${opt}-${i}`} value={opt}>{opt}</option>
            ))}
          </select>
        </div>
      )
    }

    if (type === 'label' || type === 'textlabel') {
      return (
        <div key={`${key}-${index}`} style={flexStyle} className="login-ui-item-info">
          <div className="login-ui-info-text">{item.hint || item.default || label}</div>
        </div>
      )
    }

    const isPassword = type === 'password'
    const isShowing = showPasswords[key]
    return (
      <div key={`${key}-${index}`} style={flexStyle} className="login-ui-item-field">
        <label className="login-ui-field-label">{label}</label>
        <div className="login-ui-input-wrapper">
          <input
            type={isPassword && !isShowing ? 'password' : 'text'}
            className="login-ui-input"
            value={value}
            placeholder={item.hint || item.default || `请输入${label}`}
            onChange={e => handleInputChange(key, e.target.value)}
          />
          {isPassword && (
            <button
              type="button"
              className="login-ui-eye-btn"
              onClick={() => setShowPasswords(prev => ({ ...prev, [key]: !prev[key] }))}
              title={isShowing ? '隐藏密码' : '显示密码'}
              aria-label={isShowing ? '隐藏密码' : '显示密码'}
            >
              <Icon name={isShowing ? 'eyeOff' : 'eye'} />
            </button>
          )}
        </div>
      </div>
    )
  }

  if (activeSubView === 'header') {
    return (
      <>
        <div className="modal-backdrop" onClick={() => setActiveSubView('form')}>
          <div className="source-login-dialog http-tts-subdialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="source-login-header">
              <h3>编辑 / 填入登录头 (Login Header)</h3>
              <button type="button" className="source-login-action-btn" onClick={() => setActiveSubView('form')} aria-label="关闭">✕</button>
            </div>
            <div className="source-login-body login-subdialog-body">
              <p className="login-subdialog-hint">
                {'支持 JSON 格式（如 {"Cookie": "...", "User-Agent": "..."}）或常规 Header 键值对：'}
              </p>
              <textarea
                className="source-login-textarea"
                rows={6}
                value={headerEditText}
                placeholder='{"Authorization": "Bearer ...", "Cookie": "..."}'
                onChange={e => setHeaderEditText(e.target.value)}
              />
            </div>
            <div className="login-subdialog-footer">
              <button type="button" className="subtle-button" onClick={() => setActiveSubView('form')}>取消</button>
              <button type="button" className="primary-button" disabled={executing} onClick={handleSaveHeader}>保存登录头</button>
            </div>
          </div>
        </div>
        {onlineImport.element}
      </>
    )
  }

  if (activeSubView === 'cookie') {
    return (
      <>
        <div className="modal-backdrop" onClick={() => setActiveSubView('form')}>
          <div className="source-login-dialog http-tts-subdialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="source-login-header">
              <h3>快捷填入 Cookie</h3>
              <button type="button" className="source-login-action-btn" onClick={() => setActiveSubView('form')} aria-label="关闭">✕</button>
            </div>
            <div className="source-login-body login-subdialog-body">
              <p className="login-subdialog-hint">
                将目标网站登录后的 Cookie 字符串粘贴在下方（服务端将自动按域名持久化合并）：
              </p>
              <textarea
                className="source-login-textarea"
                rows={5}
                value={cookieInputText}
                placeholder="token=xxxx; uid=12345; session=yyyy"
                onChange={e => setCookieInputText(e.target.value)}
              />
            </div>
            <div className="login-subdialog-footer">
              <button type="button" className="subtle-button" onClick={() => setActiveSubView('form')}>取消</button>
              <button type="button" className="primary-button" disabled={executing} onClick={handleSaveCookie}>保存 Cookie</button>
            </div>
          </div>
        </div>
        {onlineImport.element}
      </>
    )
  }

  if (activeSubView === 'bookmarklet') {
    return (
      <>
        <div className="modal-backdrop" onClick={() => setActiveSubView('form')}>
          <div className="source-login-dialog http-tts-subdialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="source-login-header">
              <h3>一键同步书签 (Bookmarklet)</h3>
              <button type="button" className="source-login-action-btn" onClick={() => setActiveSubView('form')} aria-label="关闭">✕</button>
            </div>
            <div className="source-login-body login-subdialog-body">
              <p className="login-subdialog-hint">
                在新标签页打开目标小说网站完成登录后，只需在书签栏点击一下此书签，当前站点的 Cookie / Token 即可秒级自动同步回阅读服务器！
              </p>
              <div className="login-bookmarklet-steps">
                <span className="direct-cookie-card__label">
                  使用方法：
                </span>
                <ol>
                  <li>点击下方按钮复制书签代码；</li>
                  <li>在浏览器书签栏新建书签，网址处粘贴该代码；</li>
                  <li>在新页面登录网站后，直接点击该书签即可一键回传。</li>
                </ol>
              </div>
              <textarea
                className="source-login-textarea login-bookmarklet-code"
                rows={4}
                readOnly
                value={bookmarkletCode}
              />
            </div>
            <div className="login-subdialog-footer">
              <button type="button" className="subtle-button" onClick={() => setActiveSubView('form')}>关闭</button>
              <button type="button" className="primary-button" onClick={copyBookmarklet}>复制书签代码</button>
            </div>
          </div>
        </div>
        {onlineImport.element}
      </>
    )
  }

  if (activeSubView === 'webview') {
    return (
      <>
        <SourceWebViewModal
          sourceId={sourceId}
          sourceName={sourceName}
          startUrl={webViewStartUrl}
          onClose={() => setActiveSubView('form')}
          onToast={onToast}
          onSettingsSaved={() => {
            pendingBrowserActionRef.current = null
            void loadLoginUi()
          }}
          onLoggedIn={async () => {
            await loadLoginUi()
            const pending = pendingBrowserActionRef.current
            if (pending) {
              pendingBrowserActionRef.current = null
              await handleAction(pending, false, false)
            }
          }}
          onImportOnline={(url, kind) => { void onlineImport.start(url, kind) }}
        />
        {onlineImport.element}
      </>
    )
  }

  return (
    <>
    <div className={`modal-backdrop ${webViewOpen ? 'is-blurless' : ''}`} onClick={onClose}>
      <div className="source-login-dialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="source-login-header">
          <div className="source-login-title-group">
            <h3 className="source-login-title">{`登录书源: ${sourceName}`}</h3>
            {uiResponse?.sourceVariable && (
              <span className="source-login-subtitle" title={uiResponse.sourceVariable}>
                {'已关联变量'}
              </span>
            )}
          </div>
          <div className="source-login-actions">
            <button
              type="button"
              className="source-login-action-btn"
              title="内置浏览器模拟登录 (推荐)"
              onClick={openBuiltInBrowser}
            >
              🖥
            </button>
            <button
              type="button"
              className={`source-login-action-btn primary ${executing && executingAction === 'login(true)' ? 'is-loading' : ''}`}
              title="保存并尝试登录"
              disabled={executing || loading}
              aria-busy={executing && executingAction === 'login(true)'}
              onClick={handleSaveAndLogin}
            >
              {executing && executingAction === 'login(true)' ? <ButtonSpinner size={12} /> : '✓'}
            </button>
            <div className="source-login-menu-container">
              <button
                type="button"
                className="source-login-action-btn"
                title="更多高级凭据操作"
                onClick={() => setMenuOpen(prev => !prev)}
              >
                ⋮
              </button>
              {menuOpen && (
                <div className="source-login-dropdown-menu">
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => {
                      setHeaderEditText(uiResponse?.loginHeader || '')
                      setActiveSubView('header')
                      setMenuOpen(false)
                    }}
                  >
                    编辑登录头 (Login Header)
                  </button>
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => {
                      setActiveSubView('cookie')
                      setMenuOpen(false)
                    }}
                  >
                    快捷填入 Cookie
                  </button>
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => {
                      setActiveSubView('bookmarklet')
                      setMenuOpen(false)
                    }}
                  >
                    一键同步书签 (Bookmarklet)
                  </button>
                  {uiResponse?.loginHeader && (
                    <button type="button" className="subtle-button" onClick={handleCopyLoginHeader}>
                      复制当前登录头
                    </button>
                  )}
                  <button type="button" className="danger-text subtle-button" onClick={handleDeleteLoginHeader}>
                    删除登录头
                  </button>
                  <button type="button" className="danger-text subtle-button" onClick={handleClearLoginInfo}>
                    彻底清空全部凭据
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              className="source-login-action-btn"
              title="关闭"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        <div className="source-login-body">
          {loading ? (
            <div className="login-ui-loading">正在加载登录界面...</div>
          ) : !uiResponse?.loginUi || uiResponse.loginUi.length === 0 ? (
            <div className="login-direct-wrap">
              <div className="login-direct-head">
                <span className="login-direct-hint">
                  该书源未定义可视化登录表单 UI，您可使用以下方式完成鉴权：
                </span>
                {uiResponse?.loginUrl && (
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={openBuiltInBrowser}
                  >
                    内置浏览器模拟登录
                  </button>
                )}
              </div>

              <div className="direct-cookie-card">
                <div className="direct-cookie-card__head">
                  <label className="direct-cookie-card__label">
                    粘贴 Cookie / Token (支持 JSON / 键值对)
                  </label>
                  <span className="direct-cookie-card__note">
                    支持 Cookie-Editor 导出的 JSON
                  </span>
                </div>
                <textarea
                  className="source-login-textarea"
                  rows={5}
                  value={cookieInputText}
                  placeholder="直接粘贴 Cookie 字符串（k1=v1; k2=v2）或 Cookie-Editor 导出的 JSON 数组"
                  onChange={e => setCookieInputText(e.target.value)}
                />
                <div className="direct-cookie-card__footer">
                  <div className="direct-cookie-card__links">
                    <button
                      type="button"
                      className="subtle-button"
                      onClick={() => setActiveSubView('bookmarklet')}
                    >
                      一键同步书签
                    </button>
                    {uiResponse?.loginHeader && (
                      <button
                        type="button"
                        className="subtle-button danger-text"
                        onClick={handleDeleteLoginHeader}
                      >
                        清除已存凭据
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={executing || !cookieInputText.trim()}
                    onClick={handleSaveCookie}
                  >
                    {executing ? '保存中...' : '保存 Cookie'}
                  </button>
                </div>
              </div>

              {uiResponse?.loginHeader && (
                <div className="login-persisted-header">
                  <div className="login-persisted-header__title">当前书源已持久化登录头 (Login Header)</div>
                  <div className="login-persisted-header__value">
                    {uiResponse.loginHeader}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <form
              className="source-login-flex-form"
              onSubmit={e => {
                e.preventDefault()
                handleSaveAndLogin()
              }}
            >
              <div className="login-ui-item-btn">
                <button
                  type="button"
                  className="primary-button"
                  onClick={openBuiltInBrowser}
                >
                  内置浏览器模拟登录 (推荐)
                </button>
              </div>
              {uiResponse.loginUi.map((item, idx) => renderControl(item, idx))}
            </form>
          )}
        </div>
      </div>
    </div>
    {onlineImport.element}
    </>
  )
}

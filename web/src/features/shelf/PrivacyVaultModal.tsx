import React, { FormEvent, useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { api, type BookshelfItem, type VaultStatus } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { BookCover } from '../../BookCover'
import { Icon } from '../../icons'
import { toast } from '../../Toast'
import { useConfirm } from '../../ui/ConfirmDialog'
import { useEscapeKey } from '../../ui/useEscapeKey'

export function PrivacyVaultModal({
  theme,
  onClose,
  onOpenBook,
  onChanged,
}: {
  theme?: ReaderTheme
  onClose: () => void
  onOpenBook: (book: BookshelfItem) => void
  onChanged: () => Promise<void> | void
}) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  useEscapeKey(true, onClose)

  const [status, setStatus] = useState<VaultStatus | null>(null)
  const [books, setBooks] = useState<BookshelfItem[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Unlock / setup / change password forms
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [mode, setMode] = useState<'main' | 'changePassword' | 'disablePassword'>('main')
  const [currentPassword, setCurrentPassword] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const next = await api.vaultStatus()
      setStatus(next)
      if (next.hasPassword && next.unlocked) {
        const list = await api.vaultBooks()
        setBooks(list)
      } else {
        setBooks([])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.vaultLoadFailed', '加载隐私空间失败'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleSetupPassword = async (e: FormEvent) => {
    e.preventDefault()
    if (password.length < 4) {
      setError(t('shelf.vaultPasswordTooShort', '密码至少需要 4 位字符'))
      return
    }
    if (password !== confirmPassword) {
      setError(t('shelf.vaultPasswordMismatch', '两次输入的密码不一致'))
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.setVaultPassword(password)
      setPassword('')
      setConfirmPassword('')
      toast.success(t('shelf.vaultPasswordSet', '隐私空间密码已设置并解锁'))
      await refresh()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.vaultPasswordSaveFailed', '设置密码失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault()
    if (!password) return
    setBusy(true)
    setError('')
    try {
      await api.unlockVault(password)
      setPassword('')
      await refresh()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.vaultUnlockFailed', '密码不正确'))
    } finally {
      setBusy(false)
    }
  }

  const handleLock = async () => {
    setBusy(true)
    try {
      await api.lockVault()
      setBooks([])
      setMode('main')
      toast.info(t('shelf.vaultLocked', '隐私空间已锁定'))
      await refresh()
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.vaultLockFailed', '锁定失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault()
    if (password.length < 4) {
      setError(t('shelf.vaultPasswordTooShort', '密码至少需要 4 位字符'))
      return
    }
    if (password !== confirmPassword) {
      setError(t('shelf.vaultPasswordMismatch', '两次输入的密码不一致'))
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.setVaultPassword(password, currentPassword)
      setCurrentPassword('')
      setPassword('')
      setConfirmPassword('')
      setMode('main')
      toast.success(t('shelf.vaultPasswordUpdated', '隐私空间密码已更新'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.vaultPasswordSaveFailed', '修改密码失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleClearPassword = async (e: FormEvent) => {
    e.preventDefault()
    const ok = await confirm({
      message: t('shelf.vaultDisableConfirm', '关闭隐私空间密码后，当前隐藏的书籍会自动移回普通书架。确定继续吗？'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      await api.clearVaultPassword(currentPassword)
      setCurrentPassword('')
      setMode('main')
      toast.success(t('shelf.vaultDisabled', '隐私空间已关闭，书籍已移回普通书架'))
      await refresh()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.vaultUnlockFailed', '密码不正确'))
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveFromVault = async (book: BookshelfItem) => {
    setBusy(true)
    try {
      await api.setBooksVault([{ sourceId: book.sourceId, bookUrl: book.bookUrl }], false)
      toast.success(t('shelf.removedFromVault', '已移出隐私空间'))
      await refresh()
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.vaultActionFailed', '隐私空间操作失败'))
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <div className={`modal-backdrop top-layer-modal-backdrop${theme ? ` theme-${theme}` : ''}`} onClick={onClose}>
      <div className="group-manage-modal" style={{ maxWidth: 560 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shelf.privacyVault', '隐私空间')}>
        <header className="group-manage-header">
          <div>
            <span className="section-kicker">{t('shelf.privacyVaultKicker', '私密书架')}</span>
            <h2>
              <Icon name="lock" width={18} height={18} />{' '}
              {t('shelf.privacyVault', '隐私空间')}
            </h2>
          </div>
          <button type="button" className="subtle-button close-btn" onClick={onClose} aria-label={t('common.close', '关闭')}>
            <Icon name="close" />
          </button>
        </header>

        <div className="group-manage-body">
          {loading && !status ? (
            <p className="group-list-empty">{t('common.loading', '加载中…')}</p>
          ) : !status?.hasPassword ? (
            <form onSubmit={handleSetupPassword} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
                {t('shelf.vaultSetupHint', '为隐私空间设置独立访问密码（至少 4 位）。移入隐私空间的书籍会在书架、搜索与书签中隐藏，仅解锁后可见。')}
              </p>
              <input
                type="password"
                className="rule-form-input"
                placeholder={t('shelf.vaultNewPasswordPlaceholder', '输入隐私空间密码（至少 4 位）')}
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoFocus
                disabled={busy}
              />
              <input
                type="password"
                className="rule-form-input"
                placeholder={t('shelf.vaultConfirmPasswordPlaceholder', '再次确认密码')}
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                disabled={busy}
              />
              {error && <p className="form-error" style={{ margin: 0 }}>{error}</p>}
              <button type="submit" className="primary-button" disabled={busy || password.length < 4}>
                {busy ? t('common.saving', '保存中…') : t('shelf.vaultSetPasswordBtn', '设置密码并启用')}
              </button>
            </form>
          ) : !status.unlocked ? (
            <form onSubmit={handleUnlock} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
                {t('shelf.vaultUnlockHint', '当前隐私空间内共有 {{count}} 本书，请输入独立密码解锁查看。', { count: status.bookCount })}
              </p>
              <input
                type="password"
                className="rule-form-input"
                placeholder={t('shelf.vaultEnterPasswordPlaceholder', '输入隐私空间密码')}
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoFocus
                disabled={busy}
              />
              {error && <p className="form-error" style={{ margin: 0 }}>{error}</p>}
              <button type="submit" className="primary-button" disabled={busy || !password}>
                {busy ? t('common.loading', '验证中…') : t('shelf.vaultUnlockBtn', '解锁隐私空间')}
              </button>
            </form>
          ) : mode === 'changePassword' ? (
            <form onSubmit={handleChangePassword} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                type="password"
                className="rule-form-input"
                placeholder={t('shelf.vaultCurrentPasswordPlaceholder', '输入当前密码')}
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                autoFocus
                disabled={busy}
              />
              <input
                type="password"
                className="rule-form-input"
                placeholder={t('shelf.vaultNewPasswordPlaceholder', '输入新密码（至少 4 位）')}
                value={password}
                onChange={e => setPassword(e.target.value)}
                disabled={busy}
              />
              <input
                type="password"
                className="rule-form-input"
                placeholder={t('shelf.vaultConfirmPasswordPlaceholder', '再次确认新密码')}
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                disabled={busy}
              />
              {error && <p className="form-error" style={{ margin: 0 }}>{error}</p>}
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="primary-button" disabled={busy || password.length < 4}>
                  {t('common.save', '保存')}
                </button>
                <button type="button" className="subtle-button" onClick={() => { setMode('main'); setError('') }}>
                  {t('common.cancel', '取消')}
                </button>
              </div>
            </form>
          ) : mode === 'disablePassword' ? (
            <form onSubmit={handleClearPassword} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
                {t('shelf.vaultDisableHint', '验证当前密码后将关闭隐私空间，所有隐藏书籍会恢复到普通书架。')}
              </p>
              <input
                type="password"
                className="rule-form-input"
                placeholder={t('shelf.vaultCurrentPasswordPlaceholder', '输入当前密码')}
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                autoFocus
                disabled={busy}
              />
              {error && <p className="form-error" style={{ margin: 0 }}>{error}</p>}
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="primary-button" disabled={busy || !currentPassword}>
                  {t('shelf.vaultConfirmDisable', '确认关闭')}
                </button>
                <button type="button" className="subtle-button" onClick={() => { setMode('main'); setError('') }}>
                  {t('common.cancel', '取消')}
                </button>
              </div>
            </form>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontSize: 13, color: 'var(--muted)' }}>
                  {t('shelf.vaultUnlockedCount', '已解锁 · 共 {{count}} 本隐藏书籍', { count: books.length })}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="subtle-button" onClick={() => { setMode('changePassword'); setError('') }}>
                    {t('shelf.vaultChangePassword', '修改密码')}
                  </button>
                  <button type="button" className="subtle-button" onClick={() => { setMode('disablePassword'); setError('') }}>
                    {t('shelf.vaultDisable', '关闭空间')}
                  </button>
                  <button type="button" className="subtle-button" disabled={busy} onClick={() => void handleLock()}>
                    <Icon name="lock" width={14} height={14} /> {t('shelf.vaultLockBtn', '立即锁定')}
                  </button>
                </div>
              </div>

              {books.length === 0 ? (
                <p className="group-list-empty">
                  {t('shelf.vaultEmptyTip', '隐私空间暂无书籍。可在书架「批量管理」或书籍详情页右上角菜单中将书籍移入。')}
                </p>
              ) : (
                <div className="group-list">
                  {books.map(book => (
                    <div key={`${book.sourceId}::${book.bookUrl}`} className="group-item-row" style={{ gap: 10 }}>
                      <div style={{ width: 34, height: 46, borderRadius: 4, overflow: 'hidden', flexShrink: 0 }}>
                        <BookCover coverKey={book.coverKey} coverUrl={book.coverUrl} name={book.name} fallbackClassName="cover-fallback" />
                      </div>
                      <div className="group-item-info" style={{ minWidth: 0, flex: 1 }}>
                        <span className="group-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{book.name}</span>
                        <span className="group-item-count">{book.author || t('common.unknownAuthor', '未知作者')}</span>
                      </div>
                      <div className="group-item-actions">
                        <button
                          type="button"
                          className="subtle-button"
                          onClick={() => {
                            onClose()
                            onOpenBook(book)
                          }}
                        >
                          {t('shelf.continueReading', '阅读')}
                        </button>
                        <button
                          type="button"
                          className="subtle-button"
                          disabled={busy}
                          onClick={() => void handleRemoveFromVault(book)}
                        >
                          {t('shelf.removeFromVault', '移出')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="group-manage-footer">
          <button type="button" className="subtle-button" onClick={onClose}>{t('common.done', '完成')}</button>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}

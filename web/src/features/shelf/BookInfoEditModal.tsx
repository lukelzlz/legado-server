import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { api, type BookGroup, type BookshelfItem, type SearchResult, type SearchStreamEvent, streamSearch } from '../../api'
import type { ReaderTheme } from '../../readerSettings'
import { Icon } from '../../icons'
import { ButtonSpinner } from '../../ButtonSpinner'
import { toast } from '../../Toast'
import { sanitizeImageUrl } from '../../sourceImport'
import { imageCandidates } from '../../imageUrls'
import { BookCover } from '../../BookCover'
import { useEscapeKey } from '../../ui/useEscapeKey'
import { readCustomVariable } from './shelfHelpers'

export function BookInfoEditModal({
  item,
  groups,
  theme,
  onSaved,
  onClose,
}: {
  item: BookshelfItem
  groups: BookGroup[]
  theme?: ReaderTheme
  onSaved: (updated: BookshelfItem) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(item.name)
  const [author, setAuthor] = useState(item.author || '')
  const [groupName, setGroupName] = useState<string | undefined>(item.groupName)
  const [bookKind, setBookKind] = useState(item.bookKind || 'novel')
  const [intro, setIntro] = useState(item.intro || '')
  const [coverUrl, setCoverUrl] = useState<string | null>(item.coverUrl || null) // null = 未改动；'' = 清空；字符串 = URL
  const [uploadedCoverKey, setUploadedCoverKey] = useState<string | null>(null)
  const [uploadingCover, setUploadingCover] = useState(false)
  const [alternateSources, setAlternateSources] = useState<SearchResult[]>(item.alternateSources || [])
  // 简介使用 autoGrow，禁止出现内部滚动条；封面链接改用单行 input[type="url"]。
  const introTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  // 书籍变量里的 `custom` 值（听书音色/朗读者）。初值来自书架条目携带的 `variable` JSON。
  const [customVariable, setCustomVariable] = useState(() => readCustomVariable(item.variable))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  useEscapeKey(!saving, onClose)

  // In-modal online search completion states
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchKeyword, setSearchKeyword] = useState(item.name)
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [searchProgress, setSearchProgress] = useState<SearchStreamEvent | null>(null)
  const [searchError, setSearchError] = useState('')
  const searchSocketRef = useRef<WebSocket | null>(null)

  const stopSearch = useCallback(() => {
    if (searchSocketRef.current) {
      searchSocketRef.current.close()
      searchSocketRef.current = null
    }
    setSearching(false)
  }, [])

  useEffect(() => {
    return () => {
      if (searchSocketRef.current) {
        searchSocketRef.current.close()
        searchSocketRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const fields = [introTextareaRef.current]
      .filter((el): el is HTMLTextAreaElement => el !== null)
    const grow = (el: HTMLTextAreaElement) => {
      el.style.height = 'auto'
      // scrollHeight 不含边框；border-box 下直接设 height=scrollHeight 会永远少 2px，
      // 最后一行底部被裁掉（用户报「还是不全」）。补上边框高度。
      const border = el.offsetHeight - el.clientHeight
      el.style.height = `${el.scrollHeight + border}px`
    }
    fields.forEach(grow)
    // 弹窗 body 出现滚动条后，textarea 的可用宽度会变窄、内容重新折行；
    // 只在挂载时量一次 scrollHeight 会把最后几行永久裁掉（测试/截图复现）。
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => fields.forEach(grow)
      window.addEventListener('resize', onResize)
      return () => window.removeEventListener('resize', onResize)
    }
    const lastWidths = new WeakMap<Element, number>()
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const el = entry.target as HTMLTextAreaElement
        const width = el.clientWidth
        if (lastWidths.get(el) === width) continue
        lastWidths.set(el, width)
        grow(el)
      }
    })
    fields.forEach(el => {
      lastWidths.set(el, el.clientWidth)
      observer.observe(el)
    })
    return () => observer.disconnect()
  }, [intro])

  const handleStartSearch = useCallback((overrideKeyword?: string) => {
    const kw = (overrideKeyword ?? searchKeyword).trim()
    if (!kw) {
      setSearchError(t('library.inputKeyword', '请输入搜索关键词'))
      return
    }

    stopSearch()
    setSearching(true)
    setSearchError('')
    setSearchResults([])
    setSearchProgress(null)

    const socket = streamSearch(
      kw,
      undefined,
      event => {
        if (event.type === 'start' || event.type === 'progress' || event.type === 'done') {
          setSearchProgress(event)
        }
        if (event.type === 'results' && event.results.length > 0) {
          setSearchResults(prev => {
            const existingKeys = new Set(prev.map(r => `${r.sourceId}\u0000${r.bookUrl}`))
            const fresh = event.results.filter(r => !existingKeys.has(`${r.sourceId}\u0000${r.bookUrl}`))
            return fresh.length > 0 ? [...prev, ...fresh] : prev
          })
        }
        if (event.type === 'done') {
          setSearching(false)
        }
      },
      err => {
        setSearchError(err)
        setSearching(false)
      },
      () => {
        setSearching(false)
      }
    )
    searchSocketRef.current = socket
  }, [searchKeyword, stopSearch, t])

  const handleApplyCandidate = useCallback((candidate: SearchResult) => {
    // 「封面换源」只换封面：书名/作者/简介都不能顺手改掉（用户纠正：选用候选后作者也被改了）。
    const nextCover = sanitizeImageUrl(candidate.coverUrl)
    if (!nextCover) {
      toast.error(t('shelf.candidateNoCover', '该候选没有可用封面，请换一个'))
      return
    }
    setUploadedCoverKey(null)
    setCoverUrl(nextCover)
    // Merge candidate and all search results into alternateSources
    setAlternateSources(prev => {
      const existing = new Set(prev.map(s => `${s.sourceId}\u0000${s.bookUrl}`))
      const toAdd: SearchResult[] = []
      const candKey = `${candidate.sourceId}\u0000${candidate.bookUrl}`
      if (!existing.has(candKey)) {
        toAdd.push(candidate)
        existing.add(candKey)
      }
      for (const r of searchResults) {
        const k = `${r.sourceId}\u0000${r.bookUrl}`
        if (!existing.has(k)) {
          toAdd.push(r)
          existing.add(k)
        }
      }
      return [...toAdd, ...prev]
    })
    toast.success(t('shelf.appliedCandidateInfo', '已选用来自【{{source}}】的封面', { source: candidate.sourceId }))
  }, [searchResults, t])

  const candidateCovers = useMemo(() => {
    const map = new Map<string, { sourceId: string; coverUrl: string }>()
    for (const alt of alternateSources) {
      const url = sanitizeImageUrl(alt.coverUrl)
      if (url && !map.has(url)) {
        map.set(url, { sourceId: alt.sourceId, coverUrl: url })
      }
    }
    return Array.from(map.values())
  }, [alternateSources])

  // 封面预览的候选链：本地副本 → 原外链 → 候选书源封面，按 onError 逐级回退。
  // 外链失效（图床过期/防盗链）时不能直接变成裂图或空白；都失败才退回文字占位。
  const previewSources = useMemo(() => {
    const urls: string[] = []
    const push = (candidate: string | null | undefined) => {
      const url = sanitizeImageUrl(candidate)
      if (url && !urls.includes(url)) urls.push(url)
    }
    // 外链统一走服务端图片代理（再回退原始 HTTPS），解决混合内容 / 防盗链 / 证书问题。
    const pushExternal = (candidate: string | null | undefined) => {
      for (const url of imageCandidates(candidate)) {
        if (!urls.includes(url)) urls.push(url)
      }
    }
    if (uploadedCoverKey) {
      push(api.cover(uploadedCoverKey))
      return urls
    }
    if (coverUrl === '') return urls
    const changed = coverUrl !== null && coverUrl !== item.coverUrl
    // 用户刚选/刚填的新封面优先；失败后再回退到原封面。
    if (changed) pushExternal(coverUrl)
    push(item.coverKey ? api.cover(item.coverKey) : null)
    pushExternal(item.coverUrl)
    for (const alt of alternateSources) pushExternal(alt.coverUrl)
    if (!changed) pushExternal(coverUrl)
    return urls
  }, [uploadedCoverKey, coverUrl, item.coverKey, item.coverUrl, alternateSources])
  const [previewIndex, setPreviewIndex] = useState(0)
  useEffect(() => {
    setPreviewIndex(0)
  }, [previewSources])
  const previewSrc = previewSources[previewIndex] ?? null

  const handleUploadCover = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const validExtensions = /\.(jpe?g|png|webp|gif|bmp)$/i
    if (!file.type.startsWith('image/') && !validExtensions.test(file.name)) {
      toast.error(t('shelf.coverFileLimitHint', '支持 JPG、PNG、WebP、GIF、BMP 格式，最大 5MB'))
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t('shelf.coverFileLimitHint', '支持 JPG、PNG、WebP、GIF、BMP 格式，最大 5MB'))
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    setUploadingCover(true)
    try {
      const res = await api.uploadCover(file)
      setUploadedCoverKey(res.coverKey)
      setCoverUrl(null) // clear external text url since we now have uploaded key
      toast.success(t('shelf.coverUploadSuccess', '封面上传成功'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('shelf.uploadCoverFailed', '上传封面失败'))
    } finally {
      setUploadingCover(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSave = async (e: FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError(t('shelf.bookTitleEmptyError', '书名不能为空'))
      return
    }

    setSaving(true)
    setError('')
    try {
      // 不要把本服务自己的封面接口地址当"外部封面地址"回写。
      // 之前 coverUrl 为空时会回退到 api.cover(coverKey)，于是存回 `/api/covers/<自己的 key>`，
      // 形成自引用（SESSION-027）。封面本来就由 coverKey 表达，这里只提交真实外部 URL。
      // 三种情形必须区分开（服务端语义：缺省=保留，空串=清除）：
      //   ① 用户没动过封面（coverUrl === null）⇒ 提交 undefined，服务端保留原值。
      //      原实现这里区分不开，于是「只改书名点保存」会把 cover_url 抹成 NULL。
      //   ② 用户点了「清除封面」（coverUrl === ''）⇒ 必须显式提交空串，否则清除不掉
      //      （空串会被下面的 externalCover 折成 undefined，看起来像「没动过」）。
      //   ③ 用户填了外部地址 ⇒ 提交该地址；若它是本服务自己的 /api/covers/<key>（自引用），
      //      则不提交 —— 封面本来就由 coverKey 表达（SESSION-027）。
      const externalCover = coverUrl && !coverUrl.startsWith('/api/covers/') ? coverUrl : undefined
      const coverUrlField = uploadedCoverKey ? undefined : coverUrl === null ? undefined : coverUrl === '' ? '' : externalCover
      const coverKeyField = uploadedCoverKey || (coverUrl === '' ? '' : undefined)
      const updated = await api.updateBookshelfInfo({
        sourceId: item.sourceId,
        bookUrl: item.bookUrl,
        name: trimmedName,
        author: author.trim() || undefined,
        coverUrl: coverUrlField,
        coverKey: coverKeyField,
        groupName: groupName || undefined,
        alternateSources,
        bookKind,
        intro,
        // 书籍变量里的 `custom`（Legado 的 `putCustomVariable`）：有声书用它切换朗读者/音色。
        // 始终提交当前值 —— "清空输入框"本身就是一个有意义的操作（下次用默认音色）。
        customVariable,
      })
      toast.success(t('shelf.bookInfoUpdated', '《{{name}}》信息已更新', { name: updated.name }))
      onSaved(updated)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('shelf.bookInfoUpdateFailed', '更新书籍信息失败'))
    } finally {
      setSaving(false)
    }
  }

  const content = (
    <div className={`modal-backdrop top-layer-modal-backdrop${theme ? ` theme-${theme}` : ''}`} onClick={saving ? undefined : onClose}>
      <div
        className="book-info-edit-modal"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('shelf.editBookWithTitle', '编辑书籍信息: {{name}}', { name: item.name })}
      >
        <form onSubmit={handleSave} className="book-info-edit-form">
          <header className="edit-topbar">
            <h2 className="edit-title">{t('shelf.editBookInfo', '书籍信息编辑')}</h2>
            <button
              type="button"
              className="subtle-button close-btn"
              disabled={saving}
              onClick={onClose}
              aria-label={t('common.close', '关闭')}
              title={t('common.close', '关闭')}
            >
              <Icon name="close" />
            </button>
          </header>

          <div className="book-info-edit-body edit-body">

            <div className="edit-cover-row">
              <div className="edit-cover-preview-box">
                {previewSrc ? (
                  <img
                    src={previewSrc}
                    alt={t('shelf.coverPreview', '封面预览')}
                    referrerPolicy="no-referrer"
                    onError={() => setPreviewIndex(current => current + 1)}
                  />
                ) : (
                  <div className="edit-cover-fallback">
                    <span>{name.trim().slice(0, 1) || t('common.bookChar', '书')}</span>
                  </div>
                )}
              </div>
              <div className="edit-cover-side">
                <div className="edit-cover-actions">
                  <button
                    type="button"
                    className={`edit-cover-action meta-search-toggle-btn ${searchOpen ? 'active' : ''}`}
                    onClick={() => {
                      const next = !searchOpen
                      setSearchOpen(next)
                      if (next && searchResults.length === 0 && !searching) {
                        handleStartSearch(searchKeyword || name)
                      }
                    }}
                    title={t('shelf.coverResync', '封面换源')}
                  >
                    <Icon name="image" />
                    <span>{t('shelf.coverResync', '封面换源')}</span>
                    {item.sourceId === 'loc_book' && (!item.author || candidateCovers.length === 0) && (
                      <span className="meta-search-badge">{t('common.recommended', '推荐')}</span>
                    )}
                  </button>
                  <input
                    type="file"
                    ref={fileInputRef}
                    style={{ display: 'none' }}
                    accept="image/jpeg,image/png,image/webp,image/gif,image/bmp,.jpg,.jpeg,.png,.webp,.gif,.bmp"
                    onChange={handleUploadCover}
                  />
                  <button
                    type="button"
                    className={`edit-cover-action upload-cover-btn ${uploadingCover ? 'is-loading' : ''}`}
                    disabled={uploadingCover}
                    aria-busy={uploadingCover}
                    onClick={() => fileInputRef.current?.click()}
                    title={t('shelf.coverFileLimitHint', '支持 JPG、PNG、WebP、GIF、BMP 格式，最大 5MB')}
                  >
                    {uploadingCover ? <ButtonSpinner size={12} /> : <Icon name="upload" />}
                    <span>{uploadingCover ? t('shelf.uploadingCover', '正在上传封面...') : t('shelf.localCover', '本地封面')}</span>
                  </button>
                  <button
                    type="button"
                    className="edit-cover-action reset-cover-btn"
                    onClick={() => {
                      setUploadedCoverKey(null)
                      setCoverUrl(item.coverUrl || null)
                    }}
                    title={t('shelf.resetCover', '重置封面')}
                  >
                    <Icon name="refresh" />
                    <span>{t('shelf.resetCover', '重置封面')}</span>
                  </button>
                </div>
                <label className="edit-type-field">
                  <span>{t('shelf.bookType', '书籍类型')}</span>
                  <select
                    value={bookKind}
                    onChange={e => setBookKind(e.target.value)}
                    disabled={item.bookKind === 'local'}
                    className="edit-select-input"
                  >
                    <option value="novel">{t('shelf.bookTypeNovel', '文本')}</option>
                    <option value="comic">{t('shelf.bookTypeComic', '漫画')}</option>
                    <option value="audio">{t('shelf.bookTypeAudio', '有声书')}</option>
                    {item.bookKind === 'local' && <option value="local">{t('shelf.bookTypeLocal', '本地')}</option>}
                  </select>
                </label>
              </div>
            </div>

            {(searchOpen || searching) && (
              <div className="meta-search-container edit-meta-search">
                <div className="meta-search-bar">
                  <div className="input-with-icon meta-search-input-wrap">
                    <Icon name="search" />
                    <input
                      type="text"
                      placeholder={t('shelf.metaSearchPlaceholder', '输入小说名称搜索网络书源...')}
                      value={searchKeyword}
                      onChange={e => setSearchKeyword(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleStartSearch()
                        }
                      }}
                    />
                  </div>
                  {searching ? (
                    <button
                      type="button"
                      className="subtle-button meta-search-btn stop-btn is-loading"
                      onClick={stopSearch}
                      aria-busy="true"
                    >
                      <ButtonSpinner size={12} />
                      <span>{t('common.pause', '停止')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary-button meta-search-btn"
                      onClick={() => handleStartSearch()}
                    >
                      <Icon name="search" />
                      <span>{t('common.search', '搜索')}</span>
                    </button>
                  )}
                </div>

                {searchProgress && (
                  <div className="meta-search-progress-bar">
                    <div className="meta-search-progress-text">
                      <span>
                        {t('shelf.metaSearchProgress', '已检索 {{completed}}/{{total}} 个书源{{matchedText}}', {
                          completed: searchProgress.completedSources,
                          total: searchProgress.totalSources,
                          matchedText: searchProgress.matchedSources > 0 ? t('shelf.metaSearchMatched', ' · 命中 {{count}} 个', { count: searchProgress.matchedSources }) : '',
                        })}
                      </span>
                      <span className="meta-search-count-pill">
                        {t('shelf.metaSearchResultsCount', '共 {{count}} 条结果', { count: searchResults.length })}
                      </span>
                    </div>
                    <div className="meta-progress-track">
                      <div
                        className="meta-progress-fill"
                        style={{
                          width: `${searchProgress.totalSources > 0 ? (searchProgress.completedSources / searchProgress.totalSources) * 100 : 0}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {searchError && <div className="meta-search-error-msg">{searchError}</div>}

                {searchResults.length > 0 ? (
                  <div className="meta-search-results-list">
                    {searchResults.map((cand, idx) => {
                      const candCover = sanitizeImageUrl(cand.coverUrl)
                      const isChosen = !!candCover && candCover === sanitizeImageUrl(coverUrl)
                      return (
                        <div key={`${cand.sourceId}_${cand.bookUrl}_${idx}`} className={`meta-search-card ${isChosen ? 'chosen' : ''}`}>
                          <div className="meta-search-card-cover">
                            <BookCover
                              coverUrl={cand.coverUrl}
                              name={cand.name}
                              fallbackClassName="meta-cover-fallback"
                            />
                          </div>
                          <div className="meta-search-card-info">
                            <div className="meta-search-card-title-row">
                              <strong className="meta-search-card-name" title={cand.name}>{cand.name}</strong>
                              <span className="meta-search-card-source">{cand.sourceId}</span>
                            </div>
                            <div className="meta-search-card-author">
                              {t('shelf.author', '作者')}：<span>{cand.author || t('common.unknownAuthor', '未知作者')}</span>
                            </div>
                            {cand.intro && (
                              <p className="meta-search-card-intro" title={cand.intro}>
                                {cand.intro}
                              </p>
                            )}
                          </div>
                          <div className="meta-search-card-action">
                            <button
                              type="button"
                              className={`subtle-button meta-apply-btn ${isChosen ? 'applied' : ''}`}
                              onClick={() => handleApplyCandidate(cand)}
                              title={t('shelf.applyCandidateTitle', '采用此候选的封面')}
                            >
                              <Icon name={isChosen ? 'check' : 'plus'} />
                              <span>{isChosen ? t('shelf.appliedCandidate', '已选用') : t('shelf.applyCandidate', '选用')}</span>
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : !searching && searchProgress?.completedSources ? (
                  <div className="meta-search-empty-tip">
                    {t('shelf.metaSearchEmpty', '未检索到匹配结果，可尝试修改搜索关键词后再次检索')}
                  </div>
                ) : null}
              </div>
            )}

            <div className="edit-fields-section">
              <label className="edit-form-label">
                <span>{t('shelf.bookTitle', '书名')} <span className="required-mark">*</span></span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder={t('shelf.bookTitleRequired', '请输入书名')}
                />
              </label>

              <label className="edit-form-label">
                <span>{t('shelf.author', '作者')}</span>
                <input
                  type="text"
                  value={author}
                  onChange={e => setAuthor(e.target.value)}
                  placeholder={t('shelf.authorOptional', '作者（可选）')}
                />
              </label>

              <label className="edit-form-label">
                <span>{t('shelf.coverUrl', '封面链接')}</span>
                <input
                  type="url"
                  className="edit-url-input"
                  value={coverUrl ?? ''}
                  onChange={e => {
                    setUploadedCoverKey(null)
                    setCoverUrl(e.target.value)
                  }}
                  placeholder="https://example.com/cover.jpg"
                />
              </label>

              <label className="edit-form-label">
                <span>{t('shelf.bookIntroField', '简介')}</span>
                <textarea
                  ref={introTextareaRef}
                  className="edit-textarea edit-intro-textarea"
                  rows={6}
                  value={intro}
                  onChange={e => setIntro(e.target.value)}
                />
              </label>
            </div>

            {error && <p className="form-error">{error}</p>}
          </div>

          <footer className="edit-footer">
            <button type="button" className="subtle-button" disabled={saving} onClick={onClose}>
              {t('common.cancel', '取消')}
            </button>
            <button type="submit" className={`primary-button ${saving ? 'is-loading' : ''}`} disabled={saving}>
              {saving && <ButtonSpinner size={14} />}
              <span>{saving ? t('common.saving', '保存中…') : t('common.save', '保存')}</span>
            </button>
          </footer>
        </form>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}

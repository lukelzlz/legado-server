import React, { useEffect, useRef, useState } from 'react'
import { useBackdropWheelForward } from './useBackdropWheel'
import { useTranslation } from 'react-i18next'
import { api, type HttpTts } from './api'
import { Icon } from './icons'
import { useConfirm } from './ui/ConfirmDialog'
import { useEscapeKey } from './ui/useEscapeKey'
import { toast } from './Toast'

export interface HttpTtsManagerModalProps {
  onClose: () => void
  onSelectTts?: (tts: HttpTts) => void
  currentTtsId?: number
}

export const HttpTtsManagerModal: React.FC<HttpTtsManagerModalProps> = ({
  onClose,
  onSelectTts,
  currentTtsId,
}) => {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const [list, setList] = useState<HttpTts[]>([])
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [editingTts, setEditingTts] = useState<HttpTts | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [importModalOpen, setImportModalOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [testingId, setTestingId] = useState<number | null>(null)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioObjectUrlRef = useRef<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const ttsBackdropRef = useRef<HTMLDivElement>(null)
  const ttsListRef = useRef<HTMLDivElement>(null)
  useBackdropWheelForward(ttsBackdropRef, ttsListRef)

  const stopPreviewAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.onended = null
      audioRef.current.onerror = null
      audioRef.current = null
    }
    if (audioObjectUrlRef.current) {
      URL.revokeObjectURL(audioObjectUrlRef.current)
      audioObjectUrlRef.current = null
    }
  }

  useEscapeKey(!editingTts && !importModalOpen, onClose)
  useEscapeKey(importModalOpen, () => setImportModalOpen(false))

  useEffect(() => {
    return () => stopPreviewAudio()
  }, [])

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    if (type === 'error') toast.error(text)
    else toast.success(text)
  }

  const loadList = async () => {
    try {
      setLoading(true)
      const data = await api.getHttpTtsList()
      setList(data)
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadList()
  }, [])

  const handleDelete = async (tts: HttpTts) => {
    if (!tts.id) return
    const confirmed = await confirm({
      message: t('tts.confirmDelete', '确定要删除该朗读引擎吗？\n{{name}}', { name: tts.name }),
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await api.deleteHttpTts(tts.id)
      showToast(t('tts.deletedSuccess', '已删除'), 'success')
      setList(prev => prev.filter(item => item.id !== tts.id))
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
    }
  }

  const handleExportSingle = (tts: HttpTts) => {
    const jsonStr = JSON.stringify([tts], null, 2)
    const blob = new Blob([jsonStr], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${tts.name || 'httpTTS'}.httpTTS.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleExportAll = () => {
    if (list.length === 0) {
      showToast(t('tts.emptyExport', '当前没有可导出的朗读引擎'), 'error')
      return
    }
    const jsonStr = JSON.stringify(list, null, 2)
    const blob = new Blob([jsonStr], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'httpTTS.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleTestTts = async (tts: HttpTts) => {
    const testId = tts.id ?? -1
    setTestingId(testId)
    try {
      stopPreviewAudio()
      const blob = await api.testHttpTts({
        tts,
        text: '欢迎使用开源阅读自定义朗读',
      })
      const audioUrl = URL.createObjectURL(blob)
      audioObjectUrlRef.current = audioUrl
      const audio = new Audio(audioUrl)
      audioRef.current = audio
      audio.onended = () => {
        setTestingId(null)
        stopPreviewAudio()
      }
      audio.onerror = () => {
        setTestingId(null)
        stopPreviewAudio()
        showToast(t('tts.playbackFailed', '音频播放失败，请检查返回格式'), 'error')
      }
      await audio.play()
      showToast(t('tts.testSuccess', '合成成功，正在试听发音'), 'success')
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
      setTestingId(null)
    }
  }

  const handleImportJsonText = async (text: string) => {
    try {
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
      const rawList = Array.isArray(parsed) ? parsed : [parsed]
      const items: HttpTts[] = rawList.map((item: Record<string, unknown>, idx: number) => ({
        id: typeof item.id === 'number' ? item.id : Date.now() + idx,
        name: String(item.name || `TTS-${idx + 1}`),
        url: String(item.url || ''),
        header: typeof item.header === 'string' ? item.header : (item.header ? JSON.stringify(item.header) : null),
        contentType: typeof item.contentType === 'string' ? item.contentType : null,
        concurrentRate: typeof item.concurrentRate === 'string' ? item.concurrentRate : null,
        loginUrl: typeof item.loginUrl === 'string' ? item.loginUrl : null,
        loginCheckJs: typeof item.loginCheckJs === 'string' ? item.loginCheckJs : null,
        loginUi: typeof item.loginUi === 'string' ? item.loginUi : (item.loginUi ? JSON.stringify(item.loginUi) : null),
        jsLib: typeof item.jsLib === 'string' ? item.jsLib : null,
        enabledCookieJar: Boolean(item.enabledCookieJar),
        lastUpdateTime: typeof item.lastUpdateTime === 'number' ? item.lastUpdateTime : Date.now(),
      }))

      if (items.length === 0 || !items.some(i => i.url)) {
        throw new Error(t('tts.invalidJsonFormat', '未识别到有效的 httpTTS 规则'))
      }

      const res = await api.importHttpTts(items)
      showToast(t('tts.importResult', '成功导入 {{count}} 条规则', { count: res.imported }), 'success')
      setImportModalOpen(false)
      setImportText('')
      void loadList()
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
    }
  }

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = evt => {
      const content = evt.target?.result
      if (typeof content === 'string') {
        void handleImportJsonText(content)
      }
    }
    reader.readAsText(file, 'utf-8')
    e.target.value = ''
  }

  const filteredList = list.filter(item => {
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return item.name.toLowerCase().includes(q) || item.url.toLowerCase().includes(q)
  })

  // Single-layer mutually exclusive views (no nested .modal-backdrop)
  if (editingTts) {
    return (
      <HttpTtsEditDialog
        tts={editingTts}
        isNew={isNew}
        onSave={async updated => {
          try {
            const saved = await api.saveHttpTts(updated)
            showToast(t('common.saved', '已保存'), 'success')
            setEditingTts(null)
            void loadList()
            if (onSelectTts && isNew) {
              onSelectTts(saved)
            }
          } catch (err: unknown) {
            showToast(err instanceof Error ? err.message : String(err), 'error')
          }
        }}
        onTest={async tts => {
          await handleTestTts(tts)
        }}
        onClose={() => setEditingTts(null)}
      />
    )
  }

  if (importModalOpen) {
    return (
      <div className="modal-backdrop" onClick={() => setImportModalOpen(false)}>
        <div
          className="tts-settings-dialog http-tts-subdialog"
          onClick={e => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
        >
          <header className="source-login-header">
            <h3 className="source-login-title">
              <Icon name="cloudDownload" /> {t('tts.importTitle', '导入 httpTTS 规则')}
            </h3>
            <button type="button" className="source-login-action-btn" onClick={() => setImportModalOpen(false)} aria-label={t('common.close', '关闭')}>
              <Icon name="close" />
            </button>
          </header>
          <div className="login-subdialog-body">
            <div>
              <label className="login-ui-field-label">
                {t('tts.uploadFilePrompt', '方式一：选择本地 JSON 文件')}
              </label>
              <input
                type="file"
                ref={fileInputRef}
                accept=".json,application/json"
                hidden
                onChange={handleFileUpload}
              />
              <button
                type="button"
                className="secondary-button"
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="upload" /> {t('tts.chooseLocalFile', '从文件选择 httpTTS.json')}
              </button>
            </div>
            <div>
              <label className="login-ui-field-label">
                {t('tts.pastePrompt', '方式二：直接粘贴 JSON 内容')}
              </label>
              <textarea
                className="source-login-textarea"
                rows={8}
                placeholder='[{"name": "百度语音", "url": "http://tts.baidu.com/..."}]'
                value={importText}
                onChange={e => setImportText(e.target.value)}
              />
            </div>
          </div>
          <div className="login-subdialog-footer">
            <button type="button" className="secondary-button" onClick={() => setImportModalOpen(false)}>
              {t('common.cancel', '取消')}
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={!importText.trim()}
              onClick={() => void handleImportJsonText(importText)}
            >
              {t('common.confirm', '确认导入')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div ref={ttsBackdropRef} className="modal-backdrop" onClick={onClose}>
      <div
        className="tts-settings-dialog http-tts-manager-dialog http-tts-dialog"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <header className="source-login-header reader-flat-modal-header">
          <div className="reader-flat-modal-title-wrap">
            <span className="reader-flat-modal-icon"><Icon name="volume2" /></span>
            <h3 className="source-login-title">{t('tts.managerTitle', '自定义 HTTP 朗读引擎管理')}</h3>
          </div>
          <button type="button" className="subtle-button close-btn reader-modal-close-btn" onClick={onClose} title={t('common.close', '关闭')} aria-label={t('common.close', '关闭')}>
            <Icon name="close" />
          </button>
        </header>

        <div className="http-tts-toolbar">
          <div className="http-tts-toolbar__actions">
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setEditingTts({
                  name: '',
                  url: '',
                  header: '',
                  contentType: 'audio/mpeg',
                  concurrentRate: '0',
                })
                setIsNew(true)
              }}
            >
              <Icon name="plus" /> {t('tts.newEngine', '新建引擎')}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setImportModalOpen(true)}
            >
              <Icon name="cloudDownload" /> {t('tts.importJson', '导入 httpTTS')}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={list.length === 0}
              onClick={handleExportAll}
              title={t('tts.exportAllDesc', '导出全部规则为 httpTTS.json')}
            >
              <Icon name="download" /> {t('tts.exportAll', '全部导出')}
            </button>
          </div>

          <div className="http-tts-search">
            <input
              type="text"
              className="login-ui-input"
              placeholder={t('common.search', '搜索...')}
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div ref={ttsListRef} className="source-login-body">
          {loading ? (
            <div className="rules-empty-box">
              {t('common.loading', '正在加载...')}
            </div>
          ) : filteredList.length === 0 ? (
            <div className="rules-empty-box">
              <p>{t('tts.noEngines', '暂无自定义 HTTP 朗读引擎')}</p>
              <small>
                {t('tts.importPrompt', '可点击上方“新建引擎”手动配置，或点击“导入 httpTTS”载入 Legado 手机端导出的规则。')}
              </small>
            </div>
          ) : (
            <div className="http-tts-list">
              {filteredList.map(tts => {
                const isSelected = currentTtsId === tts.id
                const isTesting = testingId === tts.id
                return (
                  <div
                    key={tts.id}
                    className={`http-tts-card ${isSelected ? 'is-selected' : ''}`}
                  >
                    <div className="http-tts-card__main">
                      <div className="http-tts-card__title-row">
                        <strong>{tts.name}</strong>
                        {isSelected && (
                          <span className="http-tts-badge is-accent">
                            {t('tts.currentActive', '当前选中')}
                          </span>
                        )}
                        {tts.contentType && (
                          <span className="http-tts-badge">
                            {tts.contentType.replace('audio/', '').toUpperCase()}
                          </span>
                        )}
                      </div>
                      <div className="http-tts-card__url" title={tts.url}>
                        {tts.url}
                      </div>
                    </div>

                    <div className="http-tts-card__actions">
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void handleTestTts(tts)}
                        disabled={isTesting}
                        title={t('tts.testListen', '试听发音测试')}
                      >
                        <Icon name="play" /> {isTesting ? t('tts.testing', '合成中...') : t('tts.test', '试听')}
                      </button>
                      {onSelectTts && !isSelected && (
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => onSelectTts(tts)}
                        >
                          {t('tts.selectUse', '使用')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary-button icon-only"
                        onClick={() => {
                          setEditingTts({ ...tts })
                          setIsNew(false)
                        }}
                        title={t('common.edit', '编辑')}
                        aria-label={t('common.edit', '编辑')}
                      >
                        <Icon name="edit" />
                      </button>
                      <button
                        type="button"
                        className="secondary-button icon-only"
                        onClick={() => handleExportSingle(tts)}
                        title={t('common.export', '导出')}
                        aria-label={t('common.export', '导出')}
                      >
                        <Icon name="download" />
                      </button>
                      <button
                        type="button"
                        className="danger-button icon-only"
                        onClick={() => void handleDelete(tts)}
                        title={t('common.delete', '删除')}
                        aria-label={t('common.delete', '删除')}
                      >
                        <Icon name="trash" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="http-tts-footer">
          <button type="button" className="primary-button" onClick={onClose}>
            {t('common.done', '完成')}
          </button>
        </div>
      </div>
    </div>
  )
}

interface HttpTtsEditDialogProps {
  tts: HttpTts
  isNew: boolean
  onSave: (tts: HttpTts) => void
  onTest: (tts: HttpTts) => void
  onClose: () => void
}

const HttpTtsEditDialog: React.FC<HttpTtsEditDialogProps> = ({
  tts: initialTts,
  isNew,
  onSave,
  onTest,
  onClose,
}) => {
  const editBackdropRef = useRef<HTMLDivElement>(null)
  const editBodyRef = useRef<HTMLDivElement>(null)
  useBackdropWheelForward(editBackdropRef, editBodyRef)

  const { t } = useTranslation()
  useEscapeKey(true, onClose)
  const [name, setName] = useState(initialTts.name)
  const [url, setUrl] = useState(initialTts.url)
  const [header, setHeader] = useState(initialTts.header || '')
  const [contentType, setContentType] = useState(initialTts.contentType || 'audio/mpeg')
  const [concurrentRate, setConcurrentRate] = useState(initialTts.concurrentRate || '0')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      toast.warning(t('tts.nameRequired', '请输入引擎名称'))
      return
    }
    if (!url.trim()) {
      toast.warning(t('tts.urlRequired', '请输入请求 URL'))
      return
    }
    onSave({
      ...initialTts,
      name: name.trim(),
      url: url.trim(),
      header: header.trim() ? header.trim() : null,
      contentType: contentType.trim() ? contentType.trim() : null,
      concurrentRate: concurrentRate.trim() ? concurrentRate.trim() : null,
      lastUpdateTime: Date.now(),
    })
  }

  const currentSnapshot: HttpTts = {
    ...initialTts,
    name: name.trim() || '测试引擎',
    url: url.trim(),
    header: header.trim() ? header.trim() : null,
    contentType: contentType.trim() ? contentType.trim() : null,
    concurrentRate: concurrentRate.trim() ? concurrentRate.trim() : null,
  }

  return (
    <div ref={editBackdropRef} className="modal-backdrop" onClick={onClose}>
      <div
        className="tts-settings-dialog http-tts-subdialog"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <header className="source-login-header">
          <h3 className="source-login-title">
            <Icon name="edit" /> {isNew ? t('tts.newEngineTitle', '新建 HTTP 朗读引擎') : t('tts.editEngineTitle', '编辑 HTTP 朗读引擎')}
          </h3>
          <button type="button" className="source-login-action-btn" onClick={onClose} aria-label={t('common.close', '关闭')}>
            <Icon name="close" />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="http-tts-form">
          <div ref={editBodyRef} className="source-login-body http-tts-form__body">
            <div className="login-ui-item-field">
              <label className="login-ui-field-label">{t('tts.engineName', '引擎名称 *')}</label>
              <input
                type="text"
                className="login-ui-input"
                placeholder={t('tts.engineNamePlaceholder', '例如：百度语音 / 阿里云TTS')}
                value={name}
                onChange={e => setName(e.target.value)}
                required
              />
            </div>

            <div className="login-ui-item-field">
              <label className="login-ui-field-label">{t('tts.requestUrl', '请求 URL (支持 Legado 语法) *')}</label>
              <p className="login-subdialog-hint">
                {t('tts.urlHint', '支持 url,{options} 语法及宏变量：')}{' '}
                <code>&#123;&#123;speakText&#125;&#125;</code>, <code>&#123;&#123;speakSpeed&#125;&#125;</code>, <code>&#123;&#123;java.encodeURI(...)&#125;&#125;</code>
              </p>
              <textarea
                className="source-login-textarea"
                rows={4}
                placeholder={'http://tts.example.com/api,\n{"method": "POST", "body": "text={{speakText}}"}'}
                value={url}
                onChange={e => setUrl(e.target.value)}
                required
              />
            </div>

            <div className="login-ui-item-field">
              <label className="login-ui-field-label">{t('tts.customHeaderLabel', '请求头 (Header JSON, 可选)')}</label>
              <textarea
                className="source-login-textarea"
                rows={2}
                placeholder='{"User-Agent": "okhttp/4.9.2"}'
                value={header}
                onChange={e => setHeader(e.target.value)}
              />
            </div>

            <div className="http-tts-form__grid">
              <div className="login-ui-item-field">
                <label className="login-ui-field-label">{t('tts.contentTypeLabel', '音频类型 (Content-Type)')}</label>
                <input
                  type="text"
                  list="http-tts-mime-types"
                  className="login-ui-input"
                  placeholder="audio/mpeg"
                  value={contentType}
                  onChange={e => setContentType(e.target.value)}
                />
                <datalist id="http-tts-mime-types">
                  <option value="audio/mpeg" />
                  <option value="audio/wav" />
                  <option value="audio/ogg" />
                  <option value="audio/mp4" />
                  <option value="audio/webm" />
                </datalist>
              </div>

              <div className="login-ui-item-field">
                <label className="login-ui-field-label">{t('tts.concurrentRateLabel', '并发频率限制')}</label>
                <input
                  type="text"
                  className="login-ui-input"
                  placeholder="0 或 1/1000"
                  value={concurrentRate}
                  onChange={e => setConcurrentRate(e.target.value)}
                />
                <small className="setting-hint">{t('tts.concurrentRateHint', '0 为不限，或填 1/1000（每秒1次）')}</small>
              </div>
            </div>
          </div>

          <div className="http-tts-form__footer">
            <button
              type="button"
              className="secondary-button"
              onClick={() => onTest(currentSnapshot)}
            >
              <Icon name="play" /> {t('tts.testVoice', '测试发音')}
            </button>
            <div className="http-tts-toolbar__actions">
              <button type="button" className="secondary-button" onClick={onClose}>
                {t('common.cancel', '取消')}
              </button>
              <button type="submit" className="primary-button">
                {t('common.save', '保存')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}

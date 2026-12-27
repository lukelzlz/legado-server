import React, { FormEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, type SourceRecord, type SourceSummary } from '../../api'
import { formatSourceJson } from '../../sourceFormat'
import { SourceDebugPanel } from '../../SourceDebugPanel'
import { Icon } from '../../icons'

export function SourceEditor({
  selected,
  onSaved,
  onOpenLogin,
}: {
  selected: SourceSummary | null
  onSaved: () => void
  onOpenLogin?: (source: SourceSummary) => void
}) {
  const { t } = useTranslation()
  const [record, setRecord] = useState<SourceRecord | null>(null); const [text, setText] = useState(''); const [status, setStatus] = useState<{ message: string; isError: boolean } | null>(null)
  const [debugOpen, setDebugOpen] = useState(false)
  useEffect(() => {
    if (!selected) { setRecord(null); setText(''); setDebugOpen(false); return }
    let cancelled = false
    setRecord(null)
    void api.source(selected.id)
      .then(value => { if (!cancelled) { setRecord(value); setText(formatSourceJson(value.json)); setStatus(null) } })
      .catch(error => { if (!cancelled) setStatus({ message: error.message, isError: true }) })
    return () => { cancelled = true }
  }, [selected])
  const save = async (): Promise<boolean> => { if (!record || !selected) return false; try { const next = await api.save(selected.id, text, record.version); setRecord(next); setText(formatSourceJson(next.json)); setStatus({ message: t('source.saved', '已保存'), isError: false }); onSaved(); return true } catch (error) { setStatus({ message: error instanceof Error ? error.message : t('source.saveFailed', '保存失败'), isError: true }); return false } }
  const validate = async () => { if (!selected) return; try { const result = await api.validate(selected.id); setStatus({ message: result.valid ? result.warnings.join('；') || t('source.validatePass', '结构校验通过') : result.errors.join('；'), isError: !result.valid }) } catch (error) { setStatus({ message: error instanceof Error ? error.message : t('source.validateFailed', '校验失败'), isError: true }) } }
  if (!selected) return <section className="source-editor empty-editor"><Icon name="book" /><h2>{t('source.selectOneSource', '选择一个书源')}</h2><p>{t('source.selectOneSourceDesc', '从列表选择书源，或导入一个 JSON 文件。')}</p></section>
  return (
    <section className="source-editor">
      <header>
        <div>
          <span className="section-kicker">{t('source.sourceEditKicker', '书源编辑')}</span>
          <div className="source-editor-name-row">
            <h2>{selected.name}</h2>
            {selected.hasLogin && <span className="source-login-badge" title={t('source.supportLoginAuth', '支持登录鉴权')}>{t('source.loginBadge', '登录')}</span>}
          </div>
          <small>{selected.url}</small>
        </div>
        <div className="editor-actions">
          {selected.hasLogin && (
            <button
              type="button"
              className="subtle-button source-login-entry-btn"
              onClick={() => onOpenLogin?.(selected)}
            >
              {t('source.loginButton', '登录')}
            </button>
          )}
          <button type="button" className="debug-btn" onClick={() => setDebugOpen(v => !v)}>{t('source.debugButton', '调试')}</button>
          <button type="button" className="subtle-button" onClick={() => void validate()}>{t('source.validateButton', '校验')}</button>
          <button type="button" className="primary-button" onClick={() => void save()}>{t('source.saveButton', '保存')}</button>
        </div>
      </header>
      <textarea aria-label={t('source.editorAria', '书源 JSON 编辑器')} value={text} onChange={event => setText(event.target.value)} spellCheck={false} />
      {debugOpen && selected && <SourceDebugPanel key={selected.id} sourceId={selected.id} text={text} savedJson={record?.json ?? ''} onSave={() => save()} />}
      {status && <footer className={status.isError ? 'form-error' : ''}>{status.message}</footer>}
    </section>
  )
}



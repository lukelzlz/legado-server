import { useState } from 'react'
import { api, BookDetails, Chapter, SearchResult } from './api'
import { formatSourceJson } from './sourceFormat'
import './sourceDebugPanel.css'

type StepKey = 'search' | 'details' | 'chapters' | 'content'
type TabKey = 'all' | StepKey
type ViewMode = 'field' | 'json'
type ContentResult = { title?: string; content: string } & Record<string, unknown>

interface StepEntry {
  result?: unknown
  error?: string
  ms?: string
}

const STEPS: StepKey[] = ['search', 'details', 'chapters', 'content']
const STEP_NAME: Record<StepKey, string> = {
  search: '搜索',
  details: '详情',
  chapters: '目录',
  content: '正文',
}
const STEP_API: Record<StepKey, string> = {
  search: 'POST /api/search',
  details: 'POST /api/books/details',
  chapters: 'POST /api/books/chapters',
  content: 'POST /api/books/content',
}

interface Props {
  sourceId: string
  text: string
  savedJson: string
  onSave: () => Promise<boolean>
}

/** 书源编辑器下方的在线调试面板：直接调用服务端现有接口，展示四段规则的实际返回结果。 */
export function SourceDebugPanel({ sourceId, text, savedJson, onSave }: Props) {
  const [tab, setTab] = useState<TabKey>('all')
  const [keyword, setKeyword] = useState('测试')
  const [bookUrl, setBookUrl] = useState('')
  const [chapterUrl, setChapterUrl] = useState('')
  const [data, setData] = useState<Partial<Record<StepKey, StepEntry>>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [proseOpen, setProseOpen] = useState(false)
  const [view, setView] = useState<Partial<Record<StepKey, ViewMode>>>({})

  let isDirty = false
  try {
    isDirty = text.trim() !== formatSourceJson(savedJson || '').trim()
  } catch {
    isDirty = true
  }

  const copyResult = (key: StepKey, result: unknown) => {
    try {
      void navigator.clipboard?.writeText(JSON.stringify(result, null, 2))
    } catch {
      // 剪贴板不可用时忽略
    }
    setMsg(`已复制 ${STEP_NAME[key]} 的返回结果`)
  }

  const fieldView = (key: StepKey, result: unknown) => {
    if (key === 'search') {
      const list = Array.isArray(result) ? (result as SearchResult[]) : []
      if (!list.length) return <div className="dj-mini">没有搜索结果</div>
      return (
        <table className="dj-table">
          <tbody>
            <tr><th>#</th><th>书名</th><th>作者</th><th>bookUrl</th></tr>
            {list.map((item, i) => (
              <tr
                key={item.bookUrl || i}
                className="dj-clickable"
                onClick={() => { setBookUrl(item.bookUrl || ''); setTab('details'); setMsg('已把 bookUrl 带入详情调试') }}
              >
                <td>{i + 1}</td>
                <td>{item.name}</td>
                <td>{item.author || ''}</td>
                <td className="dj-url">{item.bookUrl}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    }
    if (key === 'details') {
      const d = (result || {}) as Partial<BookDetails>
      const rows: [string, string, boolean][] = [
        ['书名', d.name || '', false],
        ['作者', d.author || '', false],
        ['封面', d.coverUrl || '', true],
        ['目录地址', d.tocUrl || '', true],
        ['简介', d.intro || '', false],
        ['书源ID', d.sourceId || '', true],
      ]
      return (
        <table className="dj-table dj-kv">
          <tbody>
            {rows.map(([label, value, isUrl]) => (
              <tr key={label}><td>{label}</td><td className={isUrl ? 'dj-url' : ''}>{value}</td></tr>
            ))}
          </tbody>
        </table>
      )
    }
    if (key === 'chapters') {
      const list = Array.isArray(result) ? (result as Chapter[]) : []
      const show: (Chapter | { gap: number })[] = list.slice(0, 10)
      if (list.length > 13) show.push({ gap: list.length - 13 })
      show.push(...list.slice(-3))
      return (
        <table className="dj-table">
          <tbody>
            <tr><th>序号</th><th>标题</th><th>URL</th></tr>
            {show.map((item, i) => 'gap' in item ? (
              <tr key={`gap-${i}`}><td colSpan={3} className="dj-mini" style={{ textAlign: 'center', background: '#fafbfd' }}>
                …… 省略 {item.gap} 章 ……
              </td></tr>
            ) : (
              <tr
                key={item.url || i}
                className="dj-clickable"
                onClick={() => { setChapterUrl(item.url || ''); setTab('content'); setMsg('已把 chapterUrl 带入正文调试') }}
              >
                <td>{item.index + 1}</td>
                <td>{item.title}</td>
                <td className="dj-url">{item.url}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    }
    const c = (result || {}) as ContentResult
    const body = (c.content || '').trim()
    return (
      <div>
        <div className="dj-mini">标题：{c.title || '（服务端未返回标题）'} · 正文 {body.length} 字</div>
        <div className={`dj-prose${proseOpen ? ' open' : ''}`}>{body}</div>
        <button type="button" className="dj-btn link" onClick={() => setProseOpen(v => !v)}>展开 / 收起全文</button>
      </div>
    )
  }

  const stepCard = (key: StepKey, index: number) => {
    const entry = data[key] || {}
    let summary = ''
    if (key === 'search' && Array.isArray(entry.result)) summary = `${entry.result.length} 条`
    else if (key === 'chapters' && Array.isArray(entry.result)) summary = `${entry.result.length} 章`
    else if (key === 'content' && entry.result) summary = `${((entry.result as ContentResult).content || '').trim().length} 字`
    else if (key === 'details' && entry.result) summary = (entry.result as BookDetails).name || ''
    return (
      <div className="dj-step" key={key}>
        <div className="dj-step-head">
          <div className="dj-step-title">
            <span className="dj-num">{index + 1}</span>
            {STEP_NAME[key]}
            <span className="dj-sub">{STEP_API[key]}</span>
            {summary && <span className="dj-chip gray">{summary}</span>}
          </div>
          {entry.ms && <span className="dj-chip">{entry.ms} s</span>}
        </div>
        <div className="dj-step-body">
          {entry.error ? (
            <div className="dj-err">{entry.error}</div>
          ) : entry.result === undefined ? (
            <div className="dj-mini">待运行</div>
          ) : (
            <>
              <div className="dj-tools">
                <button type="button" className="dj-btn link" onClick={() => setView(v => ({ ...v, [key]: 'field' }))}>字段视图</button>
                <button type="button" className="dj-btn link" onClick={() => setView(v => ({ ...v, [key]: 'json' }))}>原始 JSON</button>
                <button type="button" className="dj-btn link" onClick={() => copyResult(key, entry.result)}>复制</button>
              </div>
              {view[key] === 'json'
                ? <div className="dj-mono">{JSON.stringify(entry.result, null, 2)}</div>
                : fieldView(key, entry.result)}
            </>
          )}
        </div>
      </div>
    )
  }

  // 服务端有 book_toc_cache，加时间戳参数确保调试走最新规则，而不是旧缓存
  const bust = (url: string) =>
    url.startsWith('http') ? url + (url.includes('?') ? '&' : '?') + '_ac=' + Date.now() : url

  const runOne = async (key: StepKey, target?: string, bookForContent?: string): Promise<unknown> => {
    const t0 = Date.now()
    try {
      let p: Promise<unknown>
      // target 是本次链路刚拿到的地址，优先于组件里的旧状态，避免串到上一本书
      if (key === 'search') p = api.search(keyword || '测试', [sourceId])
      else if (key === 'details') p = api.details(sourceId, bust(target ?? bookUrl))
      else if (key === 'chapters') p = api.chapters(sourceId, bust(target ?? bookUrl))
      else p = api.content(sourceId, target ?? chapterUrl, bookForContent ?? (bookUrl || undefined), undefined, true)
      const result = await p
      // 站点偶发返回空正文时不算成功，让全链路自动换下一章重试
      if (key === 'content' && !String((result as { content?: string } | null)?.content || '').trim()) {
        throw new Error('服务端返回的正文为空（站点偶发或该章需翻页），请重试或换一章')
      }
      setData(prev => ({ ...prev, [key]: { result, ms: ((Date.now() - t0) / 1000).toFixed(2) } }))
      return result
    } catch (error) {
      setData(prev => ({ ...prev, [key]: {
        error: error instanceof Error ? error.message : String(error),
        ms: ((Date.now() - t0) / 1000).toFixed(2),
      } }))
      throw error
    }
  }

  // 服务端按已保存书源执行规则，因此有未保存改动时先保存再调试
  const ensureSaved = async (): Promise<boolean> => {
    if (!isDirty) return true
    const ok = await onSave()
    if (!ok) { setMsg('保存失败，调试仍使用已保存版本'); return false }
    setMsg('已先保存当前修改，再执行调试')
    return true
  }

  const runAll = async () => {
    setMsg('')
    if (!await ensureSaved()) return
    setBusy(true); setData({}); setProseOpen(false)
    try {
      const s = await runOne('search')
      const list = Array.isArray(s) ? (s as SearchResult[]) : []
      if (!list.length) { setMsg('搜索没有结果，后续步骤未执行'); return }
      // 搜索首条可能是已下架的书，自动换下一条继续，避免整条链因单本失效而误判
      let b = ''
      let tried = 0
      for (const item of list.slice(0, 5)) {
        if (!item.bookUrl) continue
        tried++
        try { await runOne('details', item.bookUrl); b = item.bookUrl; break } catch { /* 试下一条 */ }
      }
      if (!b) { setMsg(`前 ${tried} 条搜索结果的详情均失败，后续步骤未执行（报错见详情卡片）`); return }
      if (tried > 1) setMsg(`首条结果不可用，已自动改用第 ${tried} 条搜索结果继续调试`)
      setBookUrl(b)
      const chapters = await runOne('chapters', b)
      const arr = Array.isArray(chapters) ? (chapters as Chapter[]) : []
      if (!arr.length) { setMsg('目录为空（0 章），正文未执行'); return }
      let c = ''
      let conTried = 0
      for (const ch of arr.slice(0, 3)) {
        if (!ch.url) continue
        conTried++
        try { await runOne('content', ch.url, b); c = ch.url; break } catch { /* 试下一章 */ }
      }
      if (!c) { setMsg(`正文请求失败（已尝试 ${conTried} 章），报错见正文卡片`); return }
      setChapterUrl(c)
    } catch {
      // 错误已显示在对应步骤卡片中
    } finally {
      setBusy(false)
    }
  }

  const runSingle = async (key: StepKey) => {
    if (!await ensureSaved()) return
    if ((key === 'details' || key === 'chapters') && !bookUrl) { setMsg('请先填 bookUrl，或运行一次搜索'); return }
    if (key === 'content' && !chapterUrl) { setMsg('请先填 chapterUrl，或运行一次目录调试'); return }
    setMsg('')
    if (!await ensureSaved()) return
    setBusy(true); setProseOpen(false)
    try { await runOne(key) } catch { /* 错误已显示在卡片中 */ }
    finally { setBusy(false) }
  }

  const totalMs = STEPS.reduce((sum, key) => sum + (parseFloat(data[key]?.ms || '') || 0), 0)

  return (
    <div className="dj-panel">
      <div className="dj-head">
        <div>
          <div className="dj-kicker">在线调试</div>
          <div className="dj-title">查看规则实际返回结果</div>
        </div>
        <div className="dj-sub">服务端执行已保存版本 · 有未保存改动时会先保存再调试</div>
      </div>
      <div className="dj-tabs">
        {(['all', ...STEPS] as TabKey[]).map(key => (
          <button
            key={key}
            type="button"
            className={`dj-tab${tab === key ? ' active' : ''}`}
            onClick={() => setTab(key)}
          >
            {key === 'all' ? '一键全链路' : STEP_NAME[key]}
          </button>
        ))}
      </div>
      <div className="dj-body">
        <div className="dj-bar">
          <input
            type="text"
            className="dj-input"
            value={keyword}
            placeholder="搜索关键词"
            onChange={e => setKeyword(e.target.value)}
          />
          <button
            type="button"
            className="dj-btn primary"
            disabled={busy}
            onClick={() => void (tab === 'all' ? runAll() : runSingle(tab))}
          >
            {busy ? '运行中…' : tab === 'all' ? '运行全链路' : `运行${STEP_NAME[tab]}`}
          </button>
          {tab !== 'all' && (tab === 'content'
            ? <input type="text" className="dj-input" value={chapterUrl} placeholder="chapterUrl" onChange={e => setChapterUrl(e.target.value)} />
            : tab !== 'search'
              ? <input type="text" className="dj-input" value={bookUrl} placeholder="bookUrl" onChange={e => setBookUrl(e.target.value)} />
              : null)}
          <span className="dj-chip gray">搜索 → 详情 → 目录 → 正文首章</span>
          {totalMs > 0 && <span className="dj-mini">总耗时 {totalMs.toFixed(2)} s</span>}
        </div>
        {isDirty && (
          <div className="dj-warn">
            <span>编辑器有未保存改动，调试前会自动保存当前内容。</span>
            <button type="button" className="dj-btn" onClick={() => void runAll()}>保存并调试</button>
          </div>
        )}
        {msg && <div className="dj-ok">{msg}</div>}
        {data.search || data.details || data.chapters || data.content
          ? (tab === 'all' ? STEPS.map((key, i) => stepCard(key, i)) : stepCard(tab, STEPS.indexOf(tab)))
          : <div className="dj-mini">点「运行」查看该步骤的真实返回结果；失败时会显示服务端原始报错。</div>}
      </div>
    </div>
  )
}

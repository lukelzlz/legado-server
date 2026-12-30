import React, { useMemo } from 'react'
import type { SourceSummary } from '../../api'
import type { SourceChoice } from '../../searchStore'
import type { SourceHealthInspection } from '../../sourceInspector'
import { Icon } from '../../icons'

function displaySourceName(sourceId: string, sourceNameMap?: Map<string, string>): string {
  const named = sourceNameMap?.get(sourceId)
  if (named && named.trim()) return named.trim()
  try {
    const parsed = new URL(sourceId)
    if (parsed.hostname) return parsed.hostname
  } catch {
    // Non-URL custom sourceId (allowed by Legado ecosystem)
  }
  return sourceId
}

export function SourceChoiceList({
  choices,
  inspections,
  sources,
  active,
  onChoose,
  onRecheck,
  checking,
}: {
  choices: SourceChoice[]
  inspections: Map<string, SourceHealthInspection>
  sources?: SourceSummary[]
  active?: string
  onChoose: (choice: SourceChoice) => void
  onRecheck: () => void
  checking: boolean
}) {

  const sourceNameMap = useMemo(() => {
    const map = new Map<string, string>()
    if (sources) {
      for (const s of sources) {
        if (s.id && s.name) map.set(s.id, s.name)
      }
    }
    return map
  }, [sources])

  const sortedChoices = useMemo(() => {
    return [...choices].sort((a, b) => {
      const keyA = `${a.result.sourceId}\u0000${a.result.bookUrl}`
      const keyB = `${b.result.sourceId}\u0000${b.result.bookUrl}`
      const inspA = inspections.get(keyA)
      const inspB = inspections.get(keyB)
      const scoreA = inspA ? inspA.score : (a.status === 'loaded' ? 5000 : 0)
      const scoreB = inspB ? inspB.score : (b.status === 'loaded' ? 5000 : 0)
      if (scoreB !== scoreA) return scoreB - scoreA
      return (inspB?.totalChapters ?? 0) - (inspA?.totalChapters ?? 0)
    })
  }, [choices, inspections])

  const completedCount = useMemo(() => {
    let count = 0
    for (const choice of choices) {
      const insp = inspections.get(`${choice.result.sourceId}\u0000${choice.result.bookUrl}`)
      if (insp && insp.status !== 'checking' && insp.status !== 'idle') {
        count++
      }
    }
    return count
  }, [choices, inspections])

  return (
    <section className="source-choice-list" aria-label="可用书源切换列表">
      <header>
        <div className="source-choice-header-left">
          <span>{`可用书源 (${choices.length})`}</span>
          <small>
            {checking
              ? `正在并发校验书源健康度 (${completedCount}/${choices.length})...`
              : `${completedCount}/${choices.length} 个书源已完成质量检测`}
          </small>
        </div>
        <button
          type="button"
          className="subtle-button source-recheck-btn"
          onClick={onRecheck}
          disabled={checking}
          title="探测所有书源的章节可用性与VIP限制"
        >
          <Icon name="refresh" className={checking ? 'spin' : ''} />
          <span>{checking ? '探测中' : '重新校验'}</span>
        </button>
      </header>
      <div className="source-choice-items">
        {sortedChoices.map(choice => {
          const key = `${choice.result.sourceId}\u0000${choice.result.bookUrl}`
          const isSelected = active === choice.result.bookUrl
          const isLoading = choice.status === 'loading'
          const inspection = inspections.get(key)
          const label = displaySourceName(choice.result.sourceId, sourceNameMap)

          let badge = null
          let statusText = '点击切换为此书源'

          if (inspection) {
            if (inspection.status === 'checking') {
              badge = <span className="source-health-badge health-checking">探测中...</span>
              statusText = '正在抽检章节正文与VIP限制...'
            } else if (inspection.status === 'valid') {
              badge = <span className="source-health-badge health-valid">✓ 完整可读</span>
              statusText = `共 ${inspection.totalChapters ?? 0} 章 · 全本可读 (后段字数充足 均${inspection.avgLateChapterLength ?? 0}字)`
            } else if (inspection.status === 'vip_restricted') {
              badge = <span className="source-health-badge health-vip">⚠ VIP/付费拦截</span>
              statusText = `共 ${inspection.totalChapters ?? 0} 章 · 后期章节较短/疑似VIP截断 (抽检均${inspection.avgLateChapterLength ?? 0}字)`
            } else if (inspection.status === 'incomplete') {
              badge = <span className="source-health-badge health-incomplete">疑似残卷</span>
              statusText = `仅 ${inspection.totalChapters ?? 0} 章 · 章节严重缺失`
            } else if (inspection.status === 'error') {
              badge = <span className="source-health-badge health-error">✕ 无法读取</span>
              const errorDetail = inspection.error === '目录为空'
                ? '目录为空'
                : inspection.error === '书源连接失败'
                ? '书源连接失败'
                : (inspection.error || '')
              statusText = `书源异常: ${errorDetail}`
            }
          } else if (isLoading) {
            statusText = '正在读取目录...'
          } else if (choice.status === 'error') {
            statusText = '目录读取失败'
          } else if (choice.status === 'loaded' && choice.book) {
            statusText = `已载入 · 共 ${choice.book.chapters.length} 章`
          }

          return (
            <button
              type="button"
              key={key}
              className={`source-choice-item ${isSelected ? 'selected' : ''} ${isLoading ? 'loading' : ''}`}
              disabled={isLoading}
              onClick={() => onChoose(choice)}
              title={choice.result.sourceId}
            >
              <div className="source-choice-top">
                <strong>{label}</strong>
                {badge}
              </div>
              <small>{statusText}</small>
            </button>
          )
        })}
      </div>
    </section>
  )
}

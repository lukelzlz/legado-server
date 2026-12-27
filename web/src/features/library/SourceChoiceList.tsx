import React, { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation()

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
    <section className="source-choice-list" aria-label={t('source.sourceChoicesList', '可用书源切换列表')}>
      <header>
        <div className="source-choice-header-left">
          <span>{t('source.availableSources', '可用书源 ({{count}})', { count: choices.length })}</span>
          <small>
            {checking
              ? t('source.checkingHealthProgress', '正在并发校验书源健康度 ({{completed}}/{{total}})...', { completed: completedCount, total: choices.length })
              : t('source.checkedHealthSummary', '{{completed}}/{{total}} 个书源已完成质量检测', { completed: completedCount, total: choices.length })}
          </small>
        </div>
        <button
          type="button"
          className="subtle-button source-recheck-btn"
          onClick={onRecheck}
          disabled={checking}
          title={t('source.probeAllTitle', '探测所有书源的章节可用性与VIP限制')}
        >
          <Icon name="refresh" className={checking ? 'spin' : ''} />
          <span>{checking ? t('source.probing', '探测中') : t('source.recheck', '重新校验')}</span>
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
          let statusText = t('source.clickToSwitch', '点击切换为此书源')

          if (inspection) {
            if (inspection.status === 'checking') {
              badge = <span className="source-health-badge health-checking">{t('source.probingWithDots', '探测中...')}</span>
              statusText = t('source.samplingContentAndVip', '正在抽检章节正文与VIP限制...')
            } else if (inspection.status === 'valid') {
              badge = <span className="source-health-badge health-valid">{t('source.healthBadgeValid', '✓ 完整可读')}</span>
              statusText = t('source.inspectionValid', '共 {{total}} 章 · 全本可读 (后段字数充足 均{{avg}}字)', {
                total: inspection.totalChapters ?? 0,
                avg: inspection.avgLateChapterLength ?? 0,
              })
            } else if (inspection.status === 'vip_restricted') {
              badge = <span className="source-health-badge health-vip">{t('source.healthBadgeVip', '⚠ VIP/付费拦截')}</span>
              statusText = t('source.inspectionVip', '共 {{total}} 章 · 后期章节较短/疑似VIP截断 (抽检均{{avg}}字)', {
                total: inspection.totalChapters ?? 0,
                avg: inspection.avgLateChapterLength ?? 0,
              })
            } else if (inspection.status === 'incomplete') {
              badge = <span className="source-health-badge health-incomplete">{t('source.healthBadgeIncomplete', '疑似残卷')}</span>
              statusText = t('source.inspectionIncomplete', '仅 {{total}} 章 · 章节严重缺失', {
                total: inspection.totalChapters ?? 0,
              })
            } else if (inspection.status === 'error') {
              badge = <span className="source-health-badge health-error">{t('source.healthBadgeError', '✕ 无法读取')}</span>
              const errorDetail = inspection.error === '目录为空'
                ? t('source.emptyToc', '目录为空')
                : inspection.error === '书源连接失败'
                ? t('source.connectFailed', '书源连接失败')
                : (inspection.error || '')
              statusText = t('source.inspectionError', '书源异常: {{error}}', { error: errorDetail })
            }
          } else if (isLoading) {
            statusText = t('source.readingToc', '正在读取目录...')
          } else if (choice.status === 'error') {
            statusText = t('source.failedToLoadToc', '目录读取失败')
          } else if (choice.status === 'loaded' && choice.book) {
            statusText = t('source.loadedChapters', '已载入 · 共 {{count}} 章', { count: choice.book.chapters.length })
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

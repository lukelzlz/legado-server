import { useState, useEffect, useRef, useMemo } from 'react'
import { api, SourceHealthCheckItem } from './api'
import { Icon } from './icons'
import { checkSourceHealthBatches } from './sourceHealthCheck'
import { useConfirm, useEscapeKey } from './ui'

interface SourceHealthModalProps {
  onClose: () => void
  onSourcesChange: () => void
  onToast: (message: string, type?: 'info' | 'success' | 'error') => void
}

type TabFilter = 'all' | 'valid' | 'slow' | 'failed' | 'unverified'
const actionable = (item: SourceHealthCheckItem) => item.statusCategory === 'failed' || item.statusCategory === 'blocked'

export function SourceHealthModal({
  onClose,
  onSourcesChange,
  onToast,
}: SourceHealthModalProps) {
  const confirm = useConfirm()
  const [checkState, setCheckState] = useState<'idle' | 'running' | 'done' | 'failed'>('idle')
  const running = checkState === 'running'
  const [progress, setProgress] = useState<{ total: number; checked: number }>({ total: 0, checked: 0 })
  const [results, setResults] = useState<SourceHealthCheckItem[]>([])
  const [unansweredIds, setUnansweredIds] = useState<string[]>([])
  const [activeTab, setActiveTab] = useState<TabFilter>('all')
  const [filterQuery, setFilterQuery] = useState('')
  const [durationMs, setDurationMs] = useState(0)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const checkRef = useRef<AbortController | null>(null)
  useEscapeKey(true, onClose)

  const stats = useMemo(() => {
    let valid = 0
    let slow = 0
    let failed = 0
    let unverified = 0
    for (const r of results) {
      if (r.statusCategory === 'valid') valid++
      else if (r.statusCategory === 'slow') slow++
      else if (r.statusCategory === 'unverified') unverified++
      else failed++
    }
    return {
      total: results.length,
      valid,
      slow,
      failed,
      unverified,
    }
  }, [results])

  const filteredResults = useMemo(() => {
    return results.filter(item => {
      if (activeTab === 'valid' && item.statusCategory !== 'valid') return false
      if (activeTab === 'slow' && item.statusCategory !== 'slow') return false
      if (activeTab === 'failed' && !actionable(item)) return false
      if (activeTab === 'unverified' && item.statusCategory !== 'unverified') return false
      if (filterQuery) {
        const q = filterQuery.toLowerCase()
        return item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q)
      }
      return true
    })
  }, [results, activeTab, filterQuery])

  const startCheck = async (targetIds?: string[]) => {
    if (checkRef.current) return
    const controller = new AbortController()
    checkRef.current = controller
    const start = performance.now()
    setCheckState('running')
    setProgress({ total: 0, checked: 0 })
    setDurationMs(0)
    if (!targetIds) {
      setResults([])
      setUnansweredIds([])
    } else {
      const checking = new Set(targetIds)
      setResults(prev => prev.filter(item => !checking.has(item.id)))
    }
    const timer = window.setInterval(() => {
      if (!controller.signal.aborted) setDurationMs(performance.now() - start)
    }, 250)

    try {
      const idsToCheck = [...new Set(targetIds ?? (await api.sources('', controller.signal)).map(s => s.id))]
      controller.signal.throwIfAborted()
      if (idsToCheck.length === 0) {
        setCheckState('idle')
        onToast('没有可检测的书源', 'info')
        return
      }
      setProgress({ total: idsToCheck.length, checked: 0 })
      const { results: checkedItems, unanswered, error } = await checkSourceHealthBatches(idsToCheck, controller.signal, (ids, items, checked) => {
        setResults(prev => {
          const map = new Map(prev.map(item => [item.id, item]))
          // Discard stale results for sources removed since the previous check.
          ids.forEach(id => map.delete(id))
          items.forEach(item => map.set(item.id, item))
          return [...map.values()]
        })
        setProgress({ total: idsToCheck.length, checked })
      })
      const valid = checkedItems.filter(item => item.statusCategory === 'valid').length
      const slow = checkedItems.filter(item => item.statusCategory === 'slow').length
      const failed = checkedItems.filter(actionable).length
      const unverified = checkedItems.filter(item => item.statusCategory === 'unverified').length
      setUnansweredIds(prev => targetIds
        ? [...new Set([...prev.filter(id => !idsToCheck.includes(id)), ...unanswered])]
        : unanswered)
      if (unanswered.length > 0) {
        setCheckState('failed')
        onToast(error instanceof Error ? error.message : '体检请求失败', 'error')
        return
      }
      const missing = idsToCheck.length - checkedItems.length
      const message = `体检完成：${valid} 个正常，${slow} 个迟缓，${failed} 个失效`
      const extra = unverified > 0 ? ` · ${unverified} 个未验证` : ''
      const missingText = missing > 0 ? ` · ${missing} 个不存在` : ''
      setCheckState('done')
      onToast(message + extra + missingText, failed || unverified || missing ? 'info' : 'success')
    } catch (err) {
      if (!controller.signal.aborted) {
        setCheckState('failed')
        onToast(err instanceof Error ? err.message : '体检请求失败', 'error')
      }
    } finally {
      window.clearInterval(timer)
      if (checkRef.current === controller) {
        checkRef.current = null
        setDurationMs(performance.now() - start)
      }
    }
  }

  useEffect(() => {
    void startCheck()
    return () => {
      checkRef.current?.abort()
      checkRef.current = null
    }
  }, [])

  const handleBatchDisableFailed = async () => {
    const failedItems = results.filter(actionable)
    if (failedItems.length === 0) {
      onToast('当前无失效书源需要停用', 'info')
      return
    }
    setBusyAction('disable_failed')
    try {
      const resp = await api.batchSources('disable', failedItems.map(i => i.id))
      onToast(`已停用 ${resp.affected} 个失效书源`, 'success')
      onSourcesChange()
    } catch (err) {
      onToast(err instanceof Error ? err.message : '停用失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleBatchDeleteFailed = async () => {
    const failedItems = results.filter(actionable)
    if (failedItems.length === 0) {
      onToast('当前无失效书源需要删除', 'info')
      return
    }
    const separator = '、'
    const names = failedItems.slice(0, 3).map(i => i.name).join(separator) + (failedItems.length > 3 ? ` 等共 ${failedItems.length} 项` : '')
    const ok = await confirm({
      message: `确定要彻底删除以下 ${failedItems.length} 个失效书源吗？
（${names}）
删除后不可恢复！`,
      tone: 'danger',
    })
    if (!ok) {
      return
    }
    setBusyAction('delete_failed')
    try {
      const resp = await api.batchSources('delete', failedItems.map(i => i.id))
      onToast(`已删除 ${resp.affected} 个失效书源`, 'success')
      setResults(prev => prev.filter(r => !actionable(r)))
      onSourcesChange()
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRetryFailed = () => {
    const failedIds = results
      .filter(actionable)
      .map(r => r.id)
    if (failedIds.length === 0) {
      onToast('没有失效书源需要重试', 'info')
      return
    }
    void startCheck(failedIds)
  }

  const handleRetrySingle = (id: string) => {
    void startCheck([id])
  }

  const percent = progress.total === 0 ? 0 : Math.floor(progress.checked * 100 / progress.total)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card source-health-modal" onClick={e => e.stopPropagation()}>
        <header className="health-modal-header">
          <div className="health-modal-title">
            <Icon name="activity" />
            <div>
              <h2>书源连通性与健康体检</h2>
              <small>
                {running
                  ? `正在探测书源 ${progress.checked}/${progress.total} · ${(durationMs / 1000).toFixed(1)} 秒`
                  : checkState === 'failed'
                    ? `${'体检请求失败'} · ${progress.checked}/${progress.total}`
                    : checkState === 'done'
                      ? `共检测 ${stats.total} 个书源 · 用时 ${(durationMs / 1000).toFixed(1)} 秒`
                      : null}
              </small>
              <small className="health-modal-scope">
                检测公开搜索入口或站点的可达性以及访问限制；不执行脚本、不登录，也不验证正文可读性。
              </small>
            </div>
          </div>
          <button type="button" className="close-button" onClick={onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </header>

        {/* Progress bar */}
        <div
          className="health-progress-wrap"
          role="progressbar"
          aria-label="书源连通性与健康体检"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div
            className="health-progress-bar"
            style={{ width: `${percent}%` }}
          />
        </div>

        {/* Stats and Filter Tabs */}
        <div className="health-stats-tabs">
          <div className="health-tabs">
            <button
              type="button"
              className={`health-tab-btn ${activeTab === 'all' ? 'active' : ''}`}
              onClick={() => setActiveTab('all')}
            >
              {`全部 (${stats.total})`}
            </button>
            <button
              type="button"
              className={`health-tab-btn tab-valid ${activeTab === 'valid' ? 'active' : ''}`}
              onClick={() => setActiveTab('valid')}
            >
              <span className="health-dot is-valid" aria-hidden="true" />
              {`正常 (${stats.valid})`.replace(/^[\p{Extended_Pictographic}\s]+/u, '')}
            </button>
            <button
              type="button"
              className={`health-tab-btn tab-slow ${activeTab === 'slow' ? 'active' : ''}`}
              onClick={() => setActiveTab('slow')}
            >
              <span className="health-dot is-slow" aria-hidden="true" />
              {`迟缓 (${stats.slow})`.replace(/^[\p{Extended_Pictographic}\s]+/u, '')}
            </button>
            <button
              type="button"
              className={`health-tab-btn tab-failed ${activeTab === 'failed' ? 'active' : ''}`}
              onClick={() => setActiveTab('failed')}
            >
              <span className="health-dot is-failed" aria-hidden="true" />
              {`失效 (${stats.failed})`.replace(/^[\p{Extended_Pictographic}\s]+/u, '')}
            </button>
            {stats.unverified > 0 && (
              <button
                type="button"
                className={`health-tab-btn ${activeTab === 'unverified' ? 'active' : ''}`}
                onClick={() => setActiveTab('unverified')}
              >
                {`未验证 (${stats.unverified})`}
              </button>
            )}
          </div>
          <div className="health-search-input">
            <Icon name="search" />
            <input
              type="text"
              placeholder="搜索检测结果..."
              value={filterQuery}
              onChange={e => setFilterQuery(e.target.value)}
            />
          </div>
        </div>

        {/* Action Quick Bar */}
        <div className="health-actions-bar">
          <div className="health-actions-left">
            <button
              type="button"
              className="subtle-button"
              onClick={() => void startCheck()}
              disabled={running || busyAction !== null}
            >
              <Icon name="refresh" className={running ? 'spin' : ''} />
              <span>{running ? '体检中...' : '重新全量体检'}</span>
            </button>
            {unansweredIds.length > 0 && !running && (
              <button type="button" className="subtle-button" onClick={() => void startCheck(unansweredIds)} disabled={busyAction !== null}>
                {`重试未完成项（${unansweredIds.length}）`}
              </button>
            )}
            {stats.failed > 0 && !running && (
              <button
                type="button"
                className="subtle-button"
                onClick={handleRetryFailed}
                disabled={busyAction !== null}
              >
                <span>{`重试失效项 (${stats.failed})`}</span>
              </button>
            )}
          </div>
          {stats.failed > 0 && (
            <div className="health-actions-right">
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleBatchDisableFailed()}
                disabled={running || busyAction !== null}
              >
                <span>停用失败</span>
              </button>
              <button
                type="button"
                className="danger-button"
                onClick={() => void handleBatchDeleteFailed()}
                disabled={running || busyAction !== null}
              >
                <span>删除失败</span>
              </button>
            </div>
          )}
        </div>

        {/* Results List */}
        <div className="health-results-list">
          {filteredResults.length === 0 ? (
            <div className="health-empty-state">
              <p>{running ? '正在努力探测中...' : '无符合筛选条件的结果'}</p>
            </div>
          ) : (
            filteredResults.map(item => {
              const isSlow = item.statusCategory === 'slow'
              const isBlocked = item.statusCategory === 'blocked'
              const isFailed = item.statusCategory === 'failed'

              let badgeClass = 'badge-valid'
              let badgeText = '连通正常'
              if (item.statusCategory === 'unverified') {
                badgeClass = ''
                badgeText = '未验证'
              } else if (isSlow) {
                badgeClass = 'badge-slow'
                badgeText = '响应较慢'
              } else if (isBlocked) {
                badgeClass = 'badge-blocked'
                badgeText = '访问受限'
              } else if (isFailed) {
                badgeClass = 'badge-failed'
                badgeText = '连接失效'
              }

              return (
                <article key={item.id} className={`health-item-card ${item.statusCategory}`}>
                  <div className="health-item-main">
                    <div className="health-item-top">
                      <strong className="health-item-name">{item.name}</strong>
                      <span className={`health-badge ${badgeClass}`}>{badgeText}</span>
                      {item.latencyMs > 0 && (
                        <span className="health-latency">{item.latencyMs}ms</span>
                      )}
                      {item.statusCode > 0 && (
                        <span className="health-code">HTTP {item.statusCode}</span>
                      )}
                    </div>
                    <div className="health-item-url" title={item.id}>
                      {item.id}
                    </div>
                    {item.error && <p className="health-item-error">{item.error}</p>}
                  </div>
                  <div className="health-item-actions">
                    <button
                      type="button"
                      className="subtle-button icon-only"
                      title="单独重测"
                      onClick={() => handleRetrySingle(item.id)}
                      disabled={running || busyAction !== null}
                    >
                      <Icon name="refresh" />
                    </button>
                  </div>
                </article>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}

import React from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './ErrorBoundary'
import { escapeHijackedSimpleEntry } from './simpleEntry'
import { installFrontendDebugLogger } from './debugLogs'
import { App } from './app/App'
import './styles.css'

installFrontendDebugLogger()

// ⚠️ 必须在渲染**之前**跑：墨水屏版（`/simple/`、`/kindle`）被旧 Service Worker 劫持成桌面版时，
// 这里立刻注销 SW + 清缓存 + 重载一次，让用户拿到真正的墨水屏页面（详见 simpleEntry.ts）。
void escapeHijackedSimpleEntry()

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
)

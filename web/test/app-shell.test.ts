import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ALL_APP_ROUTES,
  formatRouteHash,
  parseDetailTargetFromHash,
  parseHashRoute,
} from '../src/app/router'
import { AppShell } from '../src/app/AppShell'
import { defaultReaderSettings } from '../src/readerSettings'
import { readAllStyles } from './readAllStyles'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(here, '../src')

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(srcDir, rel), 'utf-8').replace(/\r\n/g, '\n')
}

function walkFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, acc)
    else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full)
  }
  return acc
}

test('router - covers all 10 routes and #replace-rules compatibility alias', () => {
  assert.equal(ALL_APP_ROUTES.length, 10)
  for (const route of ALL_APP_ROUTES) {
    assert.equal(parseHashRoute(`#${route}`), route, `Route #${route} should parse to '${route}'`)
  }
  assert.equal(parseHashRoute('#replace-rules'), 'rules', '#replace-rules must alias to rules')
  assert.equal(parseHashRoute('#replace-rules?tab=groups'), 'rules')
  // 打开根地址默认停在书架
  assert.equal(parseHashRoute(''), 'shelf')
  assert.equal(parseHashRoute('#unknown-route'), 'shelf')
  assert.equal(parseHashRoute('#detail?sourceId=src1&bookUrl=https%3A%2F%2Fexample.com%2Fb1'), 'detail')

  const parsed = parseDetailTargetFromHash('#detail?sourceId=src1&bookUrl=https%3A%2F%2Fexample.com%2Fb1')
  assert.deepEqual(parsed, { sourceId: 'src1', bookUrl: 'https://example.com/b1' })
  assert.equal(
    formatRouteHash('detail', { sourceId: 'src1', bookUrl: 'https://example.com/b1' }),
    '#detail?sourceId=src1&bookUrl=https%3A%2F%2Fexample.com%2Fb1',
  )
  assert.equal(formatRouteHash('shelf'), '#shelf')
})

test('AppShell SSR - renders desktop sidebar groups (阅读 / 管理) and collapse state', () => {
  const html = renderToStaticMarkup(
    React.createElement(AppShell, {
      page: 'shelf',
      settings: defaultReaderSettings,
      searching: true,
      initialSidebarCollapsed: true,
      onSettingsChange: () => undefined,
      onNavigate: () => undefined,
      onLogout: () => undefined,
      children: React.createElement('div', { id: 'page-content' }, 'Content'),
    }),
  )
  assert.ok(html.includes('class="app-sidebar is-collapsed"'), 'collapsed prop should add is-collapsed')
  assert.ok(html.includes('class="app-sidebar__group"'), 'sidebar should render nav groups')
  assert.ok(html.includes('aria-current="page"'), 'active route should set aria-current="page"')
  assert.ok(html.includes('class="app-nav-pulse"'), 'searching=true should render pulse indicator')
  assert.ok(html.includes('id="page-content"'), 'children must be rendered inside shell')
  assert.ok(html.includes('href="/simple/"'), 'shell drawer must preserve /simple/ link')

  // Default render must omit is-expanded-tablet so tablets (720px-959px) get the compact 68px rail
  const defaultHtml = renderToStaticMarkup(
    React.createElement(AppShell, {
      page: 'shelf',
      settings: defaultReaderSettings,
      onSettingsChange: () => undefined,
      onNavigate: () => undefined,
      onLogout: () => undefined,
      children: React.createElement('div', null, 'Default'),
    }),
  )
  assert.ok(defaultHtml.includes('class="app-sidebar"'), 'default render must emit class="app-sidebar" without is-expanded-tablet')
  assert.equal(defaultHtml.includes('is-expanded-tablet'), false, 'default render must not force expanded sidebar on tablet')
})

test('AppShell SSR - configurable mobile bottom nav supports 2, 4, and 6 tabs', () => {
  const renderWithPinned = (pinned: readonly ('shelf' | 'library' | 'explore' | 'bookmarks' | 'sources' | 'subscriptions' | 'rules' | 'webdav')[]) => {
    const html = renderToStaticMarkup(
      React.createElement(AppShell, {
        page: 'shelf',
        settings: defaultReaderSettings,
        pinnedTabs: pinned,
        onSettingsChange: () => undefined,
        onNavigate: () => undefined,
        onLogout: () => undefined,
        children: React.createElement('div', null, 'body'),
      }),
    )
    const navMatch = html.match(/<nav class="app-bottom-nav"[^>]*>([\s\S]*?)<\/nav>/)
    assert.ok(navMatch, 'bottom nav must render')
    const itemCount = (navMatch[1].match(/class="app-bottom-nav__item/g) ?? []).length
    return { html, bottomHtml: navMatch[1], itemCount }
  }

  // 2 tabs: 1 pinned + more
  const two = renderWithPinned(['shelf'])
  assert.equal(two.itemCount, 2, '1 pinned + more = 2 bottom tabs')
  assert.equal((two.html.match(/class="app-more-page-btn/g) ?? []).length, 7, '7 overflow pages in More drawer')

  // 4 tabs: default 3 pinned + more
  const four = renderWithPinned(['shelf', 'library', 'explore'])
  assert.equal(four.itemCount, 4, '3 pinned + more = 4 bottom tabs')
  assert.equal((four.html.match(/class="app-more-page-btn/g) ?? []).length, 5, '5 overflow pages in More drawer')

  // 6 tabs: max 5 pinned + more
  const six = renderWithPinned(['shelf', 'library', 'explore', 'bookmarks', 'sources'])
  assert.equal(six.itemCount, 6, '5 pinned + more = 6 bottom tabs')
  assert.equal((six.html.match(/class="app-more-page-btn/g) ?? []).length, 3, '3 overflow pages in More drawer')
})

test('main.tsx decomposition - entry stays under 80 lines and new folders have zero CSS imports', () => {
  const mainLines = readSrc('main.tsx').trimEnd().split('\n').length
  assert.ok(mainLines < 80, `main.tsx must be < 80 lines, got ${mainLines}`)

  const newFiles = [
    ...walkFiles(path.join(srcDir, 'app')),
    ...walkFiles(path.join(srcDir, 'features')),
  ]
  assert.ok(newFiles.length >= 15, 'expected decomposed app/ and features/ modules')
  for (const file of newFiles) {
    const content = fs.readFileSync(file, 'utf-8')
    assert.equal(
      /import\s+['"][^'"]*\.css['"]/.test(content),
      false,
      `${path.relative(srcDir, file)} must NOT import .css files`,
    )
  }
})

test('detail route & state hygiene - no detail-mode hiding hack, no App.sources pollution, Login has no locale switcher', () => {
  const styles = readAllStyles()
  assert.equal(styles.includes('.shelf-page.detail-mode'), false, 'legacy .shelf-page.detail-mode hiding hack must be removed')

  const sourcesPage = readSrc('features/sources/SourcesPage.tsx')
  assert.equal(
    sourcesPage.includes('onSourcesChange(values)'),
    false,
    'SourcesPage filtered load() must not overwrite global App.sources',
  )

  const login = readSrc('Login.tsx')
  assert.equal(login.includes('login-lang-switch'), false, 'Login must not render removed locale switcher')
  assert.equal(login.includes('getCurrentLocale'), false, 'Login must not reference removed getCurrentLocale')
})

test('dialog hygiene - zero native window.confirm/prompt/alert regressions across web/src/', () => {
  const files = walkFiles(srcDir)
  const offenders: string[] = []
  for (const file of files) {
    const rel = path.relative(srcDir, file)
    if (rel === path.join('ui', 'ConfirmDialog.tsx')) continue
    const lines = fs.readFileSync(file, 'utf-8').split('\n')
    lines.forEach((line, idx) => {
      if (line.trim().startsWith('*') || line.trim().startsWith('//')) return
      if (rel === 'onlineImport.tsx' && line.includes('onClick={() => void confirm()}')) return
      if (rel === 'PwaManager.tsx' && line.includes('InstallPrompt')) return
      if (rel === 'PwaManager.tsx' && line.trim().startsWith('prompt():')) return
      if (rel === 'SourceLoginModal.tsx' && line.includes('javascript:(function()')) return
      if (/\bwindow\.(?:confirm|prompt|alert)\s*\(/.test(line)) {
        offenders.push(`${rel}:${idx + 1}: ${line.trim()}`)
      } else if (!/\bawait\s+(?:confirm|prompt|alert)\s*\(/.test(line) && /\b(?:confirm|prompt|alert)\s*\(/.test(line)) {
        offenders.push(`${rel}:${idx + 1}: ${line.trim()}`)
      }
    })
  }
  assert.deepEqual(offenders, [], `Found forbidden native dialog calls:\n${offenders.join('\n')}`)
})

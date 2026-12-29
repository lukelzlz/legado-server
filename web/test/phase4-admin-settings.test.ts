import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import '../src/i18n'
import {
  BottomNavConfigurator,
  isDefaultBottomNav,
  moveBottomNavPage,
  toggleBottomNavPage,
} from '../src/features/settings/BottomNavConfigurator'
import { WebDavSettingsPage } from '../src/WebDavSettingsPage'
import { ReplaceRulesWorkspace } from '../src/features/rules/ReplaceRulesWorkspace'
import { ReplaceRulesPage } from '../src/ReplaceRulesPage'
import { ReplaceRulesModal } from '../src/ReplaceRulesModal'
import { SourceDebugPanel } from '../src/SourceDebugPanel'
import { readAllStyles } from './readAllStyles'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(here, '../src')

test('BottomNavConfigurator - pure helpers enforce 2-6 tabs (1-5 pinned + more) and safe reorder', () => {
  assert.equal(isDefaultBottomNav(['shelf', 'library', 'explore']), true)
  assert.equal(isDefaultBottomNav(['shelf', 'library']), false)

  // Add up to max 5 pinned (6 total tabs)
  let pinned = toggleBottomNavPage(['shelf', 'library', 'explore'], 'bookmarks')
  assert.deepEqual(pinned, ['shelf', 'library', 'explore', 'bookmarks'])
  pinned = toggleBottomNavPage(pinned, 'sources')
  assert.deepEqual(pinned, ['shelf', 'library', 'explore', 'bookmarks', 'sources'])
  // Adding a 6th pinned page is clamped
  const clampedMax = toggleBottomNavPage(pinned, 'rules')
  assert.equal(clampedMax.length, 5)
  assert.deepEqual(clampedMax, pinned)

  // Remove down to min 1 pinned (2 total tabs)
  let shrinking = toggleBottomNavPage(['shelf', 'library'], 'library')
  assert.deepEqual(shrinking, ['shelf'])
  // Removing the last pinned page is blocked
  const clampedMin = toggleBottomNavPage(shrinking, 'shelf')
  assert.deepEqual(clampedMin, ['shelf'])

  // Reorder left/right with boundary guards
  assert.deepEqual(moveBottomNavPage(['shelf', 'library', 'explore'], 'shelf', -1), ['shelf', 'library', 'explore'])
  assert.deepEqual(moveBottomNavPage(['shelf', 'library', 'explore'], 'explore', 1), ['shelf', 'library', 'explore'])
  assert.deepEqual(moveBottomNavPage(['shelf', 'library', 'explore'], 'library', -1), ['library', 'shelf', 'explore'])
  assert.deepEqual(moveBottomNavPage(['shelf', 'library', 'explore'], 'library', 1), ['shelf', 'explore', 'library'])
})

test('BottomNavConfigurator - SSR renders default 4-tab preview, 8 toggle buttons, and reorder controls', () => {
  const html = renderToStaticMarkup(React.createElement(BottomNavConfigurator))

  assert.ok(html.includes('data-testid="bottom-nav-configurator"'))
  assert.ok(html.includes('4 / 6'))
  assert.ok(html.includes('3 / 5'))
  assert.ok(html.includes('bnav-preview-bar'))
  assert.ok(html.includes('更多（固定）'))
  assert.ok(html.includes('恢复默认'))

  const availableButtons = (html.match(/class="bnav-available-btn/g) || []).length
  assert.equal(availableButtons, 8, 'must expose all 8 top-level pages as toggle controls')

  const previewItems = (html.match(/class="bnav-preview-item/g) || []).length
  assert.equal(previewItems, 4, 'default preview must show 3 pinned + 1 more = 4 tabs')
})

test('WebDavSettingsPage - renders 4 always-mounted sections with sticky anchor bar and theme/locale controls', () => {
  const html = renderToStaticMarkup(React.createElement(WebDavSettingsPage))

  // Sticky anchor jump bar
  assert.ok(html.includes('settings-anchor-bar'))
  for (const id of ['section-general', 'section-webdav', 'section-backup', 'section-cache']) {
    assert.ok(html.includes(`id="${id}"`), `must mount visible #${id}`)
    assert.ok(html.includes(`href="#${id}"`), `anchor bar must link to #${id}`)
  }

  // General section controls
  const themeRadios = (html.match(/class="settings-theme-chip/g) || []).length
  assert.equal(themeRadios, 6, 'must render 5 presets + auto theme picker')
  const localeButtons = (html.match(/class="settings-locale-btn/g) || []).length
  assert.equal(localeButtons, 2, 'must render all 2 locale buttons')
  assert.ok(html.includes('href="/simple/"'), 'must expose /simple/ e-ink link')
  assert.ok(html.includes('data-testid="bottom-nav-configurator"'), 'must embed bottom nav configurator')

  // Advanced debug collapsed inside <details>
  assert.ok(html.includes('<details class="settings-details">'))
})

test('ReplaceRulesWorkspace - renders page and sheet variants cleanly without inline styles', () => {
  const pageHtml = renderToStaticMarkup(React.createElement(ReplaceRulesWorkspace, { variant: 'page' }))
  assert.ok(pageHtml.includes('rules-page-container'))
  assert.ok(pageHtml.includes('source-sidebar-top-actions'))
  assert.ok(pageHtml.includes('rules-toolbar'))

  const pageWrapperHtml = renderToStaticMarkup(React.createElement(ReplaceRulesPage))
  assert.ok(pageWrapperHtml.includes('rules-page-container'))

  const sheetHtml = renderToStaticMarkup(
    React.createElement(ReplaceRulesWorkspace, {
      variant: 'sheet',
      isOpen: true,
      currentBookName: '测试书籍',
      onClose: () => {},
    }),
  )
  assert.ok(sheetHtml.includes('rules-workspace-sheet'))
  assert.ok(sheetHtml.includes('当前书专用'))
  assert.ok(sheetHtml.includes('ui-dialog'))

  const modalWrapperHtml = renderToStaticMarkup(
    React.createElement(ReplaceRulesModal, {
      isOpen: true,
      onClose: () => {},
    }),
  )
  assert.ok(modalWrapperHtml.includes('rules-workspace-sheet'))

  // Ensure zero inline style="" attributes in ReplaceRulesWorkspace & thin wrappers
  assert.equal(/style=/.test(pageHtml), false, 'page variant must have zero inline styles')
  assert.equal(/style=/.test(sheetHtml), false, 'sheet variant must have zero inline styles')
})

test('SourceDebugPanel - is directly importable in Node and renders via renderToStaticMarkup', () => {
  const html = renderToStaticMarkup(
    React.createElement(SourceDebugPanel, {
      sourceId: 'test-source',
      text: '{"bookSourceUrl":"https://example.com"}',
      savedJson: '{"bookSourceUrl":"https://example.com"}',
      onSave: async () => true,
    }),
  )
  assert.ok(html.includes('dj-panel'))
  assert.ok(html.includes('在线调试'))
  assert.ok(html.includes('一键全链路'))
  assert.equal(fs.existsSync(path.join(srcDir, 'sourceDebugPanel.css')), false, 'sourceDebugPanel.css must be deleted')
})

test('Phase 4 hygiene - zero CSS imports in owned TSX, styles registered, no nested backdrops, blurless preserved', () => {
  const ownedTsx = [
    'WebDavSettingsPage.tsx',
    'features/settings/BottomNavConfigurator.tsx',
    'features/settings/GeneralSettingsSection.tsx',
    'ReplaceRulesPage.tsx',
    'ReplaceRulesModal.tsx',
    'features/rules/ReplaceRulesWorkspace.tsx',
    'features/sources/SourcesPage.tsx',
    'features/sources/SourceEditor.tsx',
    'SourceDebugPanel.tsx',
    'SourceLoginModal.tsx',
    'SourceWebViewModal.tsx',
    'HttpTtsManagerModal.tsx',
    'NetworkImportModal.tsx',
    'SubscriptionPage.tsx',
  ]
  for (const rel of ownedTsx) {
    const content = fs.readFileSync(path.join(srcDir, rel), 'utf8')
    assert.equal(/import\s+['"][^'"]+\.css['"]/.test(content), false, `${rel} must not import CSS`)
  }

  // Feature CSS files must exist and be aggregated by styles.css
  const stylesEntry = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8')
  for (const f of ['settings.css', 'rules.css', 'sources.css']) {
    assert.ok(fs.existsSync(path.join(srcDir, 'styles/features', f)), `styles/features/${f} must exist`)
    assert.ok(stylesEntry.includes(`./styles/features/${f}`), `styles.css must import ${f}`)
  }

  const allCss = readAllStyles()
  assert.ok(allCss.includes('.dj-panel'), 'SourceDebugPanel styles must live in aggregated CSS')
  assert.ok(allCss.includes('.modal-backdrop.is-blurless'), 'is-blurless rule must exist')

  // Verify iframe blurless flags preserved
  const webViewSrc = fs.readFileSync(path.join(srcDir, 'SourceWebViewModal.tsx'), 'utf8')
  const loginSrc = fs.readFileSync(path.join(srcDir, 'SourceLoginModal.tsx'), 'utf8')
  assert.ok(webViewSrc.includes('is-blurless'), 'SourceWebViewModal must preserve is-blurless')
  assert.ok(loginSrc.includes('is-blurless'), 'SourceLoginModal must preserve is-blurless')

  // Verify no top-layer-modal-backdrop nesting inside Phase 4 refactored modals
  for (const rel of ['SourceLoginModal.tsx', 'HttpTtsManagerModal.tsx', 'features/rules/ReplaceRulesWorkspace.tsx']) {
    const src = fs.readFileSync(path.join(srcDir, rel), 'utf8')
    assert.equal(src.includes('top-layer-modal-backdrop'), false, `${rel} must not use nested modal backdrops`)
  }
})

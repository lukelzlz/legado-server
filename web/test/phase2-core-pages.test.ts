import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import '../src/i18n'
import { ConfirmProvider } from '../src/ui/ConfirmDialog'
import { ShelfPage, ShelfViewToggle } from '../src/features/shelf/ShelfPage'
import { BookDetailPage, BookManageModal } from '../src/features/shelf/BookDetailPage'
import {
  computeBookProgressPercent,
  readShelfViewMode,
  SHELF_VIEW_MODE_STORAGE_KEY,
  writeShelfViewMode,
} from '../src/features/shelf/shelfHelpers'
import type { BookshelfItem } from '../src/api'

const here = path.dirname(fileURLToPath(import.meta.url))
const readSrc = (rel: string) =>
  fs.readFileSync(path.resolve(here, '../src', rel), 'utf-8').replace(/\r\n/g, '\n')

const shelfCss = readSrc('styles/features/shelf.css')
const libraryCss = readSrc('styles/features/library.css')
const bookmarksCss = readSrc('styles/features/bookmarks.css')

function sampleBook(overrides: Partial<BookshelfItem> = {}): BookshelfItem {
  return {
    sourceId: 'https://example.com',
    bookUrl: 'https://example.com/book/1',
    name: '凡人修仙传',
    author: '忘语',
    tocUrl: 'https://example.com/book/1/toc',
    chapterIndex: 9,
    chapterTitle: '第十章 初入黄枫谷',
    totalChapters: 100,
    cachedChapters: 25,
    cacheState: 'ready',
    lastReadAt: 1700000000000,
    completed: false,
    groupName: '仙侠',
    ...overrides,
  }
}

test('shelfHelpers - SHELF_VIEW_MODE_STORAGE_KEY and SSR-safe read/write', () => {
  assert.equal(SHELF_VIEW_MODE_STORAGE_KEY, 'legado.shelfViewMode.v1')
  // Node SSR environment (window undefined) defaults cleanly to 'grid'
  assert.equal(readShelfViewMode(), 'grid')
  assert.doesNotThrow(() => writeShelfViewMode('list'))

  const store = new Map<string, string>()
  const prevWindow = (globalThis as { window?: unknown }).window
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v) },
      },
    },
  })
  try {
    assert.equal(readShelfViewMode(), 'grid')
    writeShelfViewMode('list')
    assert.equal(store.get(SHELF_VIEW_MODE_STORAGE_KEY), 'list')
    assert.equal(readShelfViewMode(), 'list')
    store.set(SHELF_VIEW_MODE_STORAGE_KEY, 'invalid-mode')
    assert.equal(readShelfViewMode(), 'grid')
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow })
    }
  }
})

test('shelfHelpers - computeBookProgressPercent calculates accurate clamped percentages', () => {
  assert.equal(computeBookProgressPercent({ completed: true, chapterIndex: 2, totalChapters: 100 }), 100)
  assert.equal(computeBookProgressPercent({ completed: false }), 0)
  assert.equal(computeBookProgressPercent({ completed: false, chapterIndex: 9, totalChapters: 100 }), 10)
  assert.equal(computeBookProgressPercent({ completed: false, chapterIndex: 150, totalChapters: 100 }), 100)
})

test('ShelfViewToggle - renders radiogroup with grid/list options and explicit type="button"', () => {
  const gridHtml = renderToStaticMarkup(
    React.createElement(ShelfViewToggle, { value: 'grid', onChange: () => {} }),
  )
  assert.ok(gridHtml.includes('role="radiogroup"'))
  assert.ok(gridHtml.includes('shelf-view-toggle'))
  assert.ok(gridHtml.includes('网格视图'))
  assert.ok(gridHtml.includes('列表视图'))
  assert.equal((gridHtml.match(/type="button"/g) ?? []).length, 2)
  assert.match(gridHtml, /aria-checked="true"[^>]*>.*网格视图/)

  const listHtml = renderToStaticMarkup(
    React.createElement(ShelfViewToggle, { value: 'list', onChange: () => {} }),
  )
  assert.match(listHtml, /aria-checked="true"[^>]*>.*列表视图/)
})

test('ShelfPage - SSR markup includes PageHeader, ShelfViewToggle, search before import', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      ConfirmProvider,
      null,
      React.createElement(ShelfPage, { theme: 'light', onOpen: () => {} }),
    ),
  )
  assert.ok(html.includes('shelf-page-header'))
  assert.ok(html.includes('shelf-view-toggle'))
  assert.ok(html.includes('shelf-subfilter-bar'))
  assert.ok(html.includes('ui-page-header'))
  const searchIdx = html.indexOf('shelf-search-btn')
  const importIdx = html.indexOf('shelf-import-btn')
  assert.ok(searchIdx >= 0 && importIdx > searchIdx, '搜索按钮必须排在导入本地按钮之前')
})

test('shelf.css - preserves 1-line title contract and ADR-040 bans', () => {
  const titleRule = shelfCss.match(/\.shelf-card-name\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(titleRule, /white-space:\s*nowrap/)
  assert.match(titleRule, /text-overflow:\s*ellipsis/)
  assert.equal(titleRule.includes('-webkit-line-clamp'), false)
  assert.equal(shelfCss.includes('content-visibility: auto'), false)
  assert.equal(shelfCss.includes('in oklch'), false)
  assert.equal(shelfCss.includes('.shelf-card-badge.cached'), false)
  assert.ok(shelfCss.includes('.shelf-list-row'))
  assert.ok(shelfCss.includes('var(--safe-bottom)'))
})

test('BookManageModal - online book renders editorial hero, progress bar, cache & clear actions', () => {
  const html = renderToStaticMarkup(
    React.createElement(BookManageModal, {
      item: sampleBook(),
      groups: [{ id: 1, name: '仙侠', bookCount: 3, sortOrder: 0, isPrivate: false }],
      theme: 'light',
      inShelf: true,
      clearingCache: false,
      clearingScope: null,
      onClose: () => {},
      onRead: () => {},
      onOpenChapter: () => {},
      onSwitchSource: () => {},
      onCache: () => {},
      onCancelCache: () => {},
      onToggleCompleted: () => {},
      onUpdateInfo: () => {},
      onClearCache: () => {},
      onRemove: () => {},
      onAddToShelf: () => {},
      onPickClearCache: () => {},
    }),
  )
  assert.ok(html.includes('凡人修仙传'))
  assert.ok(html.includes('忘语'))
  assert.ok(html.includes('book-detail-progress-track'))
  assert.ok(html.includes('book-detail-group-pill'))
  assert.ok(html.includes('shelf-card-tag-novel'))
  assert.ok(html.includes('重新缓存 / 校验全本'))
  assert.ok(html.includes('清除缓存'))
  assert.equal(html.includes('重新解析本地文件'), false)
  assert.equal(html.includes('manage-sheet-actions" hidden'), false, '操作区不应再隐藏')
})

test('BookManageModal - local book hides cache/clear and renders reparse-local action', () => {
  const html = renderToStaticMarkup(
    React.createElement(BookManageModal, {
      item: sampleBook({ sourceId: 'loc_book', bookUrl: 'local://demo.epub', bookKind: 'local' }),
      groups: [],
      theme: 'paper',
      inShelf: true,
      clearingCache: false,
      clearingScope: null,
      onClose: () => {},
      onRead: () => {},
      onOpenChapter: () => {},
      onSwitchSource: () => {},
      onCache: () => {},
      onCancelCache: () => {},
      onToggleCompleted: () => {},
      onUpdateInfo: () => {},
      onClearCache: () => {},
      onRemove: () => {},
      onAddToShelf: () => {},
      onPickClearCache: () => {},
    }),
  )
  assert.ok(html.includes('shelf-card-tag-local'))
  assert.ok(html.includes('重新解析本地文件'))
  assert.equal(html.includes('离线缓存全本'), false)
  assert.equal(html.includes('清除缓存'), false)
})

test('BookDetailPage - SSR renders first-class book-detail-route container', () => {
  const html = renderToStaticMarkup(
    React.createElement(BookDetailPage, {
      theme: 'light',
      onBack: () => {},
      onOpen: () => {},
    }),
  )
  assert.ok(html.includes('class="book-detail-route"'))
})

test('GlobalSearchModal & library.css - no body overflow mutation, uses CSS overscroll containment', () => {
  const globalSearch = readSrc('GlobalSearchModal.tsx')
  assert.equal(globalSearch.includes('body.style.overflow'), false)
  assert.ok(libraryCss.includes('overscroll-behavior: contain'))
  assert.equal(libraryCss.includes('content-visibility: auto'), false)
  assert.equal(libraryCss.includes('in oklch'), false)
  assert.equal((libraryCss.match(/^\.library-search-clear \{/gm) ?? []).length, 0)
  assert.equal((libraryCss.match(/^\.library-search-spinner \{/gm) ?? []).length, 0)
})

test('bookmarks.css & SearchScopePickerModal - zero hardcoded colors and icon-only controls', () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(bookmarksCss), false)
  assert.equal(/\brgba?\(/.test(bookmarksCss), false)
  assert.equal(bookmarksCss.includes('content-visibility: auto'), false)
  assert.equal(bookmarksCss.includes('in oklch'), false)
  const picker = readSrc('SearchScopePickerModal.tsx')
  assert.equal(picker.includes('>×<'), false)
  assert.equal(picker.includes('>⌕<'), false)
  assert.ok(readSrc('BookmarksPage.tsx').includes('<Dialog'))
})

test('i18n - Phase 2 keys exist across all 4 locales', () => {
  const required: Record<string, string[]> = {
    shelf: ['viewMode', 'viewGrid', 'viewList', 'readingPercent', 'sourceLabel', 'quickActions', 'moreActions'],
    library: ['clearScope'],
    explore: ['selectSourceHint'],
    bookmarks: ['quoteLabel', 'noteLabel'],
  }
  for (const locale of ['zh-CN', 'zh-TW', 'en-US', 'ja-JP']) {
    const data = JSON.parse(readSrc(`i18n/locales/${locale}.json`)) as Record<string, Record<string, string>>
    for (const [section, keys] of Object.entries(required)) {
      for (const key of keys) {
        assert.ok(data[section]?.[key]?.trim(), `${locale} missing ${section}.${key}`)
      }
    }
  }
})

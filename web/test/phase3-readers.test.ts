import React from 'react'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import '../src/i18n'
import { ReaderScreen } from '../src/ReaderScreen'
import { MangaReaderScreen } from '../src/MangaReaderScreen'
import { AudiobookPlayerScreen } from '../src/AudiobookPlayerScreen'
import { defaultReaderSettings, loadReaderSettings } from '../src/readerSettings'
import { ReaderHeader, ReaderIconButton } from '../src/features/reader/shared/ReaderHeader'
import { ReaderDrawer } from '../src/features/reader/shared/ReaderDrawer'
import { TocCacheFooter } from '../src/features/reader/shared/TocCacheFooter'
import { ReaderSettingsDrawer } from '../src/features/reader/novel/components/ReaderSettingsDrawer'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(here, '../src')
const readSrc = (rel: string) => readFileSync(path.resolve(srcDir, rel), 'utf8')

function walkTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkTsxFiles(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

/** Extract every `<button ...>` opening tag (multi-line & JSX-expression safe). */
function extractButtonOpeningTags(source: string): string[] {
  const tags: string[] = []
  let idx = 0
  while (idx < source.length) {
    const start = source.indexOf('<button', idx)
    if (start < 0) break
    const afterName = source[start + 7]
    if (afterName && !/[\s>]/.test(afterName)) {
      idx = start + 7
      continue
    }
    let braceDepth = 0
    let quote: string | null = null
    let i = start + 7
    while (i < source.length) {
      const ch = source[i]
      if (quote) {
        if (ch === quote && source[i - 1] !== '\\') quote = null
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch
      } else if (ch === '{') {
        braceDepth++
      } else if (ch === '}') {
        braceDepth--
      } else if (ch === '>' && braceDepth === 0) {
        tags.push(source.slice(start, i + 1))
        idx = i + 1
        break
      }
      i++
    }
    if (i >= source.length) break
  }
  return tags
}

const sampleBook = {
  details: {
    sourceId: 'https://novel.example.com',
    name: '测试长篇小说',
    author: '测试作者',
    tocUrl: 'https://novel.example.com/book/1',
  },
  bookUrl: 'https://novel.example.com/book/1',
  bookKind: 'novel',
  chapters: [
    { index: 0, title: '第一章 序幕', url: 'https://novel.example.com/c/1' },
    { index: 1, title: '第二章 启程', url: 'https://novel.example.com/c/2' },
  ],
}

test('Phase 3 shared chrome - ReaderHeader and ReaderDrawer SSR & accessibility contracts', () => {
  const headerHtml = renderToStaticMarkup(
    React.createElement(ReaderHeader, {
      title: '测试书名',
      titleTooltip: '测试书名',
      left: React.createElement(ReaderIconButton, { label: '返回', icon: 'arrowLeft', onClick: () => {} }),
      right: React.createElement(ReaderIconButton, { label: '设置', icon: 'settings', onClick: () => {} }),
    }),
  )
  assert.ok(headerHtml.includes('class="reader-header"'))
  assert.ok(headerHtml.includes('class="reader-header-title"'))
  assert.ok(headerHtml.includes('type="button"'))

  const closedRightDrawer = renderToStaticMarkup(
    React.createElement(
      ReaderDrawer,
      {
        side: 'right',
        open: false,
        onClose: () => {},
        ariaLabel: '阅读设置',
        icon: 'settings',
        title: '阅读设置',
        closeLabel: '关闭',
      },
      React.createElement('div', null, 'body'),
    ),
  )
  assert.ok(closedRightDrawer.includes('reader-drawer-right'))
  assert.ok(closedRightDrawer.includes('inert=""'), '关闭态右抽屉必须带 inert 防止 Tab 穿透')
  assert.ok(!closedRightDrawer.includes('reader-drawer-right open'))

  const openLeftDrawer = renderToStaticMarkup(
    React.createElement(
      ReaderDrawer,
      {
        side: 'left',
        open: true,
        onClose: () => {},
        ariaLabel: '目录抽屉',
        icon: 'list',
        title: '目录',
        subtitle: '共 2 章',
        closeLabel: '关闭目录',
      },
      React.createElement('div', null, 'list'),
    ),
  )
  assert.ok(openLeftDrawer.includes('reader-drawer-left open'))
  assert.ok(!openLeftDrawer.includes('inert='))
})

test('Phase 3 shared TocCacheFooter - device vs server labels (Bug #4) and isLocalBook hiding', () => {
  const baseProps = {
    totalChapters: 120,
    serverCaching: false,
    serverPercent: 0,
    serverDone: 0,
    serverPlanned: 120,
    onCancelServerCache: () => {},
    onCacheNext50: () => {},
    onCacheNext100: () => {},
    onCacheAll: () => {},
    onCacheCustomRange: () => {},
    onPrimaryCacheAction: () => {},
    onOpenManageCache: () => {},
    inShelf: true,
    onSwitchSource: () => {},
    onToggleShelf: () => {},
  }

  // Novel (device target): renders "下载到本设备"
  const deviceHtml = renderToStaticMarkup(
    React.createElement(TocCacheFooter, { ...baseProps, cacheTarget: 'device' }),
  )
  assert.ok(deviceHtml.includes('data-cache-target="device"'))
  assert.ok(deviceHtml.includes('下载到本设备'))
  assert.ok(!deviceHtml.includes('缓存全本至服务端'))

  // Manga / Audiobook (server target): renders accurate server prefetch label (Bug #4 fix)
  const serverHtml = renderToStaticMarkup(
    React.createElement(TocCacheFooter, {
      ...baseProps,
      cacheTarget: 'server',
      includeCurrentButton: true,
      currentButtonLabel: '本章',
      onCacheCurrent: () => {},
    }),
  )
  assert.ok(serverHtml.includes('data-cache-target="server"'))
  assert.ok(serverHtml.includes('缓存全本至服务端'), '服务端预取模式不得误标“下载到本设备”')
  assert.ok(!serverHtml.includes('下载到本设备'))
  assert.equal((serverHtml.match(/class="cache-range-btn"/g) ?? []).length, 5)

  // Local book: hides entire cache section while keeping switch source & shelf actions
  const localHtml = renderToStaticMarkup(
    React.createElement(TocCacheFooter, { ...baseProps, cacheTarget: 'device', isLocal: true }),
  )
  assert.ok(!localHtml.includes('drawer-cache-section'), '本地书必须隐藏整个缓存区')
  assert.ok(!localHtml.includes('cache-range-btn'))
  assert.ok(localHtml.includes('drawer-footer-actions'), '本地书仍保留换源与书架按钮')
  assert.ok(localHtml.includes('switch-source-btn'))
})

test('Phase 3 ReaderSettingsDrawer - 5+1 themes, 9 fonts with IPA link, desktop chrome toggles, Replace Rules entry', () => {
  const html = renderToStaticMarkup(
    React.createElement(ReaderSettingsDrawer, {
      open: true,
      onClose: () => {},
      settings: defaultReaderSettings,
      onChange: () => {},
      onOpenReplaceRules: () => {},
    }),
  )

  for (const theme of ['light', 'sepia', 'paper', 'dark', 'ink', 'auto']) {
    assert.ok(html.includes(`theme-choice theme-${theme}`), `设置抽屉必须包含 ${theme} 主题选项`)
  }
  for (const font of [
    'song', 'source-han-sans-sc', 'lxgw-neoxihei', 'ipaex-gothic',
    'lxgw-wenkai', 'hei', 'kai', 'fangsong', 'system',
  ]) {
    assert.ok(html.includes(`value="${font}"`), `设置抽屉必须保留字体 ${font}`)
  }
  assert.ok(html.includes('/fonts/licenses.html#lxgw-neoxihei'), '必须保留 IPA 字体许可说明链接')
  assert.ok(html.includes('常驻工具栏'), '必须提供桌面端常驻工具栏开关')
  assert.ok(html.includes('固定目录抽屉'), '必须提供固定左侧目录开关')
  assert.ok(html.includes('rules-setting-btn'), '替换净化规则入口保留在设置抽屉内')

  // Verify defaultReaderSettings includes dockToolbars & SSR loadReaderSettings works
  assert.equal(defaultReaderSettings.dockToolbars, true)
  assert.equal(loadReaderSettings().dockToolbars, true)
})

test('Phase 3 decomposition - ReaderScreen < 650 lines, zero CSS imports in reader TSX, SSR renders cleanly', () => {
  const readerSource = readSrc('ReaderScreen.tsx')
  const lineCount = readerSource.split('\n').length
  assert.ok(lineCount < 650, `ReaderScreen.tsx 必须拆解至 < 650 行（实测 ${lineCount} 行）`)

  // Zero `.css` imports across all reader modules
  const readerFiles = [
    path.resolve(srcDir, 'ReaderScreen.tsx'),
    path.resolve(srcDir, 'MangaReaderScreen.tsx'),
    path.resolve(srcDir, 'AudiobookPlayerScreen.tsx'),
    path.resolve(srcDir, 'TtsPlayerBar.tsx'),
    path.resolve(srcDir, 'TtsSettingsModal.tsx'),
    path.resolve(srcDir, 'BookmarkListModal.tsx'),
    path.resolve(srcDir, 'OfflineCacheModal.tsx'),
    path.resolve(srcDir, 'ReaderIllustration.tsx'),
    ...walkTsxFiles(path.resolve(srcDir, 'features/reader')),
  ]
  for (const file of readerFiles) {
    const content = readFileSync(file, 'utf8')
    assert.ok(!/import\s+['"][^'"]+\.css['"]/.test(content), `禁止在 .tsx/.ts 中导入 .css：${path.relative(srcDir, file)}`)
  }

  // Novel ReaderScreen SSR renders cleanly (scroll + paginate + empty chapters)
  const scrollHtml = renderToStaticMarkup(
    React.createElement(ReaderScreen, {
      openBook: sampleBook,
      startIndex: 0,
      settings: defaultReaderSettings,
      onSettingsChange: () => {},
      onClose: () => {},
    }),
  )
  assert.ok(scrollHtml.includes('reading-scroll-window'))
  assert.ok(scrollHtml.includes('reader-header'))
  assert.ok(scrollHtml.includes('reader-floating-footer'))
  // Replace Rules must NOT be in the top header
  const headerSlice = scrollHtml.slice(scrollHtml.indexOf('<header class="reader-header"'), scrollHtml.indexOf('</header>'))
  assert.ok(!headerSlice.includes('替换'), '替换净化规则严禁放回阅读器顶栏')

  const paginateHtml = renderToStaticMarkup(
    React.createElement(ReaderScreen, {
      openBook: sampleBook,
      startIndex: 0,
      settings: { ...defaultReaderSettings, pageMode: 'paginate' },
      onSettingsChange: () => {},
      onClose: () => {},
    }),
  )
  assert.ok(paginateHtml.includes('reader-paginated-wrap'))
})

test('Phase 3 Bug Fix #1 - Manga & Audiobook toggleShelf/refreshShelfState/cancelCache use activeBook (never stale openBook)', () => {
  for (const [name, file, cancelFn] of [
    ['Manga', 'MangaReaderScreen.tsx', 'cancelOffline'],
    ['Audiobook', 'AudiobookPlayerScreen.tsx', 'cancelCache'],
  ] as const) {
    const source = readSrc(file)
    for (const fnName of ['refreshShelfState', 'toggleShelf', cancelFn]) {
      const start = source.indexOf(`const ${fnName} = useCallback(`)
      assert.ok(start >= 0, `${name}: 必须存在 ${fnName}`)
      const end = source.indexOf('\n  }, [', start)
      assert.ok(end > start, `${name}: 能截取 ${fnName} 函数体`)
      const body = source.slice(start, end + 80)
      assert.ok(body.includes('activeBook.'), `${name}.${fnName} 必须读取 activeBook`)
      assert.ok(!body.includes('openBook.'), `${name}.${fnName} 不得读取过期 openBook`)
    }
  }
})

test('Phase 3 Bug Fix #2 - Manga & Audiobook retry button increments retryNonce instead of no-op setChapterIndex(c => c)', () => {
  for (const [name, file] of [
    ['Manga', 'MangaReaderScreen.tsx'],
    ['Audiobook', 'AudiobookPlayerScreen.tsx'],
  ] as const) {
    const source = readSrc(file)
    assert.ok(source.includes('const [retryNonce, setRetryNonce] = useState(0)'), `${name}: 必须声明 retryNonce 状态`)
    assert.ok(source.includes('setRetryNonce(n => n + 1)'), `${name}: 重试按钮必须自增 retryNonce`)
    assert.ok(!source.includes('setChapterIndex(current => current)'), `${name}: 禁止保留空操作 setChapterIndex(current => current)`)
    assert.match(source, /\[chapterIndex,\s*retryNonce,/, `${name}: 清单加载 effect 必须依赖 retryNonce`)
  }
})

test('Phase 3 Bug Fix #3 - Novel source switch resets stream when EITHER bookUrl OR sourceId changes', () => {
  const chapterHook = readSrc('features/reader/novel/hooks/useChapterContent.ts')
  const scrollHook = readSrc('features/reader/novel/hooks/useScrollStream.ts')

  assert.match(
    chapterHook,
    /newOpenBook\.bookUrl !== currentBook\.bookUrl \|\|\s*newOpenBook\.details\.sourceId !== currentBook\.details\.sourceId/,
    'handleSwitchSource 必须在 bookUrl 或 sourceId 任一变化时重置流',
  )
  assert.ok(
    scrollHook.includes('const bookIdentity = `${currentBook.details.sourceId}::${currentBook.bookUrl}`'),
    'useScrollStream 必须以 sourceId::bookUrl 复合标识检测换源重置',
  )
})

test('Phase 3 Bug Fix #4 (Button hygiene) - ALL <button> elements across reader modules explicitly set type="button"', () => {
  const files = [
    'ReaderScreen.tsx',
    'MangaReaderScreen.tsx',
    'AudiobookPlayerScreen.tsx',
    'TtsPlayerBar.tsx',
    'TtsSettingsModal.tsx',
    'BookmarkListModal.tsx',
    'OfflineCacheModal.tsx',
    'ReaderIllustration.tsx',
    ...walkTsxFiles(path.resolve(srcDir, 'features/reader')).map(f => path.relative(srcDir, f)),
  ]
  const missing: string[] = []
  for (const rel of files) {
    const source = readSrc(rel)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    for (const tag of extractButtonOpeningTags(source)) {
      if (!/\btype\s*=\s*["']button["']/.test(tag) && !/\{\.\.\.buttonProps\}/.test(tag)) {
        missing.push(`${rel}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`)
      }
    }
  }
  assert.deepEqual(missing, [], `以下阅读器按钮缺少显式 type="button"：\n${missing.join('\n')}`)
})

test('Phase 3 CSS hygiene - web/src/styles/reader.css adheres to ADR-040 & design constraints', () => {
  const readerCss = readSrc('styles/reader.css')
  const cssNoComments = readerCss.replace(/\/\*[\s\S]*?\*\//g, '')

  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssNoComments), 'reader.css 严禁硬编码 hex 颜色')
  assert.ok(!/\brgba?\(/.test(cssNoComments), 'reader.css 严禁硬编码 rgb()/rgba() 颜色')
  assert.ok(!/content-visibility\s*:\s*auto/.test(cssNoComments), '严禁使用 content-visibility: auto')
  assert.ok(!/text-wrap\s*:\s*pretty/.test(cssNoComments), '严禁对 CJK 正文使用 text-wrap: pretty')
  assert.ok(!/\.audiobook-backdrop[\s\S]{0,120}backdrop-filter/.test(cssNoComments), '有声书模糊封面严禁使用 backdrop-filter')
  assert.match(cssNoComments, /\.reader-drawer-right:not\(\.open\)\s*\{\s*visibility:\s*hidden;/)
  assert.match(cssNoComments, /\.reader-workspace-immersive\.toolbars-hidden > \.reader-header[\s\S]*?opacity:\s*0;[\s\S]*?pointer-events:\s*none;/)

  // Verify styles.css registers reader.css in layer(components)
  const stylesEntry = readSrc('styles.css')
  assert.ok(stylesEntry.includes('@import "./styles/reader.css" layer(components);'))

  // Verify Manga & Audiobook SSR render server-prefetch label accurately
  const mangaHtml = renderToStaticMarkup(
    React.createElement(MangaReaderScreen, {
      openBook: { ...sampleBook, bookKind: 'comic' },
      startIndex: 0,
      onClose: () => {},
      theme: 'sepia',
    }),
  )
  assert.ok(mangaHtml.includes('theme-sepia'))
  assert.ok(mangaHtml.includes('缓存全本至服务端'))

  const audioHtml = renderToStaticMarkup(
    React.createElement(AudiobookPlayerScreen, {
      openBook: { ...sampleBook, bookKind: 'audio' },
      startIndex: 0,
      onClose: () => {},
      theme: 'ink',
    }),
  )
  assert.ok(audioHtml.includes('theme-ink'))
  assert.ok(audioHtml.includes('缓存全本至服务端'))
})

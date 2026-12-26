// From web/: CHROMIUM_EXECUTABLE=/path/to/chromium npx tsx test/e2e-reader-appearance.ts
// No backend, production URLs, credentials, or persistent browser profile are used.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { createServer as createViteServer } from 'vite'
import type { BookshelfItem, Chapter, ReadingProgress } from '../src/api'

const root = fileURLToPath(new URL('../', import.meta.url))
const executablePath = process.env.CHROMIUM_EXECUTABLE
const sourceId = 'appearance-fixture'
const longSourceName = '测试书源·'.repeat(22)
const longCategoryName = '热门原创长篇分类·'.repeat(16)
const bookUrl = 'https://appearance.invalid/book'
const chapters: Chapter[] = ['第一章 雨夜', '第二章 清晨', '第三章 归途'].map((title, index) => ({ index, title, url: `${bookUrl}/${index}` }))
const book: BookshelfItem = { sourceId, bookUrl, name: '排版测试手记', author: '测试作者', tocUrl: bookUrl, bookKind: 'text', chapterIndex: 0, lastReadAt: 1, cachedChapters: 0, totalChapters: chapters.length, cacheState: 'idle', completed: false }
const body = Array.from({ length: 100 }, (_, i) => `第${i + 1}段。窗外落了细雨，远处的灯依次亮起。她翻了一页，任夜色慢慢沉下来。风穿过树梢，巷子里的灯火倒映在河面上。`).join('\n\n')
const fonts = [
  ['source-han-sans-sc', /source-han-sans-sc/i, /source\s*han\s*sans/i],
  ['lxgw-neoxihei', /lxgw-neoxihei/i, /lxgw\s*neo\s*xi\s*hei/i],
  ['lxgw-wenkai', /lxgw-wenkai/i, /lxgw\s*wen\s*kai/i],
  ['ipaex-gothic', /ipaexg00401/i, /ipaex\s*gothic/i],
] as const
const settings = '.reader-drawer-right.open'
const toc = '.reader-drawer-left.open'
const more = '.reader-more-dialog[open]'
const preview = `${settings} .reader-type-preview p`
const paragraphs = '.reading-content[data-chapter-index="0"] .reader-paragraph'

async function dismiss(page: Page, selector: string) {
  await page.keyboard.press('Escape')
  await page.waitForSelector(selector, { hidden: true })
}

async function clickWhenReachable(page: Page, selector: string) {
  await page.waitForFunction(selector => {
    const button = document.querySelector(selector)
    if (!button || button.closest('[inert]') || button.closest('.reader-drawer')?.getAnimations().some(animation => animation.playState === 'running')) return false
    const rect = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }, {}, selector)
  await page.click(selector)
}

async function clickText(page: Page, selector: string, label: string) {
  const buttons = await page.$$(selector)
  for (let i = 0; i < buttons.length; i++) {
    const button = buttons[i]
    if (await button.evaluate(el => el.textContent?.trim()) !== label) continue
    if (selector.startsWith('.mobile-reader-nav')) await clickWhenReachable(page, `${selector}:nth-child(${i + 1})`)
    else await button.click()
    return
  }
  assert.fail(`No button labeled ${label} under ${selector}`)
}

async function overflow(page: Page, state: string) {
  const sizes = await page.evaluate(() => ({
    viewport: innerWidth,
    root: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    reader: document.querySelector('.reader-workspace')?.scrollWidth,
    content: document.querySelector('.reading-scroll-window')?.scrollWidth,
    toc: document.querySelector('.reader-drawer-left.open')?.scrollWidth ?? 0,
    settings: document.querySelector('.reader-drawer-right.open')?.scrollWidth ?? 0,
    dialog: document.querySelector('.reader-more-dialog[open]')?.scrollWidth ?? 0,
  }))
  assert.equal(sizes.viewport, 390)
  for (const width of Object.values(sizes)) assert.ok(width !== undefined && width <= 390, `${state} overflows: ${JSON.stringify(sizes)}`)
}

async function anchor(page: Page) {
  return await page.$$eval(paragraphs, nodes => {
    const port = document.querySelector('.reading-scroll-window')!
    const baseline = port.getBoundingClientRect().top + 72
    const index = nodes.findIndex(node => node.getBoundingClientRect().bottom >= baseline)
    return { chapter: nodes[index]?.closest('article')?.dataset.chapterIndex, paragraph: index, y: port.scrollTop }
  })
}

async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
}

async function checkAnchor(page: Page, before: Awaited<ReturnType<typeof anchor>>, action: string) {
  await settle(page)
  const after = await anchor(page)
  assert.equal(after.chapter, before.chapter, `${action}: wrong chapter`)
  assert.ok(Math.abs(after.paragraph - before.paragraph) <= 1, `${action}: ${JSON.stringify(before)} → ${JSON.stringify(after)}`)
  assert.ok(after.y > 0, `${action}: scrolled to top`)
  console.log(`${action}: paragraph ${before.paragraph} → ${after.paragraph} (scrollY ${before.y} → ${after.y})`)
}

async function dockedGeometry(page: Page, selector = '.reading-scroll-window') {
  const geometry = await page.evaluate(selector => {
    const header = document.querySelector<HTMLElement>('.reader-header')!
    const footer = document.querySelector<HTMLElement>('.reader-floating-footer')!
    const content = document.querySelector(selector)!.getBoundingClientRect()
    return {
      headerBottom: header.getBoundingClientRect().bottom,
      footerTop: footer.getBoundingClientRect().top,
      contentTop: content.top,
      contentBottom: content.bottom,
      inert: header.inert || footer.inert,
      footerBottom: footer.getBoundingClientRect().bottom,
      height: innerHeight,
      documentY: scrollY,
    }
  }, selector)
  assert.equal(geometry.inert, false)
  assert.equal(geometry.documentY, 0)
  assert.ok(geometry.headerBottom > 0 && geometry.contentBottom > geometry.contentTop)
  assert.ok(geometry.contentTop >= geometry.headerBottom - 1)
  assert.ok(geometry.contentBottom <= geometry.footerTop + 1)
  assert.ok(geometry.footerTop < geometry.height && geometry.footerBottom <= geometry.height + 1)
  return geometry
}

async function mobileChecks(page: Page, requestedFonts: Set<string>, servedFonts: Set<string>) {
  const nav = '.mobile-reader-nav'
  const buttons = `${nav} button`
  const initial = await dockedGeometry(page)
  await page.touchscreen.tap(195, 422)
  assert.deepEqual(await dockedGeometry(page), initial)
  assert.deepEqual(await page.$$eval(buttons, nodes => nodes.map(el => Array.from(el.querySelectorAll('span'), span => span.textContent).join(' '))), ['目录', 'Aa 排版', '夜读', '更多'])
  await overflow(page, 'toolbar')

  await clickText(page, buttons, '目录')
  await page.waitForSelector(toc, { visible: true })
  assert.match(await page.$eval(toc, el => el.textContent ?? ''), /第一章 雨夜/)
  await overflow(page, 'TOC')
  await dismiss(page, toc)

  await clickText(page, buttons, '更多')
  await page.waitForSelector(more, { visible: true })
  assert.equal(await page.$eval(more, el => el.matches(':modal')), true)
  assert.deepEqual(await page.$$eval(`${more} .reader-more-actions button`, nodes => nodes.map(el => el.textContent?.trim())), ['添加书签', '书签', '换源', '刷新当前章节', '管理本设备离线缓存'])
  await overflow(page, 'more')
  await dismiss(page, more)

  await clickText(page, buttons, '夜读')
  await page.waitForSelector('.reader-workspace.theme-dark')
  assert.equal(await page.$eval(`${nav} button[aria-pressed]`, el => el.getAttribute('aria-pressed')), 'true')
  await clickText(page, buttons, '夜读')
  await page.waitForSelector('.reader-workspace.theme-light')

  // Real vertical scrolling updates the reader's own progress before typography changes.
  await page.$eval(`${paragraphs}[data-paragraph-index="35"]`, el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await settle(page)
  const before = await anchor(page)
  assert.equal(before.chapter, '0')
  assert.ok(before.paragraph >= 34 && before.paragraph <= 37, JSON.stringify(before))
  assert.deepEqual(await dockedGeometry(page), initial)
  await clickWhenReachable(page, `${buttons}:nth-child(2)`)
  await page.waitForSelector(settings, { visible: true })
  const presetButtons = `${settings} .reader-presets button`
  assert.deepEqual(await page.$$eval(presetButtons, nodes => nodes.map(el => el.textContent?.trim())), ['纸页', '夜读', '大字'])
  assert.ok((await page.$eval(preview, el => el.getBoundingClientRect().height)) > 0)
  for (const [label, theme, size] of [['纸页', 'paper', '19px'], ['夜读', 'dark', '19px'], ['大字', 'dark', '26px']]) {
    await clickText(page, presetButtons, label)
    await page.waitForSelector(`.reader-workspace.theme-${theme}`)
    assert.equal(await page.$eval(`${presetButtons}[aria-pressed="true"]`, el => el.textContent?.trim()), label)
    assert.equal(await page.$eval(preview, el => getComputedStyle(el).fontSize), size)
    await checkAnchor(page, before, `Mobile preset ${label}`)
    await overflow(page, label)
  }
  const advanced = `${settings} .reader-advanced`
  const range = `${advanced} input[type="range"]`
  assert.equal(await page.$eval(advanced, el => (el as HTMLDetailsElement).open), false)
  await page.click(`${advanced} summary`)
  await page.waitForSelector(`${advanced}[open] input`, { visible: true })
  assert.equal((await page.$$(range)).length, 5)
  const oldSpacing = await page.$eval(preview, el => getComputedStyle(el).letterSpacing)
  await page.focus(range)
  await page.keyboard.press('ArrowRight')
  assert.notEqual(await page.$eval(preview, el => getComputedStyle(el).letterSpacing), oldSpacing)
  await checkAnchor(page, before, 'Mobile advanced spacing')
  await overflow(page, 'advanced settings')

  const select = `${settings} .font-select select`
  const options = await page.$$eval(`${select} option`, nodes => nodes.map(el => el.value))
  for (const [id, path] of fonts) {
    assert.ok(options.includes(id), `Missing ${id} option`)
    assert.ok(![...requestedFonts].some(url => path.test(url)), `${id} requested before selection`)
  }
  const cdp = await page.createCDPSession()
  try {
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    for (const [id, path, family] of fonts) {
      assert.ok(![...requestedFonts].some(url => path.test(url)), `${id} was not loaded on demand`)
      const response = page.waitForResponse(res => res.request().resourceType() === 'font' && path.test(res.url()) && res.ok())
      const [res] = await Promise.all([response, page.select(select, id)])
      await settle(page)
      assert.ok(servedFonts.has(res.url()))
      const { root: doc } = await cdp.send('DOM.getDocument')
      for (const target of [preview, `${paragraphs}[data-paragraph-index="35"]`]) {
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: target })
        assert.ok(nodeId, `Missing ${target}`)
        const { fonts: faces } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
        const actual = faces.find(face => face.isCustomFont && face.glyphCount > 10 && family.test(`${face.familyName} ${face.postScriptName}`))
        assert.ok(actual, `${id} did not render Chinese glyphs in ${target}: ${JSON.stringify(faces)}`)
        console.log(`${id} ${target === preview ? 'preview' : 'body'}: ${actual.familyName}, ${actual.glyphCount} glyphs (HTTP ${res.status()})`)
      }
      await checkAnchor(page, before, `Mobile font ${id}`)
      await overflow(page, id)
    }
  } finally {
    await cdp.detach()
  }
  await dismiss(page, settings)
  await overflow(page, 'drawer closed')
  console.log('390px mobile: four controls, Escape, live presets/advanced settings, lazy fonts, position and overflow passed')
}

async function desktopChecks(page: Page) {
  const initial = await dockedGeometry(page)
  await page.keyboard.press('m')
  assert.deepEqual(await dockedGeometry(page), initial)
  await page.keyboard.press('PageDown')
  await page.waitForFunction(() => document.querySelector('.reading-scroll-window')!.scrollTop > 100)
  assert.deepEqual(await dockedGeometry(page), initial)
  await page.waitForSelector('.mobile-reader-nav', { hidden: true })
  for (const label of ['返回书架', '目录', '正文', '刷新当前章节', '换源', '书签', '阅读设置', '朗读本章', '更多']) {
    await page.waitForSelector(`.reader-header button[aria-label="${label}"]`, { visible: true })
  }
  const catalog = '.reader-header button[aria-label="目录"]'
  await page.click(catalog)
  await page.waitForSelector(toc, { visible: true })
  await clickWhenReachable(page, `${toc} button[aria-label="固定目录到侧边栏"]`)
  await page.waitForSelector('.reader-workspace.sidebar-pinned')
  await page.waitForFunction(() => document.querySelector('.reading-scroll-window')!.getBoundingClientRect().left >= 299)
  await dockedGeometry(page)
  await clickWhenReachable(page, '.reader-drawer-left button[aria-label="取消固定目录"]')
  await page.waitForSelector('.reader-workspace.sidebar-pinned', { hidden: true })
  await dismiss(page, toc)
  await page.click('.reader-header button[aria-label="阅读设置"]')
  await page.waitForSelector(preview, { visible: true })
  await dismiss(page, settings)
  await page.click('.reader-header button[aria-label="更多"]')
  await page.waitForSelector(more, { visible: true })
  await dismiss(page, more)
  await page.click('.reader-header button[aria-label="阅读设置"]')
  await clickText(page, `${settings} .page-modes button`, '平移分页')
  await dismiss(page, settings)
  await dockedGeometry(page, '.reader-paginated-wrap')
  await clickWhenReachable(page, '.reader-chapter-btn:not(.prev)')
  await page.waitForFunction(() => document.querySelector('.reader-paginated-footer')?.textContent?.includes('第二章 清晨1 /'))
  await page.$eval('.reader-chapter-btn:not(.prev)', el => (el as HTMLButtonElement).blur())
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(() => {
    const footer = document.querySelector('.reader-paginated-footer')
    const [current, count] = (footer?.lastElementChild?.textContent ?? '').split(' / ').map(Number)
    return footer?.textContent?.includes('第一章 雨夜') && current === count && count > 1
  })
  await dockedGeometry(page, '.reader-paginated-wrap')
  await page.click('.reader-header button[aria-label="阅读设置"]')
  await clickText(page, `${settings} .page-modes button`, '连续滚动')
  await dismiss(page, settings)
  await page.waitForSelector('.reading-scroll-window')
  await dockedGeometry(page)
  console.log('1280px desktop: toolbar, desktop-only controls, TOC pin/unpin, settings and more passed')
}

async function discoverChecks(page: Page, origin: string) {
  await page.goto(`${origin}/#explore`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.explore-book-name', { visible: true })
  assert.equal(await page.$eval('.explore-book-name', el => el.textContent), '红楼旧事')
  assert.equal(await page.$eval('.explore-book-author', el => el.textContent?.trim()), '黑鸦')
  for (const [selector, label] of [['.explore-source-item-title', longSourceName], ['.explore-category-tag', longCategoryName]]) {
    const box = await page.$eval(selector, el => ({ text: el.textContent, h: el.clientHeight, scrollH: el.scrollHeight, w: el.clientWidth, scrollW: el.scrollWidth, line: Number.parseFloat(getComputedStyle(el).lineHeight) }))
    assert.equal(box.text, label)
    assert.ok(box.h > (box.line || 20) && box.scrollH <= box.h && box.scrollW <= box.w, `${selector} should wrap: ${JSON.stringify(box)}`)
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(await page.$eval('.app-page-header nav [aria-current="page"]', el => el.textContent?.trim()), '发现')
  console.log('Discover: correct metadata, fully wrapped source/category labels and no page overflow')
}

async function main() {
  assert.ok(executablePath, 'Set CHROMIUM_EXECUTABLE to a local Chromium executable')
  const cacheDir = await mkdtemp(join(tmpdir(), 'legado-reader-e2e-'))
  let vite: Awaited<ReturnType<typeof createViteServer>> | undefined
  let browser: Browser | undefined
  let progress: ReadingProgress | null = null
  const unexpectedApi: string[] = []
  const server = createHttpServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://fixture.invalid').pathname
      if (!path.startsWith('/api/')) {
        assert.ok(vite)
        vite.middlewares(req, res, () => { res.writeHead(404).end() })
        return
      }
      const key = `${req.method} ${path}`
      let result: unknown
      switch (key) {
        case 'GET /api/auth/session': result = { authenticated: true, csrfToken: 'synthetic-token' }; break
        case 'GET /api/settings/locale': result = { locale: 'zh-CN' }; break
        case 'GET /api/bookshelf': result = [book]; break
        case 'GET /api/sources':
        case 'GET /api/bookshelf/groups':
        case 'GET /api/bookmarks': result = []; break
        case 'GET /api/explore/sources': result = [{ id: sourceId, name: longSourceName, group: '测试分组' }]; break
        case 'GET /api/explore/categories': result = [{ title: longCategoryName, url: bookUrl }]; break
        case 'GET /api/explore/books': result = [{ sourceId, bookUrl, name: '红楼旧事', author: '黑鸦', intro: '测试简介。' }]; break
        case 'POST /api/books/chapters': result = chapters; break
        case 'POST /api/books/content': {
          const chunks: Buffer[] = []
          for await (const chunk of req) chunks.push(chunk)
          const data = JSON.parse(Buffer.concat(chunks).toString())
          const chapter = chapters.find(item => item.url === data.chapterUrl)
          assert.ok(chapter && data.sourceId === sourceId, 'Not a fixture chapter')
          result = { title: chapter.title, content: body }
          break
        }
        case 'GET /api/bookshelf/cached-chapters': result = { sourceId, bookUrl, cachedChapterUrls: [], cachedCount: 0, totalChapters: chapters.length }; break
        case 'GET /api/reading-progress': result = progress; break
        case 'PUT /api/reading-progress': {
          const chunks: Buffer[] = []
          for await (const chunk of req) chunks.push(chunk)
          const data = JSON.parse(Buffer.concat(chunks).toString())
          assert.ok(data.sourceId === sourceId && data.bookUrl === bookUrl, 'Not fixture progress')
          result = progress = { ...data, updatedAt: Date.now() }
          break
        }
        case 'POST /api/progress-sync/merge': result = { progress, fileFound: false }; break
        case 'POST /api/webdav/export/auto': result = { exported: false }; break
        default:
          unexpectedApi.push(key)
          res.writeHead(501).end(`Unmocked API: ${key}`)
          return
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify(result))
    })().catch(error => { unexpectedApi.push(String(error)); res.writeHead(500).end(String(error)) })
  })
  try {
    vite = await createViteServer({ root, cacheDir, configFile: false, envFile: false, appType: 'spa', plugins: [react()], server: { middlewareMode: true, hmr: { server }, watch: null, proxy: {} } })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`
    browser = await puppeteer.launch({ executablePath, headless: true, args: [
      '--disable-background-networking', '--no-sandbox',
      // Chromium implicitly bypasses proxies for all loopback addresses. Remove that
      // exception, then allow only the fixture port (including when using WebSocket).
      '--proxy-server=http://fixture-blocked.invalid:80',
      `--proxy-bypass-list=<-loopback>;127.0.0.1:${address.port}`,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ] })
    // Fresh browser contexts and no HTTP cache/service worker reuse between layouts.
    for (const mobile of [false, true]) {
      progress = null
      const context = await browser.createBrowserContext()
      const page = await context.newPage()
      const requestedFonts = new Set<string>()
      const servedFonts = new Set<string>()
      const blocked = new Set<string>()
      const errors: string[] = []
      const diagnostics: string[] = []
      page.setDefaultTimeout(12000)
      page.on('console', message => { if (message.type() === 'error' || message.type() === 'warn') diagnostics.push(message.text()) })
      page.on('response', res => { if (res.status() >= 400) diagnostics.push(`${res.status()} ${res.url()}`) })
      page.on('pageerror', error => errors.push(String(error)))
      page.on('response', res => { if (res.request().resourceType() === 'font' && res.ok()) servedFonts.add(res.url()) })
      page.on('request', req => {
        if (req.resourceType() === 'font') requestedFonts.add(req.url())
        if (new URL(req.url()).origin === origin || /^(data|blob):/.test(req.url())) return void req.continue()
        blocked.add(req.url())
        void req.abort('blockedbyclient')
      })
      try {
        await page.setBypassServiceWorker(true)
        await page.setCacheEnabled(false)
        await page.setRequestInterception(true)
        await page.evaluateOnNewDocument('globalThis.process = { env: { NODE_ENV: "test" } };')
        await page.setViewport(mobile ? { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { width: 1280, height: 900 })
        await page.goto(`${origin}/#shelf`, { waitUntil: 'domcontentloaded' })
        await page.waitForSelector('.shelf-card-cover', { visible: true })
        await page.click('.shelf-card-cover')
        await page.waitForSelector(`${paragraphs}[data-paragraph-index="35"]`)
        await settle(page)
        // Allow effects and any eager font requests after the first paint to run.
        await delay(200)
        if (mobile) await mobileChecks(page, requestedFonts, servedFonts)
        else await desktopChecks(page)
        await discoverChecks(page, origin)
        assert.deepEqual(errors, [], 'Uncaught browser errors')
        assert.deepEqual([...blocked], [], 'App attempted to leave the loopback fixture')
        assert.deepEqual(unexpectedApi, [], 'Unmocked fixture API calls')
      } catch (error) {
        console.error({ viewport: mobile ? 'mobile' : 'desktop', url: page.url(), unexpectedApi, blocked: [...blocked], errors, diagnostics, text: await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => '') })
        throw error
      } finally {
        await context.close()
      }
    }
  } finally {
    await browser?.close()
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
    await vite?.close()
    await rm(cacheDir, { recursive: true, force: true })
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1 })

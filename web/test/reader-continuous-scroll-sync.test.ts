import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildPrefetchQueue,
  chapterIndexAtViewportTop,
  computeExplicitPrependScrollY,
  initAnchorStream,
  isTopPullPrependGesture,
  shouldAppendDownstream,
  trimStreamOnReflow,
} from '../src/readerScrollStream'
import {
  computeReadingBaselineY,
  indexChapterParagraphs,
  locateParagraphByCharPos,
  resolveTargetScrollY,
  sampleViewportReadingAnchor,
  shouldPromptRemoteProgress,
} from '../src/readerProgressAnchor'
import { splitParagraphs } from '../src/readerInteractions'
import { bookmarkSnippet } from '../src/bookmarkPos'
import {
  READER_STORAGE_KEY,
  readReaderSnapshot,
  updateReaderSnapshotProgress,
  writeReaderSnapshot,
} from '../src/readerSnapshot'
import { api, setCsrfToken } from '../src/api'

const here = path.dirname(fileURLToPath(import.meta.url))
const readerSrc = [
  fs.readFileSync(path.resolve(here, '../src/ReaderScreen.tsx'), 'utf-8'),
  fs.readFileSync(path.resolve(here, '../src/features/reader/novel/components/ScrollStreamCanvas.tsx'), 'utf-8'),
  fs.readFileSync(path.resolve(here, '../src/features/reader/novel/hooks/useScrollStream.ts'), 'utf-8'),
  fs.readFileSync(path.resolve(here, '../src/features/reader/novel/hooks/useChapterContent.ts'), 'utf-8'),
  fs.readFileSync(path.resolve(here, '../src/features/reader/novel/hooks/useReaderTts.ts'), 'utf-8'),
].join('\n')

test('Anchor-First Stream: 开书与显式跳章只初始化目标单章起点（上方零骨架）', () => {
  assert.deepEqual(initAnchorStream(0, 500), { head: 0, tail: 0 })
  assert.deepEqual(initAnchorStream(299, 500), { head: 299, tail: 299 })
  assert.deepEqual(initAnchorStream(9999, 500), { head: 499, tail: 499 })
  assert.deepEqual(initAnchorStream(-5, 500), { head: 0, tail: 0 })
  assert.deepEqual(initAnchorStream(10, 0), { head: 0, tail: -1 })
})

test('Prefetch & Downward Append: 预取优先级为当前章 → 下方 2 章 → 流首上一章', () => {
  const q1 = buildPrefetchQueue(100, { head: 100, tail: 100 }, 500)
  assert.deepEqual(q1, [100, 101, 102, 99])

  const qFirst = buildPrefetchQueue(0, { head: 0, tail: 1 }, 500)
  assert.deepEqual(qFirst, [0, 1, 2], '首章无 head - 1，不越界')

  const qLast = buildPrefetchQueue(499, { head: 497, tail: 499 }, 500)
  assert.deepEqual(qLast, [499, 496], '末章向下不越界，保留流首上一章预取')

  assert.equal(shouldAppendDownstream(2200, 900), true, '流尾进入预看窗口时放行向下追加')
  assert.equal(shouldAppendDownstream(6000, 900), false, '流尾尚远时背压阻断，防止级联追加全书')
})

test('Explicit Top Prepend: 顶部下拉手势判据与前插后露出上一章末尾的落点计算', () => {
  assert.equal(isTopPullPrependGesture(0, 68, 5), true, '在顶部垂直下拉超过阈值触发前插')
  assert.equal(isTopPullPrependGesture(25, 80, 0), false, '不在流顶部（scrollY > 4）绝不误触发')
  assert.equal(isTopPullPrependGesture(0, 30, 2), false, '下拉距离不足阈值不触发')
  assert.equal(isTopPullPrependGesture(0, 70, 65), false, '横向斜滑不触发')

  // 原 head 在视口 top=64，前插一章（高 8000px）后变成 top=8064，屏高 900：
  // 纯锚定为 0 + 8000 = 8000；适度露出 0.42*900 = 378px 的上一章末尾 ⇒ 7622
  const nextY = computeExplicitPrependScrollY({
    currentScrollY: 0,
    anchorTopBefore: 64,
    anchorTopAfter: 8064,
    viewportHeight: 900,
  })
  assert.equal(nextY, 7622)

  // 若上一章极短（高 200px），钳制到 0 展示全貌，不产生负坐标
  const shortY = computeExplicitPrependScrollY({
    currentScrollY: 0,
    anchorTopBefore: 64,
    anchorTopAfter: 264,
    viewportHeight: 900,
  })
  assert.equal(shortY, 0)
})

test('Reflow Trimming: 字号/宽度重排时裁剪上方已折叠失效占位，保留当前连续已渲染正文区间', () => {
  // 流 1..10，当前读到第 8 章，其中 1..5 已折叠为占位，6..9 为真实已渲染正文，10 尚未加载
  const trimmed = trimStreamOnReflow(
    { head: 1, tail: 10 },
    8,
    new Set([1, 2, 3, 4, 5]),
    new Set([6, 7, 8, 9]),
  )
  assert.deepEqual(trimmed, { head: 6, tail: 9 })
})

test('Dual-Track Anchor: 段落字符区间与 splitParagraphs / bookmarkSnippet 严格对齐，跨尺寸重排精确锁死同一句话', () => {
  const raw = [
    '　　第一段：克莱恩醒来时头痛欲裂。',
    '',
    '  第二段：窗外绯红之月高悬于夜空，照亮书桌上的左轮与笔记。  ',
    '\t第三段：他伸手按住太阳穴，低声念出愚者的尊名。',
    '第四段：灰雾之上，古老宫殿巍然耸立，青铜长桌延伸向幽暗深处。',
  ].join('\n')

  const indexed = indexChapterParagraphs(raw)
  assert.deepEqual(
    indexed.paragraphs.map(p => p.text),
    splitParagraphs(raw),
    'indexChapterParagraphs 切出的段落文本必须与 splitParagraphs 100% 同源',
  )
  for (const p of indexed.paragraphs) {
    assert.equal(raw.slice(p.charStart, p.charEnd), p.text)
  }

  // 模拟手机窄屏（390px 宽，每段更高）：阅读基准线 baselineY = 80 正好穿过第 2 段（index=2，第三段）中点
  const baselineY = computeReadingBaselineY(844)
  const narrowScrollY = 420
  const narrowDocTops = [
    { index: 0, topDocY: 120, height: 110 },
    { index: 1, topDocY: 250, height: 170 },
    { index: 2, topDocY: 440, height: 120 }, // 视口内 top = 440 - 420 = 20 .. 140，baselineY 穿过此处
    { index: 3, topDocY: 580, height: 180 },
  ]
  const sample = sampleViewportReadingAnchor({
    sectionTop: 60 - narrowScrollY,
    sectionHeight: 760,
    paragraphMetrics: narrowDocTops.map(m => ({
      index: m.index,
      top: m.topDocY - narrowScrollY,
      height: m.height,
    })),
    indexed,
    baselineY,
  })

  assert.equal(sample.paragraphIndex, 2, '基准线命中第三段（index=2）')
  assert.ok(sample.chapterPos >= indexed.paragraphs[2].charStart && sample.chapterPos <= indexed.paragraphs[2].charEnd)
  const snippet = bookmarkSnippet(raw, sample.chapterPos, 18)
  assert.ok(indexed.paragraphs[2].text.includes(snippet.slice(0, 6)), `书签摘要应落在第三段内，实际：${snippet}`)

  // 模拟切到桌面 27 寸宽屏或调小字号（每段高度减半）：用刚才采出的 chapterPos 反解新 scrollY
  const wideBaselineY = computeReadingBaselineY(1080)
  const wideDocTops = [
    { index: 0, topDocY: 100, height: 48 },
    { index: 1, topDocY: 164, height: 72 },
    { index: 2, topDocY: 252, height: 52 },
    { index: 3, topDocY: 320, height: 80 },
  ]
  const targetWideScrollY = resolveTargetScrollY({
    chapterPos: sample.chapterPos,
    scrollPosition: sample.scrollPosition,
    sectionTopDocY: 40,
    sectionHeight: 420,
    paragraphDocMetrics: wideDocTops,
    indexed,
    baselineY: wideBaselineY,
    viewportHeight: 1080,
  })

  // 验证在宽屏新 scrollY 下重新采样，依然精确落在同一个段落、字符误差 <= 1！
  const verifyWideSample = sampleViewportReadingAnchor({
    sectionTop: 40 - targetWideScrollY,
    sectionHeight: 420,
    paragraphMetrics: wideDocTops.map(m => ({
      index: m.index,
      top: m.topDocY - targetWideScrollY,
      height: m.height,
    })),
    indexed,
    baselineY: wideBaselineY,
  })
  assert.equal(verifyWideSample.paragraphIndex, 2, '跨设备重排后必须精准锁死同一自然段')
  assert.ok(Math.abs(verifyWideSample.chapterPos - sample.chapterPos) <= 1, '跨尺寸往返字符偏移误差不超过 1 个字符')
  assert.deepEqual(locateParagraphByCharPos(indexed.paragraphs, sample.chapterPos).paragraphIndex, 2)
})

test('Cross-Device Foreground Check: 区分本机回显、微小抖动、已忽略进度与真实跨端新进度', () => {
  const local = { chapterIndex: 10, chapterPos: 1200, scrollPosition: 0.4, lastSyncedAt: 100_000 }

  assert.equal(
    shouldPromptRemoteProgress(local, { chapterIndex: 12, chapterPos: 0, scrollPosition: 0, updatedAt: 101_500 }),
    false,
    '2 秒容差内的刚写入回显不误报',
  )
  assert.equal(
    shouldPromptRemoteProgress(local, { chapterIndex: 10, chapterPos: 1320, scrollPosition: 0.42, updatedAt: 150_000 }),
    false,
    '同章 300 字以内的微小差异不打扰读者',
  )
  assert.equal(
    shouldPromptRemoteProgress(local, { chapterIndex: 10, chapterPos: 2200, scrollPosition: 0.72, updatedAt: 150_000 }),
    true,
    '同章推进超过 300 字应提示接力',
  )
  assert.equal(
    shouldPromptRemoteProgress(local, { chapterIndex: 25, chapterPos: 100, scrollPosition: 0.05, updatedAt: 160_000 }),
    true,
    '其他设备读到了不同章节应提示接力',
  )
  assert.equal(
    shouldPromptRemoteProgress(local, { chapterIndex: 25, chapterPos: 100, scrollPosition: 0.05, updatedAt: 160_000 }, 160_000),
    false,
    '用户点过「留在此处」忽略的同一版本进度不再重复弹窗',
  )
})

test('Live Snapshot & Keepalive Sync: F5 刷新快照实时更新 + keepalive 直通 + 返回书架乐观叠加', async () => {
  const sessionStore = new Map<string, string>()
  const localStore = new Map<string, string>()
  const prevSession = (globalThis as any).sessionStorage
  const prevLocal = (globalThis as any).localStorage
  const prevFetch = globalThis.fetch

  ;(globalThis as any).sessionStorage = {
    getItem: (k: string) => sessionStore.get(k) ?? null,
    setItem: (k: string, v: string) => { sessionStore.set(k, v) },
    removeItem: (k: string) => { sessionStore.delete(k) },
  }
  ;(globalThis as any).localStorage = {
    getItem: (k: string) => localStore.get(k) ?? null,
    setItem: (k: string, v: string) => { localStore.set(k, v) },
    removeItem: (k: string) => { localStore.delete(k) },
  }

  const capturedKeepalive: Array<{ url: string; keepalive?: boolean; body: any; csrf: string | null }> = []
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    if (url.includes('/api/reading-progress')) {
      const body = init?.body ? JSON.parse(String(init.body)) : null
      capturedKeepalive.push({
        url,
        keepalive: init?.keepalive,
        body,
        csrf: headers.get('X-CSRF-Token'),
      })
      return new Response(JSON.stringify({ ...body, updatedAt: Date.now() }), { status: 200 })
    }
    if (url.includes('/api/bookshelf')) {
      // 模拟返回书架瞬间服务端查询还没落完盘，仍返回旧章节 chapterIndex=0
      return new Response(JSON.stringify([
        {
          sourceId: 'src-1',
          bookUrl: 'https://book/1',
          name: '测试小说',
          tocUrl: 'https://book/1/toc',
          chapterIndex: 0,
          scrollPosition: 0,
          lastReadAt: 1000,
          cachedChapters: 0,
          totalChapters: 20,
          cacheState: 'idle',
          completed: false,
        },
      ]), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  }

  try {
    setCsrfToken('csrf-keepalive-token')
    const initialBook = {
      details: { sourceId: 'src-1', name: '测试小说', tocUrl: 'https://book/1/toc' },
      bookUrl: 'https://book/1',
      chapters: [
        { index: 0, title: '第一章', url: 'https://book/1/c0' },
        { index: 8, title: '第九章', url: 'https://book/1/c8' },
      ],
    }
    writeReaderSnapshot({ book: initialBook, index: 0 })

    // 模拟连续滚读到第 9 章（index=8，chapterPos=1640）后更新快照
    updateReaderSnapshotProgress(initialBook, {
      sourceId: 'src-1',
      bookUrl: 'https://book/1',
      chapterUrl: 'https://book/1/c8',
      chapterIndex: 8,
      scrollPosition: 0.52,
      chapterPos: 1640,
      updatedAt: 5000,
    })

    const restored = readReaderSnapshot(sessionStore.get(READER_STORAGE_KEY) ?? null)
    assert.ok(restored, '刷新后快照必须可恢复')
    assert.equal(restored.index, 8, 'F5 刷新后必须停在滚读到的第 9 章（index=8），不能退回开书第 1 章')
    assert.equal(restored.book.progress?.chapterPos, 1640, '刷新快照必须保留字符级 chapterPos')

    // 模拟关页 / 返回书架时触发 flushProgressKeepalive
    api.flushProgressKeepalive({
      sourceId: 'src-1',
      bookUrl: 'https://book/1',
      chapterUrl: 'https://book/1/c8',
      chapterIndex: 8,
      scrollPosition: 0.52,
      chapterTitle: '第九章',
      bookKind: 'novel',
      chapterPos: 1640,
    })

    assert.equal(capturedKeepalive.length, 1, 'flushProgressKeepalive 必须同步立即发出请求')
    assert.equal(capturedKeepalive[0].keepalive, true, '必须带 keepalive: true 防止页面卸载被浏览器掐断')
    assert.equal(capturedKeepalive[0].csrf, 'csrf-keepalive-token')
    assert.equal(capturedKeepalive[0].body.chapterPos, 1640)

    // 模拟立即返回书架拉列表：即使服务端尚未写完返回旧的 index=0，前端书架也即时回显最新 index=8
    const shelf = await api.bookshelf()
    assert.equal(shelf[0].chapterIndex, 8, '返回书架瞬间必须乐观叠加最新阅读章节')
    assert.equal(shelf[0].chapterPos, 1640)
  } finally {
    globalThis.fetch = prevFetch
    ;(globalThis as any).sessionStorage = prevSession
    ;(globalThis as any).localStorage = prevLocal
    setCsrfToken(null)
  }
})

test('ReaderScreen Wiring Contracts: 全流点击委托、无障碍可见、TTS 限定激活章、pagehide 挂载', () => {
  // 1. 指针事件委托在 .reading-scroll-window 容器上，而非仅 entry.isCurrent
  assert.match(
    readerSrc,
    /className="reading-scroll-window"[\s\S]{0,220}?onPointerDown=\{onPointerDown\}[\s\S]{0,120}?onPointerUp=\{onPointerUp\}/,
    '连续流容器必须统一委托指针轻触事件，修复双章同屏时点相邻章无法呼出工具栏的问题',
  )
  assert.doesNotMatch(
    readerSrc,
    /aria-hidden=\{entry\.isCurrent \? undefined : 'true'\}/,
    '屏幕内可见的相邻章正文不得标记 aria-hidden="true"',
  )

  // 2. 流起点顶部显式「加载上一章」条与下拉释放接线
  assert.match(readerSrc, /className="reader-stream-prepend-zone"/)
  assert.match(readerSrc, /handlePrependPrevChapter/)
  assert.match(readerSrc, /onTouchStart=\{onTouchStart\}|onTouchStart=\{scroll\.onScrollWindowTouchStart\}/)

  // 3. TTS 起始句拾取限定在 activeContainer 内，不误选流首章 h1
  assert.match(readerSrc, /activeContainer\?\.querySelector\('h1'\)/)
  assert.match(readerSrc, /activeContainer\.querySelectorAll<HTMLElement>\('\[data-paragraph-index\]'\)/)

  // 4. pagehide + visibilitychange + 切回前台检测接线完整
  assert.match(readerSrc, /window\.addEventListener\('pagehide', onPageHide\)/)
  assert.match(readerSrc, /checkRemoteProgressOnForeground/)
  assert.match(readerSrc, /className="reader-remote-progress-banner"/)

  // 5. 顶部边界兜底：所有区块都在基准线下方时返回最早区块下标
  assert.equal(chapterIndexAtViewportTop([{ index: 5, top: 120 }, { index: 6, top: 3200 }], 80), 5)
})

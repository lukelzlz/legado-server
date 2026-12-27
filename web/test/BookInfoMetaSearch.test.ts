import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readAllStyles } from './readAllStyles'
import { BookshelfItem, SearchResult } from '../src/api'

const source = [
  readFileSync(new URL('../src/features/shelf/BookInfoEditModal.tsx', import.meta.url), 'utf8'),
  readFileSync(new URL('../src/features/shelf/BookDetailPage.tsx', import.meta.url), 'utf8'),
  readFileSync(new URL('../src/features/shelf/ClearCacheScopeModal.tsx', import.meta.url), 'utf8'),
].join('\n')
const styles = readAllStyles()

test('BookInfoMetaSearch - candidate covers generation from alternateSources', () => {
  const localItem: BookshelfItem = {
    sourceId: 'loc_book',
    bookUrl: 'local://book-test-1',
    name: '变成魔女，但是她们都想跟我恋爱',
    author: undefined,
    tocUrl: 'local://book-test-1/toc',
    coverKey: undefined,
    lastReadAt: Date.now(),
    cachedChapters: 10,
    totalChapters: 10,
    cacheState: 'ready',
    completed: false,
    alternateSources: [
      {
        sourceId: '刺猬猫',
        name: '变成魔女，但是她们都想跟我恋爱',
        author: '魔女作者',
        bookUrl: 'https://ciweimao.example/book/1',
        coverUrl: 'https://ciweimao.example/cover.jpg',
      },
      {
        sourceId: '起点',
        name: '变成魔女，但是她们都想跟我恋爱',
        author: '魔女作者',
        bookUrl: 'https://qidian.example/book/2',
        coverUrl: 'https://qidian.example/cover2.jpg',
      },
      {
        sourceId: '聚合源',
        name: '变成魔女，但是她们都想跟我恋爱',
        author: '魔女作者',
        bookUrl: 'https://juhe.example/book/3',
        coverUrl: 'https://ciweimao.example/cover.jpg', // Duplicate cover
      }
    ]
  }

  // Deduplicate covers by URL
  const map = new Map<string, { sourceId: string; coverUrl: string }>()
  for (const alt of localItem.alternateSources || []) {
    if (alt.coverUrl && !map.has(alt.coverUrl)) {
      map.set(alt.coverUrl, { sourceId: alt.sourceId, coverUrl: alt.coverUrl })
    }
  }
  const candidateCovers = Array.from(map.values())

  assert.equal(candidateCovers.length, 2)
  assert.equal(candidateCovers[0].sourceId, '刺猬猫')
  assert.equal(candidateCovers[0].coverUrl, 'https://ciweimao.example/cover.jpg')
  assert.equal(candidateCovers[1].sourceId, '起点')
  assert.equal(candidateCovers[1].coverUrl, 'https://qidian.example/cover2.jpg')
})

test('BookInfoMetaSearch - candidate merge logic on selection', () => {
  const existingAlternates: SearchResult[] = [
    {
      sourceId: 'src-1',
      name: '小说名',
      author: '作者A',
      bookUrl: 'https://src-1.example/b1',
      coverUrl: 'https://src-1.example/c1.jpg',
    }
  ]

  const searchResults: SearchResult[] = [
    {
      sourceId: 'src-2',
      name: '小说名',
      author: '作者B',
      bookUrl: 'https://src-2.example/b2',
      coverUrl: 'https://src-2.example/c2.jpg',
    },
    {
      sourceId: 'src-3',
      name: '小说名',
      author: '作者B',
      bookUrl: 'https://src-3.example/b3',
      coverUrl: 'https://src-3.example/c3.jpg',
    }
  ]

  const chosenCandidate = searchResults[0] // src-2

  // Simulate handleApplyCandidate merge logic
  const existing = new Set(existingAlternates.map(s => `${s.sourceId}\u0000${s.bookUrl}`))
  const toAdd: SearchResult[] = []
  const candKey = `${chosenCandidate.sourceId}\u0000${chosenCandidate.bookUrl}`
  if (!existing.has(candKey)) {
    toAdd.push(chosenCandidate)
    existing.add(candKey)
  }
  for (const r of searchResults) {
    const k = `${r.sourceId}\u0000${r.bookUrl}`
    if (!existing.has(k)) {
      toAdd.push(r)
      existing.add(k)
    }
  }
  const merged = [...toAdd, ...existingAlternates]

  assert.equal(merged.length, 3)
  assert.equal(merged[0].sourceId, 'src-2') // chosen candidate prioritized
  assert.equal(merged[1].sourceId, 'src-3')
  assert.equal(merged[2].sourceId, 'src-1')
})

test('BookInfoMetaSearch - 封面换源只换封面，不改作者', () => {
  const start = source.indexOf('const handleApplyCandidate')
  const end = source.indexOf('const candidateCovers', start)
  assert.ok(start >= 0 && end > start, '未找到 handleApplyCandidate')
  const body = source.slice(start, end)
  assert.equal(/setAuthor\s*\(/.test(body), false, '选用候选只换封面，不能顺手改作者')
  assert.ok(/setCoverUrl\s*\(/.test(body), '选用候选必须更新封面')
})

test('BookInfoMetaSearch - 编辑弹窗不再显示「从备选书源选择封面」横滑列表', () => {
  assert.equal(source.includes('candidate-covers-picker'), false, '封面选择已收口到「封面换源」搜索结果，旧候选横滑列表会一直堆在底部')
})

test('BookInfoMetaSearch - 编辑弹窗封面预览带失败回退链', () => {
  const start = source.indexOf('const previewSources')
  const end = source.indexOf('const handleUploadCover', start)
  assert.ok(start >= 0 && end > start, '未找到封面预览候选链')
  const body = source.slice(start, end)
  assert.ok(body.includes('item.coverKey'), '外链失效时必须能回退到本地封面副本')
  assert.ok(body.includes('item.coverUrl'), '本地副本缺失时必须能回退到原始外链')
  assert.match(source, /onError=\{\(\) => setPreviewIndex\(/, '预览图加载失败必须继续尝试下一候选')
})

test('BookInfoMetaSearch - 搜索结果卡片不得横向溢出（选用按钮必须可见）', () => {
  assert.match(styles, /\.meta-search-results-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.match(styles, /\.meta-search-results-list\s*\{[^}]*overflow-x:\s*hidden/)
  assert.match(styles, /\.meta-search-card\s*\{[^}]*min-width:\s*0/)
  assert.match(styles, /\.meta-search-card-name\s*\{[^}]*min-width:\s*0/)
})

test('BookInfoMetaSearch - 简介编辑框使用界面字体而非等宽字体', () => {
  const rule = /\.edit-intro-textarea\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, '缺少 .edit-intro-textarea 规则')
  assert.equal(/font-family\s*:/.test(rule[1]), false, '简介是正文，不能沿用 monospace 代码字体')
  assert.match(rule[1], /font-size:\s*13px/)
})

test('BookInfoMetaSearch - 编辑/简介弹窗作为详情页兄弟节点，遮罩后详情页仍可见', () => {
  const start = source.indexOf('function BookManageModal')
  const end = source.indexOf('export function BookDetailPage', start)
  assert.ok(start >= 0 && end > start, '未找到 BookManageModal')
  const body = source.slice(start, end)
  assert.equal(/if \(introOpen\)\s*\{\s*return/.test(body), false, '简介弹窗不能提前 return 掉详情页')
  assert.equal(/if \(editingInfo\)\s*\{\s*return/.test(body), false, '编辑弹窗不能提前 return 掉详情页')
  assert.ok(body.includes('{introOpen && ('), '简介弹窗必须与详情页同级渲染')
  assert.ok(body.includes('{editingInfo && ('), '编辑弹窗必须与详情页同级渲染')
})

test('BookInfoMetaSearch - autoGrow 文本域必须在宽度变化后重算高度', () => {
  assert.match(source, /new ResizeObserver\(/, '弹窗出现滚动条后 textarea 宽度会变窄，必须用 ResizeObserver 重新量高度')
  assert.ok(source.includes('lastWidths'), 'ResizeObserver 只应在宽度变化时重算，避免高度变化造成循环')
  assert.ok(source.includes('el.offsetHeight - el.clientHeight'), 'autoGrow 必须补上边框高度，否则最后一行底部被裁 2px')
  assert.match(styles, /\.book-info-edit-body\.edit-body > \* \{ flex-shrink: 0; \}/, '可滚动表单分区不能被 flex 压扁')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readAllStyles } from './readAllStyles'

const source = [
  readFileSync(new URL('../src/features/shelf/ShelfPage.tsx', import.meta.url), 'utf8'),
  readFileSync(new URL('../src/features/shelf/BookDetailPage.tsx', import.meta.url), 'utf8'),
].join('\n')
const styles = readAllStyles()

test('shelf card shows the actual reading chapter name instead of 第 N 章 when available', () => {
  assert.ok(source.includes('item.chapterTitle'), '书架与详情页都必须读取服务端回查的真实章节标题')
  assert.match(source, /item\.chapterTitle \|\| t\('shelf\.chapterAt'/)
})

test('shelf detail tags come from the book source and are persisted in sourceTags', () => {
  assert.ok(source.includes('details?.tags'), '详情页必须使用服务端从书源提取并落库的标签')
  assert.ok(source.includes("setSourceTags(item.sourceTags || [])"), '打开详情先用数据库里存的标签秒出')
  assert.ok(source.includes('sourceTags.map'), '详情页必须渲染书源标签')
  const detailChips = source.slice(source.indexOf('className="book-detail-chips"'), source.indexOf('book-detail-quick-actions'))
  assert.ok(detailChips.includes('sourceTags.map'))
  assert.equal(detailChips.includes('shelf.readingProgress'), false)
})

test('shelf card meta keeps group tag inline next to the reading chapter (original position)', () => {
  const start = source.indexOf('className="shelf-card-meta"')
  const end = source.indexOf('shelf-card-footer', start)
  const meta = source.slice(start, end)
  const chapter = meta.indexOf('shelf-meta-chapter')
  const group = meta.indexOf('shelf-card-group-tag')
  assert.ok(chapter >= 0 && group > chapter, '分组标签必须排在在读章节之后')
  assert.equal(/flex-direction:\s*column/.test(styles.match(/\.shelf-card-meta\s*\{[^}]*\}/)?.[0] || ''), false, '分组标签不能在下一行')
})

test('shelf book titles stay on one line and ellipsize', () => {
  const rule = styles.match(/\.shelf-card-name\s*\{[^}]*\}/)?.[0] || ''
  assert.match(rule, /white-space:\s*nowrap/)
  assert.match(rule, /text-overflow:\s*ellipsis/)
  assert.equal(rule.includes('-webkit-line-clamp'), false, '书名已改回一行，不能再 clamp 两行')
})

test('long chapter names must ellipsize instead of being clipped by the card overflow', () => {
  const info = styles.match(/\.shelf-card-info\s*\{[^}]*\}/)?.[0] || ''
  assert.match(info, /grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.match(info, /min-width:\s*0/)
  assert.match(styles, /\.shelf-card-info\s*>\s*\*\s*\{[^}]*min-width:\s*0/)
  assert.match(styles, /\.shelf-meta-chapter\s*\{[^}]*min-width:\s*0/)
})

test('shelf cache badge only shows caching plus cached chapter count (no 缓存中断)', () => {
  assert.ok(source.includes("shelf.cachingWithCount"), '缓存中必须带上已缓存章节数')
  assert.equal(source.includes("t('shelf.cacheFailed'"), false, '书架不展示缓存中断')
  assert.equal(source.includes("t('shelf.cacheInterrupted'"), false, '书架轮询不再弹缓存中断')
  // 缓存数量徽标统一用绿色 ready；只有正在缓存时用橙色，不能继续用 failed 红色或黑色。
  assert.ok(source.includes("const badgeClass = isCaching ? 'caching' : 'ready'"), '缓存徽标颜色必须按是否缓存中选择')
  assert.ok(source.includes('shelf-card-badge ${badgeClass}'))
  assert.equal(styles.includes('.shelf-card-badge.cached'), false, '不能再出现黑色 cached 徽标')
})

import React from 'react'
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import '../src/i18n'
import { ExplorePage } from '../src/ExplorePage'
import { pickRecentShelfBooks } from '../src/shelfOpenBook'
import type { BookshelfItem } from '../src/api'

/** 书架条目工厂：只填测试关心的字段，其余用合法默认值。 */
function shelfItem(index: number, lastReadAt: number, overrides: Partial<BookshelfItem> = {}): BookshelfItem {
  return {
    sourceId: 'src-1',
    bookUrl: `https://example.com/book/${index}`,
    name: `书 ${index}`,
    tocUrl: `https://example.com/toc/${index}`,
    lastReadAt,
    cachedChapters: 0,
    totalChapters: 100,
    cacheState: 'idle',
    completed: false,
    ...overrides,
  }
}

test('explore shelf - 按 lastReadAt 倒序并截断到 10 本', () => {
  const items = Array.from({ length: 15 }, (_, i) => shelfItem(i, 1000 + i * 10))
  const picked = pickRecentShelfBooks(items)

  assert.equal(picked.length, 10)
  // 最近的（lastReadAt 最大）排最前
  assert.equal(picked[0].name, '书 14')
  assert.deepEqual(
    picked.map(item => item.lastReadAt),
    [...picked.map(item => item.lastReadAt)].sort((a, b) => b - a),
  )
})

test('explore shelf - 不改动传入的书架数组', () => {
  const items = [shelfItem(1, 10), shelfItem(2, 30), shelfItem(3, 20)]
  const before = items.map(item => item.name)
  pickRecentShelfBooks(items)
  assert.deepEqual(items.map(item => item.name), before)
  assert.equal(items[0].name, '书 1')
})

test('explore shelf - 空书架返回空数组（区块因此不渲染）', () => {
  assert.deepEqual(pickRecentShelfBooks([]), [])
})

test('explore shelf - 书架为空时 Discover 页不渲染我的书架条', () => {
  // 静态渲染不跑 useEffect ⇒ shelfBooks 保持初始空数组，正是「书架为空」这一档
  const html = renderToStaticMarkup(React.createElement(ExplorePage, { onOpen: () => {} }))
  assert.equal(html.includes('explore-shelf-strip'), false)
  // 原有结构不受影响
  assert.ok(html.includes('explore-page'))
  assert.ok(html.includes('explore-sidebar'))
  assert.ok(html.includes('explore-content'))
})

test('explore shelf - 样式前缀齐全且窄屏有覆盖', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  for (const selector of [
    '.explore-shelf-strip',
    '.explore-shelf-strip-track',
    '.explore-shelf-card',
    '.explore-shelf-cover',
    '.explore-shelf-name',
    '.explore-shelf-progress',
  ]) {
    assert.ok(css.includes(selector), `styles.css 必须声明 ${selector}`)
  }
  // 横向条里横向滚动 + 移动端 basis 复位
  const block = css.slice(css.indexOf('.explore-shelf-strip {'))
  assert.ok(block.includes('overflow-x: auto'))
  assert.ok(/@media \(max-width: 860px\)[\s\S]*\.explore-shelf-strip/.test(css))
})

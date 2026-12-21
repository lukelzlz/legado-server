import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bookInGroup,
  cleanIntroText,
  clearCachedIntro,
  readCachedIntro,
  splitBookGroups,
  writeCachedIntro,
} from '../src/shelfBookText.ts'

// 简介缓存用 localStorage：Node 测试环境没有，先装一个最小内存实现
const store = new Map<string, string>()
;(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
  setItem: (key: string, value: string) => { store.set(key, String(value)) },
  removeItem: (key: string) => { store.delete(key) },
  clear: () => { store.clear() },
  key: (index: number) => Array.from(store.keys())[index] ?? null,
  get length() { return store.size },
} as Storage

test('splitBookGroups - 拆分、去空白、去重', () => {
  assert.deepEqual(splitBookGroups(' A , B ,A,, '), ['A', 'B'])
  assert.deepEqual(splitBookGroups(''), [])
  assert.deepEqual(splitBookGroups(null), [])
  assert.deepEqual(splitBookGroups(undefined), [])
  assert.deepEqual(splitBookGroups('单个分组'), ['单个分组'])
})

test('bookInGroup - 多分组判定', () => {
  assert.equal(bookInGroup({ groupName: 'A,B' }, 'B'), true)
  assert.equal(bookInGroup({ groupName: 'A,B' }, 'C'), false)
  assert.equal(bookInGroup({ groupName: null }, 'A'), false)
})

test('cleanIntroText - 解码实体、剔除零宽方向符、压缩空行', () => {
  const raw = '&lrm;\n&lrm;\n简介 &amp; 更多&nbsp;文字\u200e\u200f\n\n\n\n第二段 &lt;tag&gt; &quot;q&quot; &#39;s&#39;'
  assert.equal(cleanIntroText(raw), '简介 & 更多 文字\n\n第二段 <tag> "q" \'s\'')
  assert.equal(cleanIntroText(''), '')
  assert.equal(cleanIntroText('  \n\n\n  '), '')
})

test('简介 localStorage 缓存 - 读、写、清', () => {
  store.clear()
  assert.equal(readCachedIntro('src', 'book'), null)

  writeCachedIntro('src', 'book', '一段简介')
  assert.equal(readCachedIntro('src', 'book'), '一段简介')
  assert.equal(readCachedIntro('src', 'other'), null)

  clearCachedIntro('src', 'book')
  assert.equal(readCachedIntro('src', 'book'), null)

  // 清一个不存在的键不应抛错
  clearCachedIntro('src', 'missing')
})

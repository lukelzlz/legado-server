import test from 'node:test'
import assert from 'node:assert/strict'
import { bustTocCacheUrl, formatSourceJson } from '../src/sourceFormat'

test('formatSourceJson orders keys and inserts single blank line before rule sections', () => {
  const raw = JSON.stringify({
    ruleContent: { content: '.content' },
    bookSourceUrl: 'https://example.com',
    ruleToc: { chapterList: 'li' },
    bookSourceName: '测试书源',
    ruleBookInfo: { name: 'h1' },
    ruleSearch: { bookList: '.item' },
    extraField: 123,
  })
  const formatted = formatSourceJson(raw)
  assert.deepEqual(JSON.parse(formatted), JSON.parse(raw))
  const lines = formatted.split('\n')
  assert.ok(lines[1].includes('"bookSourceName"'))
  assert.ok(formatted.includes('  },\n\n  "ruleBookInfo"'))
  assert.ok(formatted.includes('  },\n\n  "ruleToc"'))
  assert.ok(formatted.includes('  },\n\n  "ruleContent"'))
  assert.ok(!formatted.includes('\n\n\n'))
})

test('formatSourceJson preserves single-element array and empty array structure', () => {
  assert.equal(formatSourceJson('[]'), '[]')
  const single = formatSourceJson('[{"bookSourceName":"A","bookSourceUrl":"https://a.test"}]')
  assert.ok(single.startsWith('[\n  {\n    "bookSourceName": "A"'))
  assert.deepEqual(JSON.parse(single), [{ bookSourceName: 'A', bookSourceUrl: 'https://a.test' }])

  const multi = formatSourceJson('[{"bookSourceName":"A"},{"bookSourceName":"B"}]')
  assert.deepEqual(JSON.parse(multi), [{ bookSourceName: 'A' }, { bookSourceName: 'B' }])
})

test('formatSourceJson falls back to original string on invalid JSON', () => {
  const broken = '{ invalid json'
  assert.equal(formatSourceJson(broken), broken)
})

test('bustTocCacheUrl appends cache-buster safely without breaking Legado options or hash', () => {
  assert.equal(bustTocCacheUrl('https://example.com/book/1', 123), 'https://example.com/book/1?_ac=123')
  assert.equal(bustTocCacheUrl('https://example.com/book/1?id=9', 123), 'https://example.com/book/1?id=9&_ac=123')
  assert.equal(bustTocCacheUrl('https://example.com/book/1#toc', 123), 'https://example.com/book/1?_ac=123#toc')
  assert.equal(
    bustTocCacheUrl('https://example.com/book/1,{"method":"POST","body":"a=1"}', 123),
    'https://example.com/book/1,{"method":"POST","body":"a=1"}',
  )
  assert.equal(bustTocCacheUrl('data:;base64,abc', 123), 'data:;base64,abc')
})

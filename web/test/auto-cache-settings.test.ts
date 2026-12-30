import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  AUTO_CACHE_BOOKS_RANGE,
  AUTO_CACHE_INTERVAL_RANGE,
  WebDavSettingsPage,
} from '../src/WebDavSettingsPage'
import { api, setCsrfToken } from '../src/api'

test('auto cache - page renders three separate groups with two ignore-quota checkboxes', () => {
  const html = renderToStaticMarkup(React.createElement(WebDavSettingsPage))

  // 区块标题与说明
  assert.ok(html.includes('自动缓存'), 'page should contain the auto-cache section')
  // 三组**视觉上分开**（各自一个 .auto-cache-group 卡片）
  const groups = (html.match(/class="auto-cache-group"/g) || []).length
  assert.equal(groups, 3, `expected 3 auto-cache groups, got ${groups}`)
  assert.ok(html.includes('data-kind="novel"'), 'novel group should be identifiable')
  assert.ok(html.includes('data-kind="comic"'), 'comic group should be identifiable')
  assert.ok(html.includes('data-kind="audio"'), 'audio group should be identifiable')

  // 每组都有「启用」勾选 + 间隔 + 每轮本数
  const enableSwitches = (html.match(/>启用</g) || []).length
  assert.equal(enableSwitches, 3, `expected an enable switch in each of the 3 groups, got ${enableSwitches}`)
  assert.ok(html.includes('每隔'), 'interval label should be rendered')
  assert.ok(html.includes('每轮'), 'books-per-round label should be rendered')
  assert.equal((html.match(/type="number"/g) || []).length, 6, 'each group needs an interval and a books input')

  // 「忽略内存大小限制」**只有漫画与有声有**，且各自在自己那组下面
  const quotaChecks = (html.match(/>忽略内存大小限制</g) || []).length
  assert.equal(quotaChecks, 2, `expected exactly 2 ignore-quota checkboxes, got ${quotaChecks}`)

  // 组内沿用设置页既有样式，保证视觉一致
  assert.ok(html.includes('class="auto-cache-groups"'), 'groups should live in the shared grid')
  assert.ok(html.includes('export-auto-switch'), 'checkboxes should reuse the settings-page switch style')
})

test('auto cache - range constants match the server validation', () => {
  // 服务端：间隔 0.1~240 **小时**、每轮本数只要求 >= 1（无上限）
  // 见 AutoCacheScheduler.kt 的 AUTO_CACHE_MIN/MAX_INTERVAL_HOURS 与 AUTO_CACHE_MIN_BOOKS_PER_ROUND
  assert.deepEqual([...AUTO_CACHE_INTERVAL_RANGE], [0.1, 240])
  assert.equal(AUTO_CACHE_BOOKS_RANGE[0], 1)
  assert.ok(AUTO_CACHE_BOOKS_RANGE[1] >= 1000, '每轮本数应无实际上限')
})

test('auto cache - api exposes settings/run-now on the documented paths', async () => {
  const originalFetch = globalThis.fetch
  const captured: { url: string; method?: string; body?: any }[] = []

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    captured.push({ url: input.toString(), method: init?.method, body: init?.body })
    return new Response(JSON.stringify({ novelEnabled: false }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  try {
    setCsrfToken('csrf-token-abc')

    await api.autoCacheSettings()
    assert.equal(captured[0].url, '/api/auto-cache/settings')
    assert.equal(captured[0].method, undefined, 'GET should not force a method')

    // 局部更新：只提交传进来的字段
    await api.saveAutoCacheSettings({ comicEnabled: true })
    assert.equal(captured[1].url, '/api/auto-cache/settings')
    assert.equal(captured[1].method, 'PUT')
    assert.deepEqual(JSON.parse(captured[1].body), { comicEnabled: true })

    await api.saveAutoCacheSettings({ comicIgnoreQuota: true })
    assert.deepEqual(JSON.parse(captured[2].body), { comicIgnoreQuota: true })

    await api.runAutoCacheNow()
    assert.equal(captured[3].url, '/api/auto-cache/run-now')
    assert.equal(captured[3].method, 'POST')
  } finally {
    globalThis.fetch = originalFetch
  }
})

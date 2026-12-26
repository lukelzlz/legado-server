import test from 'node:test'
import assert from 'node:assert/strict'
import { api, setCsrfToken, BatchSourceResponse, SourceHealthCheckResponse } from '../src/api'
import { checkSourceHealthBatches } from '../src/sourceHealthCheck'

test('Source Batch Management & Health Check API Test Suite', async (t) => {
  setCsrfToken('mock-csrf-token')

  await t.test('api.batchSources should format enable action request correctly', async () => {
    const originalFetch = globalThis.fetch
    let capturedUrl = ''
    let capturedMethod = ''
    let capturedBody = ''
    let capturedCsrf = ''

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = input.toString()
      capturedMethod = init?.method ?? 'GET'
      capturedBody = init?.body as string
      capturedCsrf = (init?.headers as Headers).get('X-CSRF-Token') ?? ''

      const res: BatchSourceResponse = {
        ok: true,
        affected: 3,
        action: 'enable',
        message: '已成功启用 3 个书源',
      }
      return new Response(JSON.stringify(res), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    try {
      const resp = await api.batchSources('enable', ['https://s1.com', 'https://s2.com', 'https://s3.com'])
      assert.strictEqual(capturedUrl, '/api/sources/batch')
      assert.strictEqual(capturedMethod, 'POST')
      assert.strictEqual(capturedCsrf, 'mock-csrf-token')
      const parsedBody = JSON.parse(capturedBody)
      assert.strictEqual(parsedBody.action, 'enable')
      assert.deepStrictEqual(parsedBody.ids, ['https://s1.com', 'https://s2.com', 'https://s3.com'])
      assert.strictEqual(resp.ok, true)
      assert.strictEqual(resp.affected, 3)
      assert.strictEqual(resp.action, 'enable')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  await t.test('api.batchSources should format set_group action request correctly', async () => {
    const originalFetch = globalThis.fetch
    let capturedBody = ''

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = init?.body as string
      const res: BatchSourceResponse = {
        ok: true,
        affected: 2,
        action: 'set_group',
        message: '已将 2 个书源移至分组“精品推荐”',
      }
      return new Response(JSON.stringify(res), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    try {
      const resp = await api.batchSources('set_group', ['https://s1.com', 'https://s2.com'], '精品推荐')
      const parsedBody = JSON.parse(capturedBody)
      assert.strictEqual(parsedBody.action, 'set_group')
      assert.strictEqual(parsedBody.group, '精品推荐')
      assert.strictEqual(resp.ok, true)
      assert.strictEqual(resp.affected, 2)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  await t.test('api.healthCheckSources should send request and parse multi-state health items', async () => {
    const originalFetch = globalThis.fetch
    let capturedUrl = ''
    let capturedBody = ''

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = input.toString()
      capturedBody = init?.body as string

      const res: SourceHealthCheckResponse = {
        total: 3,
        successCount: 1,
        slowCount: 1,
        failedCount: 1,
        durationMs: 420,
        results: [
          {
            id: 'https://valid.com',
            name: '有效源',
            ok: true,
            latencyMs: 85,
            statusCode: 200,
            statusCategory: 'valid',
          },
          {
            id: 'https://slow.com',
            name: '迟缓源',
            ok: true,
            latencyMs: 2890,
            statusCode: 200,
            statusCategory: 'slow',
          },
          {
            id: 'https://dead.com',
            name: '失效源',
            ok: false,
            latencyMs: 5001,
            statusCode: 0,
            statusCategory: 'failed',
            error: 'Connect timed out (5000ms)',
          },
        ],
      }
      return new Response(JSON.stringify(res), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    try {
      const resp = await api.healthCheckSources(['https://valid.com', 'https://slow.com', 'https://dead.com'], 5000)
      assert.strictEqual(capturedUrl, '/api/sources/health-check')
      const parsedBody = JSON.parse(capturedBody)
      assert.deepStrictEqual(parsedBody.ids, ['https://valid.com', 'https://slow.com', 'https://dead.com'])
      assert.strictEqual(parsedBody.timeoutMs, 5000)
      assert.strictEqual(resp.total, 3)
      assert.strictEqual(resp.successCount, 1)
      assert.strictEqual(resp.slowCount, 1)
      assert.strictEqual(resp.failedCount, 1)
      assert.strictEqual(resp.results[0].statusCategory, 'valid')
      assert.strictEqual(resp.results[1].statusCategory, 'slow')
      assert.strictEqual(resp.results[2].statusCategory, 'failed')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  await t.test('health batches report partial progress and abort without publishing the unfinished batch', async () => {
    const controller = new AbortController()
    const ids = Array.from({ length: 17 }, (_, index) => `fixture-${index}`)
    const sent: string[][] = []
    const progress: number[] = []
    t.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
      const batch: string[] = JSON.parse(init.body as string).ids
      sent.push(batch)
      const requestSignal = init.signal!
      if (sent.length === 2) {
        assert.deepEqual(progress, [8])
        return new Promise<Response>((_resolve, reject) => {
          requestSignal.addEventListener('abort', () => reject(requestSignal.reason), { once: true })
          controller.abort()
        })
      }
      return Response.json({ results: [{ id: batch[0], statusCategory: 'unverified' }] })
    })
    try {
      await assert.rejects(checkSourceHealthBatches(ids, controller.signal, (batch, items, checked) => {
        assert.deepEqual(batch, ids.slice(0, 8))
        assert.equal(items[0].statusCategory, 'unverified')
        progress.push(checked)
      }), { name: 'AbortError' })
      assert.deepEqual(sent, [ids.slice(0, 8), ids.slice(8, 16)])
      assert.deepEqual(progress, [8])
    } finally {
      t.mock.restoreAll()
    }
  })

  await t.test('a gateway failure is retried, then skipped without discarding later results', async (sub) => {
    const ids = Array.from({ length: 17 }, (_, index) => `fixture-${index}`)
    const requestStarts: string[] = []
    const progress: number[] = []
    sub.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
      const batch: string[] = JSON.parse(init.body as string).ids
      requestStarts.push(batch[0])
      return batch[0] === ids[8]
        ? new Response('Gateway Timeout', { status: 504 })
        : Response.json({ results: batch.map(id => ({ id, statusCategory: 'valid' })) })
    })
    const result = await checkSourceHealthBatches(ids, new AbortController().signal, (_batch, _items, answered) => progress.push(answered))
    assert.deepEqual(requestStarts, [ids[0], ids[8], ids[8], ids[16]])
    assert.deepEqual(progress, [8, 9])
    assert.deepEqual(result.unanswered, ids.slice(8, 16))
    assert.deepEqual(result.results.map(item => item.id), [...ids.slice(0, 8), ids[16]])
  })

  await t.test('expired authentication does not retry or visit remaining batches', async (sub) => {
    const ids = Array.from({ length: 17 }, (_, index) => `fixture-${index}`)
    const fetchMock = sub.mock.method(globalThis, 'fetch', async () => new Response('Unauthorized', { status: 401 }))
    const result = await checkSourceHealthBatches(ids, new AbortController().signal, () => assert.fail('Must not publish synthetic results'))
    assert.equal(fetchMock.mock.callCount(), 1)
    assert.deepEqual(result.unanswered, ids)
    assert.deepEqual(result.results, [])
  })

  await t.test('api.exportSources should serialize ids properly', async () => {
    const originalFetch = globalThis.fetch
    let capturedUrl = ''

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      capturedUrl = input.toString()
      return new Response(JSON.stringify(['{"bookSourceUrl":"https://s1.com"}']), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    try {
      const resp = await api.exportSources(['https://s1.com', 'https://s2.com'])
      assert.strictEqual(capturedUrl, '/api/sources/export?id=https%3A%2F%2Fs1.com&id=https%3A%2F%2Fs2.com')
      assert.strictEqual(resp.length, 1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

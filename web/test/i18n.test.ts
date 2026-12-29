import test from 'node:test'
import assert from 'node:assert/strict'
import i18n, { changeAppLanguage, getCurrentLocale, getInitialLocale, resources } from '../src/i18n'
import {
  DEFAULT_LOCALE,
  normalizeLocale,
  STORAGE_LOCALE_KEY,
  SUPPORTED_LOCALES,
} from '../src/i18n/types'
import { api } from '../src/api'

test('i18n - supported locales metadata', () => {
  assert.equal(SUPPORTED_LOCALES.length, 2)
  const codes = SUPPORTED_LOCALES.map(l => l.code)
  assert.deepEqual(codes, ['zh-CN', 'en-US'])
  assert.equal(DEFAULT_LOCALE, 'zh-CN')
})

test('i18n - normalizeLocale matches standard and partial tags', () => {
  assert.equal(normalizeLocale(null), 'zh-CN')
  assert.equal(normalizeLocale(''), 'zh-CN')
  assert.equal(normalizeLocale('zh-CN'), 'zh-CN')
  assert.equal(normalizeLocale('zh'), 'zh-CN')
  assert.equal(normalizeLocale('zh-hans'), 'zh-CN')

  assert.equal(normalizeLocale('zh-TW'), 'zh-CN')
  assert.equal(normalizeLocale('zh-HK'), 'zh-CN')
  assert.equal(normalizeLocale('zh-hant'), 'zh-CN')
  assert.equal(normalizeLocale('zh-MO'), 'zh-CN')

  assert.equal(normalizeLocale('en-US'), 'en-US')
  assert.equal(normalizeLocale('en'), 'en-US')
  assert.equal(normalizeLocale('en-GB'), 'en-US')

  assert.equal(normalizeLocale('ja-JP'), 'zh-CN')
  assert.equal(normalizeLocale('ja'), 'zh-CN')

  assert.equal(normalizeLocale('fr-FR'), 'zh-CN')
})

test('i18n - getInitialLocale normalizes legacy ja-JP / zh-TW in localStorage and writes zh-CN back', () => {
  const store = new Map<string, string>()
  let writeCount = 0
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writeCount++
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
  }
  const hadWindow = 'window' in globalThis
  const hadStorage = 'localStorage' in globalThis
  const prevWindow = (globalThis as any).window
  const prevStorage = (globalThis as any).localStorage

  try {
    ;(globalThis as any).window = {}
    ;(globalThis as any).localStorage = mockStorage

    for (const legacy of ['ja-JP', 'zh-TW']) {
      store.set(STORAGE_LOCALE_KEY, legacy)
      writeCount = 0
      assert.equal(getInitialLocale(), 'zh-CN')
      assert.equal(store.get(STORAGE_LOCALE_KEY), 'zh-CN', `legacy ${legacy} should be rewritten to zh-CN`)
      assert.equal(writeCount, 1, `legacy ${legacy} should trigger exactly one cleanup write`)
    }

    // Valid canonical locale stays untouched without redundant writes
    store.set(STORAGE_LOCALE_KEY, 'en-US')
    writeCount = 0
    assert.equal(getInitialLocale(), 'en-US')
    assert.equal(store.get(STORAGE_LOCALE_KEY), 'en-US')
    assert.equal(writeCount, 0)

    // Unset storage does not write back
    store.clear()
    writeCount = 0
    assert.equal(getInitialLocale(), 'zh-CN')
    assert.equal(store.has(STORAGE_LOCALE_KEY), false)
    assert.equal(writeCount, 0)
  } finally {
    if (hadWindow) (globalThis as any).window = prevWindow
    else delete (globalThis as any).window
    if (hadStorage) (globalThis as any).localStorage = prevStorage
    else delete (globalThis as any).localStorage
  }
})

test('i18n - runtime translation and language switching', async () => {
  // 1. Initial should be zh-CN
  await changeAppLanguage('zh-CN')
  assert.equal(getCurrentLocale(), 'zh-CN')
  assert.equal(i18n.t('header.shelf'), '书架')
  assert.equal(i18n.t('header.library'), '书库')
  assert.equal(i18n.t('common.ok'), '确定')
  assert.equal(i18n.t('common.selected'), '已选')   // 纯标签：批量栏后面紧跟 <strong>{数量}</strong>，不接受 {{count}} 占位符

  // 2. Switch to English
  await changeAppLanguage('en-US')
  assert.equal(getCurrentLocale(), 'en-US')
  assert.equal(i18n.t('header.shelf'), 'Bookshelf')
  assert.equal(i18n.t('header.library'), 'Library')
  assert.equal(i18n.t('common.ok'), 'OK')
  assert.equal(i18n.t('common.selected'), 'Selected')

  // 3. Fallback back to zh-CN
  await changeAppLanguage('zh-CN')
  assert.equal(getCurrentLocale(), 'zh-CN')
  assert.equal(i18n.t('header.shelf'), '书架')
})

test('i18n - api client automatically sends Accept-Language header', async () => {
  await changeAppLanguage('en-US')
  let recordedHeaders: Headers | null = null

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    recordedHeaders = new Headers(init?.headers)
    return new Response(JSON.stringify({ locale: 'en-US' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  try {
    const res = await api.getLocale()
    assert.equal(res.locale, 'en-US')
    assert.ok(recordedHeaders)
    assert.equal((recordedHeaders as Headers).get('Accept-Language'), 'en-US')

    // Switch to zh-CN and test again
    await changeAppLanguage('zh-CN')
    await api.setLocale('zh-CN')
    assert.equal((recordedHeaders as Headers).get('Accept-Language'), 'zh-CN')
  } finally {
    globalThis.fetch = originalFetch
    await changeAppLanguage('zh-CN')
  }
})

test('i18n - all supported locales have 100% key parity and non-empty strings', async () => {
  const locales = ['zh-CN', 'en-US'] as const
  const data: Record<string, Record<string, unknown>> = {
    'zh-CN': resources['zh-CN'].translation as Record<string, unknown>,
    'en-US': resources['en-US'].translation as Record<string, unknown>,
  }

  function getLeafKeys(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
    const res: Record<string, string> = {}
    for (const [k, v] of Object.entries(obj)) {
      const full = prefix ? `${prefix}.${k}` : k
      if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
        Object.assign(res, getLeafKeys(v as Record<string, unknown>, full))
      } else if (typeof v === 'string') {
        res[full] = v
      }
    }
    return res
  }

  const baseKeys = getLeafKeys(data['zh-CN'])
  assert.ok(Object.keys(baseKeys).length > 800, 'zh-CN should have over 800 keys')

  for (const loc of locales) {
    const locKeys = getLeafKeys(data[loc])
    const missingKeys = Object.keys(baseKeys).filter(k => !(k in locKeys))
    assert.deepEqual(missingKeys, [], `${loc} must not have any missing keys from zh-CN`)

    // Verify all keys are non-empty
    for (const [k, val] of Object.entries(locKeys)) {
      assert.ok(val.trim().length > 0, `${loc} key "${k}" must not be empty`)
    }
  }
})

test('i18n - AppHeader and Login render dynamically across languages without Chinese in en-US', async () => {
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { AppHeader } = await import('../src/AppHeader')
  const { Login } = await import('../src/Login')
  const { defaultReaderSettings } = await import('../src/readerSettings')

  try {
    // 1. zh-CN default
    await changeAppLanguage('zh-CN')
    const zhHeader = renderToStaticMarkup(
      React.createElement(AppHeader, {
        page: 'shelf',
        settings: defaultReaderSettings,
        onSettingsChange: () => {},
        onNavigate: () => {},
        onLogout: () => {},
      })
    )
    assert.ok(zhHeader.includes('书架'), 'zh-CN header should contain 书架')
    assert.ok(zhHeader.includes('书库'), 'zh-CN header should contain 书库')
    assert.ok(zhHeader.includes('书源'), 'zh-CN header should contain 书源')

    // 2. Switch to en-US
    await changeAppLanguage('en-US')
    const enHeader = renderToStaticMarkup(
      React.createElement(AppHeader, {
        page: 'shelf',
        settings: defaultReaderSettings,
        onSettingsChange: () => {},
        onNavigate: () => {},
        onLogout: () => {},
      })
    )
    assert.ok(enHeader.includes('Bookshelf'), 'en-US header should contain Bookshelf')
    assert.ok(enHeader.includes('Library'), 'en-US header should contain Library')
    assert.ok(enHeader.includes('Sources'), 'en-US header should contain Sources')
    assert.ok(enHeader.includes('Subscriptions'), 'en-US header should contain Subscriptions')
    assert.ok(enHeader.includes('Rules'), 'en-US header should contain Rules')
    assert.ok(!enHeader.includes('书架'), 'en-US header should not contain Chinese 书架')
    assert.ok(!enHeader.includes('书库'), 'en-US header should not contain Chinese 书库')

    const enLogin = renderToStaticMarkup(
      React.createElement(Login, {
        onSuccess: () => {},
      })
    )
    assert.ok(enLogin.includes('Login'), 'en-US login should contain Login')
    assert.ok(enLogin.includes('Password'), 'en-US login should contain Password')
    assert.ok(!enLogin.includes('管理员密码'), 'en-US login should not contain Chinese 管理员密码')

  } finally {
    await changeAppLanguage('zh-CN')
  }
})

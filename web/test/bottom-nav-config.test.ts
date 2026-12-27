import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_NAV_PAGE_IDS,
  BOTTOM_NAV_STORAGE_KEY,
  DEFAULT_PINNED_TABS,
  MAX_BOTTOM_NAV_TABS,
  MIN_BOTTOM_NAV_TABS,
  getBottomNavItems,
  getOverflowNavPages,
  loadBottomNavConfig,
  normalizeBottomNavPinned,
  resetBottomNavConfig,
  saveBottomNavConfig,
  type NavPageId,
} from '../src/app/bottomNavConfig'

function withMockLocalStorage(fn: (store: Map<string, string>) => void): void {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const store = new Map<string, string>()
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  })
  try {
    fn(store)
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', prevDescriptor)
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  }
}

test('bottomNavConfig constants match 2-6 tab spec with 4-tab default', () => {
  assert.equal(ALL_NAV_PAGE_IDS.length, 8)
  assert.deepEqual(ALL_NAV_PAGE_IDS, [
    'shelf',
    'library',
    'explore',
    'bookmarks',
    'sources',
    'subscriptions',
    'rules',
    'webdav',
  ])
  assert.equal(MIN_BOTTOM_NAV_TABS, 2)
  assert.equal(MAX_BOTTOM_NAV_TABS, 6)
  assert.deepEqual(DEFAULT_PINNED_TABS, ['shelf', 'library', 'explore'])
  assert.deepEqual(getBottomNavItems(DEFAULT_PINNED_TABS), ['shelf', 'library', 'explore', 'more'])
  assert.equal(getBottomNavItems(DEFAULT_PINNED_TABS).length, 4)
})

test('normalizeBottomNavPinned deduplicates, rejects invalid IDs and "more", and clamps 1..5', () => {
  assert.deepEqual(normalizeBottomNavPinned(null), ['shelf', 'library', 'explore'])
  assert.deepEqual(normalizeBottomNavPinned('invalid'), ['shelf', 'library', 'explore'])
  assert.deepEqual(normalizeBottomNavPinned([]), ['shelf', 'library', 'explore'])
  assert.deepEqual(normalizeBottomNavPinned(['more', 'unknown', ''],), ['shelf', 'library', 'explore'])

  // Minimum: 1 pinned -> 2 total tabs with 'more'
  assert.deepEqual(normalizeBottomNavPinned(['bookmarks']), ['bookmarks'])
  assert.deepEqual(getBottomNavItems(['bookmarks']), ['bookmarks', 'more'])

  // Deduplication and invalid filtering while preserving order
  assert.deepEqual(
    normalizeBottomNavPinned(['explore', 'shelf', 'explore', 'more', 'bad', 'webdav']),
    ['explore', 'shelf', 'webdav'],
  )

  // Maximum: 5 pinned -> 6 total tabs with 'more'
  assert.deepEqual(
    normalizeBottomNavPinned(['shelf', 'library', 'explore', 'bookmarks', 'sources', 'subscriptions', 'rules']),
    ['shelf', 'library', 'explore', 'bookmarks', 'sources'],
  )
  assert.equal(
    getBottomNavItems(normalizeBottomNavPinned(ALL_NAV_PAGE_IDS)).length,
    MAX_BOTTOM_NAV_TABS,
  )

  // Supports wrapped { pinned: [...] } shape
  assert.deepEqual(normalizeBottomNavPinned({ pinned: ['sources', 'rules'] }), ['sources', 'rules'])
})

test('getOverflowNavPages returns every unpinned page so no page is ever unreachable', () => {
  const pinned: NavPageId[] = ['shelf', 'library', 'explore']
  const overflow = getOverflowNavPages(pinned)
  assert.deepEqual(overflow, ['bookmarks', 'sources', 'subscriptions', 'rules', 'webdav'])

  const union = new Set<string>([...pinned, ...overflow])
  assert.equal(union.size, ALL_NAV_PAGE_IDS.length)
  for (const id of ALL_NAV_PAGE_IDS) {
    assert.ok(union.has(id), `page "${id}" must be reachable in pinned or overflow`)
  }
})

test('load/save/reset bottomNavConfig handle SSR and localStorage cleanly', () => {
  // Without localStorage (Node SSR baseline)
  assert.deepEqual(loadBottomNavConfig(), ['shelf', 'library', 'explore'])

  withMockLocalStorage(store => {
    assert.deepEqual(loadBottomNavConfig(), ['shelf', 'library', 'explore'])

    const saved = saveBottomNavConfig(['shelf', 'bookmarks', 'sources', 'sources', 'more'])
    assert.deepEqual(saved, ['shelf', 'bookmarks', 'sources'])
    assert.equal(store.get(BOTTOM_NAV_STORAGE_KEY), JSON.stringify(['shelf', 'bookmarks', 'sources']))
    assert.deepEqual(loadBottomNavConfig(), ['shelf', 'bookmarks', 'sources'])

    // Corrupt JSON falls back gracefully
    store.set(BOTTOM_NAV_STORAGE_KEY, '{not-json')
    assert.deepEqual(loadBottomNavConfig(), ['shelf', 'library', 'explore'])

    // Reset clears key and returns defaults
    saveBottomNavConfig(['webdav'])
    assert.deepEqual(resetBottomNavConfig(), ['shelf', 'library', 'explore'])
    assert.equal(store.has(BOTTOM_NAV_STORAGE_KEY), false)
  })
})

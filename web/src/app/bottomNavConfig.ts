/**
 * Pure, SSR-safe configuration model for the configurable mobile bottom navigation bar.
 *
 * Rules (PROPOSAL-041 Decision #1):
 * - All 8 top-level pages can be pinned.
 * - Total bottom bar tabs allowed: 2 to 6 (1 to 5 pinned pages + always-present `'more'` slot).
 * - Default: 4 tabs (`['shelf', 'library', 'explore', 'more']`).
 * - Persisted in `localStorage` under `legado.mobileBottomNav.v1`.
 */

export const ALL_NAV_PAGE_IDS = [
  'shelf',
  'library',
  'explore',
  'bookmarks',
  'sources',
  'subscriptions',
  'rules',
  'webdav',
] as const

export type NavPageId = (typeof ALL_NAV_PAGE_IDS)[number]
export type BottomNavItemId = NavPageId | 'more'

export const BOTTOM_NAV_STORAGE_KEY = 'legado.mobileBottomNav.v1'
export const BOTTOM_NAV_CHANGED_EVENT = 'legado:bottom-nav-changed'

function emitBottomNavChanged(pinned: readonly NavPageId[]): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return
  try {
    window.dispatchEvent(new CustomEvent(BOTTOM_NAV_CHANGED_EVENT, { detail: [...pinned] }))
  } catch {
    // Ignore environments without CustomEvent dispatch support
  }
}

export const MIN_BOTTOM_NAV_TABS = 2
export const MAX_BOTTOM_NAV_TABS = 6
export const MIN_PINNED_TABS = MIN_BOTTOM_NAV_TABS - 1
export const MAX_PINNED_TABS = MAX_BOTTOM_NAV_TABS - 1

export const DEFAULT_PINNED_TABS: readonly NavPageId[] = [
  'shelf',
  'library',
  'explore',
]

const VALID_PAGE_ID_SET: ReadonlySet<string> = new Set(ALL_NAV_PAGE_IDS)

function isNavPageId(value: unknown): value is NavPageId {
  return typeof value === 'string' && VALID_PAGE_ID_SET.has(value)
}

/**
 * Deduplicates, removes invalid IDs (including `'more'`), and clamps pinned pages
 * to `[MIN_PINNED_TABS, MAX_PINNED_TABS]` (1..5), falling back to default if empty.
 */
export function normalizeBottomNavPinned(input: unknown): NavPageId[] {
  const raw = Array.isArray(input)
    ? input
    : (input && typeof input === 'object' && Array.isArray((input as { pinned?: unknown }).pinned))
      ? (input as { pinned: unknown[] }).pinned
      : null

  if (!raw) {
    return [...DEFAULT_PINNED_TABS]
  }

  const seen = new Set<NavPageId>()
  const result: NavPageId[] = []
  for (const entry of raw) {
    if (!isNavPageId(entry) || seen.has(entry)) continue
    seen.add(entry)
    result.push(entry)
    if (result.length >= MAX_PINNED_TABS) break
  }

  if (result.length < MIN_PINNED_TABS) {
    return [...DEFAULT_PINNED_TABS]
  }

  return result
}

/**
 * Loads and normalizes the saved pinned bottom-nav pages from `localStorage`.
 * Always returns default tabs when `localStorage` is unavailable or corrupted.
 */
export function loadBottomNavConfig(): NavPageId[] {
  if (typeof localStorage === 'undefined') {
    return [...DEFAULT_PINNED_TABS]
  }
  try {
    const raw = localStorage.getItem(BOTTOM_NAV_STORAGE_KEY)
    if (!raw) return [...DEFAULT_PINNED_TABS]
    return normalizeBottomNavPinned(JSON.parse(raw))
  } catch {
    return [...DEFAULT_PINNED_TABS]
  }
}

/**
 * Normalizes and persists pinned bottom-nav pages to `localStorage`.
 * Returns the normalized array that was stored.
 */
export function saveBottomNavConfig(pinned: readonly string[]): NavPageId[] {
  const normalized = normalizeBottomNavPinned(pinned)
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(BOTTOM_NAV_STORAGE_KEY, JSON.stringify(normalized))
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  emitBottomNavChanged(normalized)
  return normalized
}

/**
 * Clears saved bottom-nav configuration and returns the default pinned pages.
 */
export function resetBottomNavConfig(): NavPageId[] {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(BOTTOM_NAV_STORAGE_KEY)
    } catch {
      // Ignore storage errors
    }
  }
  const defaults = [...DEFAULT_PINNED_TABS]
  emitBottomNavChanged(defaults)
  return defaults
}

/**
 * Returns the pages not pinned to the bottom bar (shown inside the `'more'` sheet).
 */
export function getOverflowNavPages(pinned: readonly NavPageId[]): NavPageId[] {
  const normalized = normalizeBottomNavPinned(pinned)
  const pinnedSet = new Set(normalized)
  return ALL_NAV_PAGE_IDS.filter(id => !pinnedSet.has(id))
}

/**
 * Returns the rendered bottom-bar items: normalized pinned pages + trailing `'more'`.
 */
export function getBottomNavItems(pinned: readonly NavPageId[]): BottomNavItemId[] {
  return [...normalizeBottomNavPinned(pinned), 'more']
}

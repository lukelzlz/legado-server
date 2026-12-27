/**
 * Pure, SSR-safe Hash router covering all 10 top-level routes plus legacy aliases.
 */

export const ALL_APP_ROUTES = [
  'library',
  'explore',
  'shelf',
  'detail',
  'bookmarks',
  'sources',
  'subscriptions',
  'rules',
  'webdav',
  'reader',
] as const

export type AppRoute = (typeof ALL_APP_ROUTES)[number]

/** SessionStorage key holding the active book target for `#detail` recovery on reload. */
export const DETAIL_TARGET_KEY = 'legado-shelf-detail-target-v1'

export interface DetailTarget {
  sourceId: string
  bookUrl: string
}

/**
 * Parses a URL hash string into a normalized `AppRoute`.
 * Supports `#replace-rules` compatibility alias -> `'rules'` and `#detail?...` query recovery.
 */
export function parseHashRoute(hash?: string): AppRoute {
  const raw = (hash ?? (typeof location !== 'undefined' ? location.hash : '')).trim()
  const normalized = raw.startsWith('#') ? raw : raw ? `#${raw}` : ''
  const pathPart = normalized.split('?')[0]

  switch (pathPart) {
    case '#sources':
      return 'sources'
    case '#subscriptions':
      return 'subscriptions'
    case '#rules':
    case '#replace-rules':
      return 'rules'
    case '#webdav':
      return 'webdav'
    case '#shelf':
      return 'shelf'
    case '#reader':
      return 'reader'
    case '#explore':
      return 'explore'
    case '#bookmarks':
      return 'bookmarks'
    case '#library':
      return 'library'
    default:
      if (pathPart === '#detail' || pathPart.startsWith('#detail/')) {
        return 'detail'
      }
      return 'library'
  }
}

export function pageFromHash(): AppRoute {
  return parseHashRoute()
}

/**
 * Extracts a `#detail` book target from the hash query string when present.
 */
export function parseDetailTargetFromHash(hash?: string): DetailTarget | null {
  const raw = (hash ?? (typeof location !== 'undefined' ? location.hash : '')).trim()
  const qIndex = raw.indexOf('?')
  if (qIndex === -1) return null
  const pathPart = raw.slice(0, qIndex)
  if (pathPart !== '#detail' && pathPart !== 'detail') return null
  try {
    const params = new URLSearchParams(raw.slice(qIndex + 1))
    const sourceId = params.get('sourceId')?.trim()
    const bookUrl = params.get('bookUrl')?.trim()
    if (sourceId && bookUrl) {
      return { sourceId, bookUrl }
    }
  } catch {
    return null
  }
  return null
}

/**
 * Reads the active `#detail` book target from hash query params first,
 * falling back to `sessionStorage[DETAIL_TARGET_KEY]`.
 */
export function readDetailTarget(hash?: string): DetailTarget | null {
  const fromHash = parseDetailTargetFromHash(hash)
  if (fromHash) return fromHash
  if (typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(DETAIL_TARGET_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<DetailTarget> | null
    if (parsed && typeof parsed.sourceId === 'string' && typeof parsed.bookUrl === 'string' && parsed.sourceId && parsed.bookUrl) {
      return { sourceId: parsed.sourceId, bookUrl: parsed.bookUrl }
    }
  } catch {
    return null
  }
  return null
}

export function writeDetailTarget(target: DetailTarget): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(DETAIL_TARGET_KEY, JSON.stringify(target))
  } catch {
    // Ignore storage quota errors
  }
}

export function clearDetailTarget(): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.removeItem(DETAIL_TARGET_KEY)
  } catch {
    // Ignore storage errors
  }
}

export function formatRouteHash(page: AppRoute, detailTarget?: DetailTarget | null): string {
  if (page === 'detail' && detailTarget?.sourceId && detailTarget?.bookUrl) {
    const params = new URLSearchParams({
      sourceId: detailTarget.sourceId,
      bookUrl: detailTarget.bookUrl,
    })
    return `#detail?${params.toString()}`
  }
  return `#${page}`
}

export function navigateToRoute(
  page: AppRoute,
  options?: { replace?: boolean; detailTarget?: DetailTarget | null },
): void {
  const nextHash = formatRouteHash(page, options?.detailTarget)
  if (options?.detailTarget) {
    writeDetailTarget(options.detailTarget)
  }
  if (options?.replace && typeof history !== 'undefined' && typeof history.replaceState === 'function') {
    history.replaceState(null, '', nextHash)
    return
  }
  if (typeof location !== 'undefined') {
    location.hash = nextHash
  }
}

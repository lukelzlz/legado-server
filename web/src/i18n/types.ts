export type SupportedLocale = 'zh-CN' | 'en-US'

export interface LocaleInfo {
  code: SupportedLocale
  name: string
  nativeName: string
}

export const SUPPORTED_LOCALES: ReadonlyArray<LocaleInfo> = [
  { code: 'zh-CN', name: '简体中文', nativeName: '简体中文' },
  { code: 'en-US', name: 'English', nativeName: 'English' },
]

export const DEFAULT_LOCALE: SupportedLocale = 'zh-CN'
export const STORAGE_LOCALE_KEY = 'legado-locale-v1'

export function normalizeLocale(raw?: string | null): SupportedLocale {
  if (!raw) return DEFAULT_LOCALE
  const lower = raw.trim().toLowerCase()
  if (lower.startsWith('zh')) {
    return 'zh-CN'
  }
  if (lower.startsWith('en')) {
    return 'en-US'
  }
  return DEFAULT_LOCALE
}

export function detectBrowserLocale(): SupportedLocale {
  if (typeof navigator === 'undefined' || !navigator.language) {
    return DEFAULT_LOCALE
  }
  return normalizeLocale(navigator.language)
}

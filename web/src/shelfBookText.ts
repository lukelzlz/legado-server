/**
 * 书架分组的纯函数与书籍简介文本清洗/缓存工具。
 *
 * 放在独立模块里（main.tsx 不可 import，无法写单测）——
 * 这些函数只依赖入参与浏览器缓存 API，便于在 Node 侧直接断言。
 */

/**
 * 书籍分组支持**多选**：`book_shelf.group_name` 用英文逗号分隔多个分组名。
 * 历史单值数据天然兼容（split 后只有一个元素）；显示与筛选都必须走这两个函数，
 * 否则「A,B」会被当成一个叫「A,B」的分组。
 *
 * 注意：分组名自身不允许含英文逗号（服务端创建/重命名分组时校验拒绝），
 * 以保证「逗号 = 成员分隔符」的编码不会产生歧义。
 */
export function splitBookGroups(name?: string | null): string[] {
  const values = (name || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
  return Array.from(new Set(values))
}

export function bookInGroup(item: { groupName?: string | null }, group: string): boolean {
  return splitBookGroups(item.groupName).includes(group)
}

/**
 * 简介文本清洗：书源详情常把 `&lrm;` / `&nbsp;` 这类 HTML 实体与零宽方向符直接塞进正文，
 * 原样显示会变成一节一行 `&lrm;` 的噪声（实测截图可见），所以展示前统一解码/剔除。
 */
export function cleanIntroText(text: string): string {
  return text
    .replace(/&(?:lrm|rlm);/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|039);/g, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 书籍简介本地缓存（`sourceId|bookUrl` → intro），避免每次打开详情弹窗都请求书源。 */
export const INTRO_CACHE_KEY = 'legado-book-intro-cache-v1'
const INTRO_CACHE_TTL = 7 * 24 * 60 * 60 * 1000
const INTRO_CACHE_MAX_ENTRIES = 300
type IntroCacheEntry = { intro: string; at: number }

function introCacheKey(sourceId: string, bookUrl: string): string {
  return `${sourceId}|${bookUrl}`
}

function readIntroCache(): Record<string, IntroCacheEntry> {
  try {
    const raw = localStorage.getItem(INTRO_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, IntroCacheEntry> : {}
  } catch {
    return {}
  }
}

function writeIntroCache(cache: Record<string, IntroCacheEntry>): void {
  try {
    localStorage.setItem(INTRO_CACHE_KEY, JSON.stringify(cache))
  } catch {
    // 隐私模式下 localStorage 可能不可写：缓存失败不影响功能
  }
}

export function readCachedIntro(sourceId: string, bookUrl: string): string | null {
  const entry = readIntroCache()[introCacheKey(sourceId, bookUrl)]
  if (!entry || !entry.intro) return null
  if (Date.now() - entry.at > INTRO_CACHE_TTL) return null
  return entry.intro
}

export function writeCachedIntro(sourceId: string, bookUrl: string, intro: string): void {
  const cache = readIntroCache()
  cache[introCacheKey(sourceId, bookUrl)] = { intro, at: Date.now() }
  const keys = Object.keys(cache)
  if (keys.length > INTRO_CACHE_MAX_ENTRIES) {
    keys.sort((a, b) => cache[a].at - cache[b].at)
      .slice(0, keys.length - INTRO_CACHE_MAX_ENTRIES / 2)
      .forEach(key => delete cache[key])
  }
  writeIntroCache(cache)
}

/** 清掉某本书的本地简介缓存（刷新拿到空结果时用，避免旧简介卡在缓存里）。 */
export function clearCachedIntro(sourceId: string, bookUrl: string): void {
  const cache = readIntroCache()
  const key = introCacheKey(sourceId, bookUrl)
  if (!(key in cache)) return
  delete cache[key]
  writeIntroCache(cache)
}

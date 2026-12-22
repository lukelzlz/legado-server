/**
 * 外链图片的统一入口。
 *
 * 来源数据（Legado 备份/书源/订阅）里的图片地址不可信：可能是 `http://`（HTTPS 页面里会被
 * 浏览器当作混合内容拦截）、可能带防盗链、也可能把多个 URL 用换行拼在一起。这里把它们
 * 归一化后交给服务端同源代理 `/api/image-proxy`，失败时才回退到原始外链。
 */

const RASTER_DATA_ICON = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i

function parseOne(raw: string): string | null {
  if (!raw) return null
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) {
    try { return encodeURI(raw) } catch { return null }
  }
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href
  } catch {
    return null
  }
  return null
}

/**
 * 归一化图片地址：取第一行合法的 HTTP(S) 或站内相对地址。
 *
 * 书源规则偶尔会把两张封面拼成 `https://a.jpg\nhttps://a.jpg`；以前整段交给 `new URL()`
 * 会变成 `https://a.jpghttps://a.jpg`，封面必然失败。这里按行取第一个有效地址即可。
 * 不含换行、直接拼在一起的畸形地址无法可靠修复，会由前端占位兜底。
 */
export function sanitizeImageUrl(url: string | null | undefined): string | null {
  if (!url) return null
  for (const line of String(url).split(/\r?\n/)) {
    const parsed = parseOne(line.trim())
    if (parsed) return parsed
  }
  return null
}

/** 把外链转成同源代理；站内地址（如 `/api/covers/<key>`）原样返回。 */
export function imageProxyUrl(url: string): string {
  if (url.startsWith('/') && !url.startsWith('//')) return url
  return `/api/image-proxy?url=${encodeURIComponent(url)}`
}

/**
 * 图片候选链：代理优先，其次原始 HTTPS 外链。
 *
 * - HTTP 外链在 HTTPS 页面里一定会被浏览器拦截，无需再尝试直连；
 * - HTTPS 外链保留为第二候选：如果服务端正好访问不到该图床、而用户浏览器可以，
 *   代理失败后仍能显示。
 */
export function imageCandidates(raw: string | null | undefined): string[] {
  const url = sanitizeImageUrl(raw)
  if (!url) return []
  if (url.startsWith('/')) return [url]
  const candidates = [imageProxyUrl(url)]
  if (url.startsWith('https://')) candidates.push(url)
  return candidates
}

/** 封面候选链：本地封面缓存 → 服务端图片代理 → 原始 HTTPS 外链。 */
export function coverCandidates(item: { coverKey?: string | null; coverUrl?: string | null }): string[] {
  const candidates: string[] = []
  if (item.coverKey) candidates.push(`/api/covers/${encodeURIComponent(item.coverKey)}`)
  for (const candidate of imageCandidates(item.coverUrl)) {
    if (!candidates.includes(candidate)) candidates.push(candidate)
  }
  return candidates
}

/**
 * RSS 订阅源图标候选链。
 *
 * 位图 data URI 继续直接使用；外部 URL 走代理 + 直连兜底。`data:image/svg+xml` 仍然拒绝
 * （第三方订阅源文件可携带 SVG，前端不从 data URI 放行它）。
 */
export function rssIconCandidates(icon: string | null | undefined): string[] {
  const value = (icon ?? '').trim()
  if (!value) return []
  if (RASTER_DATA_ICON.test(value)) return [value]
  if (!/^https?:\/\//i.test(value)) return []
  return imageCandidates(value)
}

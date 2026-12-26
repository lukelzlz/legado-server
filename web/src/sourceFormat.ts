/**
 * 打开书源编辑器时把服务端压缩成单行的 JSON 排版成可读结构：
 * 按「基础信息 → 搜索 → 详情 → 目录 → 正文」分区、2 空格缩进、大块之间空行。
 * 仅用于界面显示，不修改书源数据；解析失败时原样返回。
 */
export function formatSourceJson(raw: string): string {
  try {
    const data: unknown = JSON.parse(raw)
    const formatOne = (o: unknown): string => {
      if (!o || typeof o !== 'object' || Array.isArray(o)) return JSON.stringify(o, null, 2)
      const obj = o as Record<string, unknown>
      const order = [
        'bookSourceName', 'bookSourceType', 'bookSourceUrl', 'searchUrl',
        'bookSourceComment', 'ruleSearch', 'ruleBookInfo', 'ruleToc',
        'ruleContent', 'lastUpdateTime',
      ]
      const out: Record<string, unknown> = {}
      order.forEach(k => { if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k] })
      Object.keys(obj).forEach(k => { if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = obj[k] })
      let s = JSON.stringify(out, null, 2)
      ;['ruleBookInfo', 'ruleToc', 'ruleContent'].forEach(k => {
        s = s.replace(new RegExp('\\n(\\s+)\\},\\n\\1"' + k + '"'), '\n$1},\n\n$1"' + k + '"')
      })
      return s
    }
    if (Array.isArray(data)) {
      if (data.length === 0) return '[]'
      // 保留数组结构（避免 [obj] → obj 的结构改变），且与多元素缩进一致
      const arr = data.map(o => formatOne(o).split('\n').map(l => '  ' + l).join('\n'))
      return '[\n' + arr.join(',\n') + '\n]'
    }
    return formatOne(data)
  } catch {
    return raw
  }
}

/**
 * 服务端对目录接口有 book_toc_cache，调试时为普通 HTTP(S) URL 附加时间戳参数以跳过旧缓存；
 * 对携带 Legado 扩展选项（如 `,{"method":"POST"}`）或非 HTTP URL 原样返回，避免破坏请求语法；
 * 对带 `#fragment` 的 URL 在 `#` 之前插入参数。
 */
export function bustTocCacheUrl(url: string, now: number = Date.now()): string {
  if (!/^https?:\/\//i.test(url)) return url
  if (url.includes(',') || url.includes('{')) return url
  const hashIdx = url.indexOf('#')
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  return `${base}${base.includes('?') ? '&' : '?'}_ac=${now}${hash}`
}

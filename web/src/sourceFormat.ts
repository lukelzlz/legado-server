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
      // section 空行规范化：把 {}, 块之间的多个换行折叠为单个空行
      s = s.replace(/\n{2,}/g, '\n\n')
      ;['ruleBookInfo', 'ruleToc', 'ruleContent'].forEach(k => {
        s = s.replace(new RegExp('\\n(\\s+)\\},\\n\\1"' + k + '"'), '\n$1},\n\n$1"' + k + '"')
      })
      return s
    }
    if (Array.isArray(data)) {
      // 单元素数组结构，保存为数组格式（避免 [obj] → obj 的结构改变）
      const arr = data.map(o => formatOne(o).split('\n').map(l => '  ' + l).join('\n'))
      return '[\n' + arr.join(',\n') + '\n]'
    }
    return formatOne(data)
  } catch {
    return raw
  }
}

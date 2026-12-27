import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 2026-12-08「目录为空整屏崩溃」事故的**行为**回归（审查 round 2 的 P2-A / P2-B）。
//
// `reader-snapshot.test.ts` 只覆盖纯函数判定；这几条逻辑埋在 App 组件闭包里，
// 没有可注入的边界，所以按仓库惯例用源码断言锁住「谁先谁后」：
//
//   P2-A：0 章守卫只该挡崩溃，不该挡自愈。书架行的旧 `tocUrl` 返回 0 章时，
//         必须先拿真 `bookUrl` 补拉一次目录（服务端 resolveBookChapters 会
//         details(bookUrl) → tocUrl 回退），仍为空才让 openReader 提示。
//         守卫挂在阅读器挂载之前，ReaderScreen 的 `chapters.length <= 1`
//         自愈永远轮不到执行 —— 顺序错了这本书就变成死胡同。
//
//   P2-B：快照判定必须校验 `book.details` 是对象。缺 details 的快照恢复后
//         ReaderScreen 首行解引用 `details.name` 直接 TypeError，而 `reader`
//         非空又让「坏快照清理」的 effect 跳过 ⇒ 永久锁死。

const mainSource = readFileSync(new URL('../src/app/App.tsx', import.meta.url), 'utf8')
const readerSource = [
  readFileSync(new URL('../src/ReaderScreen.tsx', import.meta.url), 'utf8'),
  readFileSync(new URL('../src/features/reader/novel/hooks/useChapterContent.ts', import.meta.url), 'utf8'),
].join('\n')

/** 截取一个具名箭头函数/方法体（按花括号配平），避免拿整份文件做包含式断言。 */
function extractFunctionBody(text: string, signature: string): string | null {
  const start = text.indexOf(signature)
  if (start < 0) return null
  const open = text.indexOf('{', start)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(open, i + 1)
    }
  }
  return null
}

describe('阅读器空目录 - P2-A 守卫不得挡死 bookUrl 自愈', () => {
  const body = extractFunctionBody(mainSource, 'const openShelfItem = async (')

  it('openShelfItem 能取到函数体', () => {
    assert.ok(body, '找不到 openShelfItem 函数体')
  })

  it('tocUrl 返回 0 章时用真 bookUrl 补拉一次目录', () => {
    assert.ok(body, '找不到 openShelfItem 函数体')
    assert.match(body, /chapters\.length === 0/, '必须先判 0 章')
    assert.ok(
      body.includes('api.chapters(safeDetails.sourceId, item.bookUrl)'),
      '0 章时必须用真 bookUrl 再请求一次（服务端会 details → tocUrl 回退）',
    )
    assert.match(body, /item\.bookUrl !== safeDetails\.tocUrl/, 'tocUrl 与 bookUrl 相同时不该重复请求')
  })

  it('补拉发生在 openReader 之前（否则守卫先 return，自愈永远轮不到）', () => {
    assert.ok(body, '找不到 openShelfItem 函数体')
    const retry = body.indexOf('api.chapters(safeDetails.sourceId, item.bookUrl)')
    const open = body.indexOf('openReader({')
    assert.ok(retry >= 0 && open > retry, `补拉(${retry}) 必须早于 openReader(${open})`)
  })

  it('ReaderScreen 原有 chapters<=1 自愈重拉路径还在', () => {
    assert.match(readerSource, /currentBook\.chapters\.length <= 1/, 'ReaderScreen 的 <=1 自愈不能被删')
    assert.ok(
      readerSource.includes('api.chapters(currentBook.details.sourceId, currentBook.bookUrl)'),
      '自愈必须用真 bookUrl 重拉',
    )
  })
})

describe('阅读器空目录 - openReader 守卫位置', () => {
  const body = extractFunctionBody(mainSource, 'const openReader = (')

  it('0 章守卫先于 setReader / 写快照', () => {
    assert.ok(body, '找不到 openReader 函数体')
    const guard = body.indexOf('book.chapters.length === 0')
    const setReader = body.indexOf('setReader(')
    const persist = body.indexOf('sessionStorage.setItem(READER_STORAGE_KEY')
    assert.ok(guard >= 0, 'openReader 必须有 0 章守卫')
    assert.ok(setReader > guard, `守卫(${guard}) 必须早于 setReader(${setReader})`)
    assert.ok(persist > guard, `守卫(${guard}) 必须早于写快照(${persist})`)
  })
})

describe('阅读器空目录 - 快照被拒后的收尾', () => {
  it('清掉坏快照并把 #reader 归一到 #shelf', () => {
    assert.ok(
      mainSource.includes('sessionStorage.removeItem(READER_STORAGE_KEY)'),
      '被拒的快照必须删除，否则每次刷新都重试',
    )
    assert.ok(
      mainSource.includes("navigateToRoute('shelf', { replace: true })"),
      '#reader 无内容时必须归一地址，不能静默掉进书库',
    )
  })
})

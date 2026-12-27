import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ENTRY = path.resolve(here, '../src/styles.css')

/**
 * Recursively read `web/src/styles.css` and all `@import`ed stylesheets in order.
 * Keeps static CSS audit tests working with the modular `@layer` + `@import` tree
 * without weakening any selector/color/invariant assertion.
 */
export function readAllStyles(entryPath: string = DEFAULT_ENTRY): string {
  const visited = new Set<string>()

  const load = (filePath: string): string => {
    const resolved = path.resolve(filePath)
    if (visited.has(resolved)) return ''
    visited.add(resolved)

    const raw = fs.readFileSync(resolved, 'utf8').replace(/\r\n/g, '\n')
    const dir = path.dirname(resolved)
    const parts: string[] = []
    const importRe = /^\s*@import\s+(['"])([^'"]+)\1(?:\s+[^;]*)?;\s*$/gm

    let lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = importRe.exec(raw)) !== null) {
      parts.push(raw.slice(lastIndex, match.index))
      const target = path.resolve(dir, match[2])
      parts.push(`\n/* --- @import ${match[2]} --- */\n`)
      parts.push(load(target))
      parts.push('\n')
      lastIndex = importRe.lastIndex
    }
    parts.push(raw.slice(lastIndex))
    return parts.join('')
  }

  return load(entryPath)
}

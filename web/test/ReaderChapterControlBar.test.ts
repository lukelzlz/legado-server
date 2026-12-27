import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
import { readAllStyles } from './readAllStyles'
const stylesCss = readAllStyles()
const readerScreenTsx = fs.readFileSync(path.resolve(__dirname, '../src/features/reader/novel/components/ReaderFooterBar.tsx'), 'utf-8')

test('ReaderChapterControlBar - CSS styles and animation contracts', () => {
  // 1. Text reader bars occupy their own grid rows around the scrolling body.
  assert.match(stylesCss, /\.reader-workspace-docked\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\) auto;/)
  assert.match(stylesCss, /\.reader-workspace-docked > :is\(\.reader-header, \.reader-floating-footer\)\s*\{[^}]*position:\s*relative;/)
  assert.match(stylesCss, /\.reader-workspace-docked \.reading-scroll-window\s*\{[^}]*overflow:\s*auto;/)

  // 2. Sidebar pinned adaptation
  assert.match(stylesCss, /\.reader-workspace-docked\.sidebar-pinned > :is\(\.reader-header, \.reader-floating-footer\)\s*\{[^}]*margin-left:\s*300px;/)

  // 3. Chapter control bar layout and buttons
  assert.match(stylesCss, /\.reader-chapter-control-bar\s*\{[^}]*display:\s*grid;/)
  assert.match(stylesCss, /\.reader-chapter-btn\s*\{[^}]*display:\s*inline-flex;/)
  assert.match(stylesCss, /\.reader-chapter-slider\s*\{[^}]*-webkit-appearance:\s*none;/)
  assert.match(stylesCss, /\.reader-chapter-info\s*\{[^}]*display:\s*flex;/)
})

test('ReaderChapterControlBar - ReaderScreen markup and event handler wiring', () => {
  // 1. Floating footer present in ReaderScreen JSX
  assert.match(readerScreenTsx, /className="reader-floating-footer"/)
  assert.match(readerScreenTsx, /className="reader-chapter-control-bar"/)
  assert.match(readerScreenTsx, /className="reader-chapter-btn prev"/)
  assert.match(readerScreenTsx, /className="reader-chapter-btn next"/)
  assert.match(readerScreenTsx, /className="reader-chapter-slider"/)

  // 2. Click propagation stop guards on floating footer
  assert.match(readerScreenTsx, /<footer[\s\S]*?className="reader-floating-footer"[\s\S]*?inert=\{inert\}[\s\S]*?onClick=\{e => e\.stopPropagation\(\)\}[\s\S]*?onPointerDown=\{e => e\.stopPropagation\(\)\}/)

  // 3. State management for slider dragging and committing
  assert.match(readerScreenTsx, /const \[sliderChapterIndex, setSliderChapterIndex\] = useState\(chapterIndex\)/)
  assert.match(readerScreenTsx, /const \[isDraggingSlider, setIsDraggingSlider\] = useState\(false\)/)
  assert.match(readerScreenTsx, /handleSliderChange/)
  assert.match(readerScreenTsx, /handleSliderCommit/)
})

test('ReaderChapterControlBar - chapter slider math and clamping logic', () => {
  const calcSliderPercent = (index: number, total: number) => {
    return total > 1 ? (index / (total - 1)) * 100 : 100
  }

  assert.equal(calcSliderPercent(0, 100), 0)
  assert.equal(calcSliderPercent(99, 100), 100)
  assert.equal(calcSliderPercent(49, 99), 50)
  assert.equal(calcSliderPercent(0, 1), 100)
  assert.equal(calcSliderPercent(0, 0), 100)
})

test('ReaderChapterControlBar - all locales support chapter navigation keys', () => {
  const locales = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP']
  for (const locale of locales) {
    const filePath = path.resolve(__dirname, `../src/i18n/locales/${locale}.json`)
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    assert.ok(data.reader.prevChapter, `Missing prevChapter in ${locale}`)
    assert.ok(data.reader.nextChapter, `Missing nextChapter in ${locale}`)
    assert.ok(data.reader.chapterProgress, `Missing chapterProgress in ${locale}`)
  }
})

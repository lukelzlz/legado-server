import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Chapter } from '../../../../api'
import { Icon } from '../../../../icons'

export interface ReaderFooterBarProps {
  chapters: Chapter[]
  chapterIndex: number
  loading: boolean
  isDarkTheme: boolean
  inert?: boolean
  onChangeChapter: (index: number, targetPage?: 'first' | 'last' | 'auto') => void
  onOpenToc: () => void
  onOpenSettings: () => void
  onToggleNightMode: () => void
  onOpenMore: () => void
}

export function ReaderFooterBar({
  chapters,
  chapterIndex,
  loading,
  isDarkTheme,
  inert = false,
  onChangeChapter,
  onOpenToc,
  onOpenSettings,
  onToggleNightMode,
  onOpenMore,
}: ReaderFooterBarProps) {
  const { t } = useTranslation()
  const [sliderChapterIndex, setSliderChapterIndex] = useState(chapterIndex)
  const [isDraggingSlider, setIsDraggingSlider] = useState(false)

  useEffect(() => {
    if (!isDraggingSlider) {
      setSliderChapterIndex(chapterIndex)
    }
  }, [chapterIndex, isDraggingSlider])

  const totalChapters = chapters.length
  const displayChapterIndex = isDraggingSlider ? sliderChapterIndex : chapterIndex
  const displayChapterTitle = chapters[displayChapterIndex]?.title || ''

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value, 10)
    if (!Number.isNaN(val)) {
      setSliderChapterIndex(val)
    }
  }

  const handleSliderCommit = () => {
    setIsDraggingSlider(false)
    if (sliderChapterIndex !== chapterIndex && sliderChapterIndex >= 0 && sliderChapterIndex < totalChapters) {
      onChangeChapter(sliderChapterIndex, 'first')
    }
  }

  return (
    <footer
      className="reader-floating-footer"
      inert={inert}
      onClick={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}
    >
      <div className="reader-chapter-control-bar">
        <button
          type="button"
          className="reader-chapter-btn prev"
          disabled={chapterIndex === 0 || loading}
          onClick={() => onChangeChapter(chapterIndex - 1, 'first')}
          title={t('reader.prevChapter', '上一章')}
        >
          <Icon name="arrowLeft" />
          <span>{t('reader.prevChapter', '上一章')}</span>
        </button>

        <div className="reader-chapter-slider-wrap">
          <div className="reader-chapter-info">
            <span className="chapter-num">{displayChapterIndex + 1} / {Math.max(1, totalChapters)}</span>
            {displayChapterTitle && <span className="chapter-name" title={displayChapterTitle}>{displayChapterTitle}</span>}
          </div>
          <input
            type="range"
            className="reader-chapter-slider"
            min={0}
            max={Math.max(0, totalChapters - 1)}
            value={displayChapterIndex}
            disabled={totalChapters <= 1 || loading}
            onPointerDown={() => setIsDraggingSlider(true)}
            onChange={handleSliderChange}
            onPointerUp={handleSliderCommit}
            onTouchEnd={handleSliderCommit}
            onKeyUp={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                handleSliderCommit()
              }
            }}
            aria-label={t('reader.chapterProgress', '章节进度')}
            style={{
              '--slider-percent': `${totalChapters > 1 ? (displayChapterIndex / (totalChapters - 1)) * 100 : 100}%`,
            } as React.CSSProperties}
          />
        </div>

        <button
          type="button"
          className="reader-chapter-btn next"
          disabled={chapterIndex >= totalChapters - 1 || loading}
          onClick={() => onChangeChapter(chapterIndex + 1, 'first')}
          title={t('reader.nextChapter', '下一章')}
        >
          <span>{t('reader.nextChapter', '下一章')}</span>
          <Icon name="arrowRight" />
        </button>
      </div>

      <nav className="mobile-reader-nav" aria-label={t('reader.readingTools', '阅读工具')}>
        <button type="button" className="subtle-button mobile-nav-btn" onClick={onOpenToc}>
          <Icon name="list" /><span>{t('reader.catalog', '目录')}</span>
        </button>
        <button type="button" className="subtle-button mobile-nav-btn" onClick={onOpenSettings}>
          <span className="aa" aria-hidden="true">Aa</span><span>{t('reader.typography', '排版')}</span>
        </button>
        <button type="button" className="subtle-button mobile-nav-btn" aria-pressed={isDarkTheme} onClick={onToggleNightMode}>
          <Icon name="moon" /><span>{t('reader.themeDark', '夜读')}</span>
        </button>
        <button type="button" className="subtle-button mobile-nav-btn" aria-haspopup="dialog" onClick={onOpenMore}>
          <Icon name="more" /><span>{t('common.more', '更多')}</span>
        </button>
      </nav>
    </footer>
  )
}

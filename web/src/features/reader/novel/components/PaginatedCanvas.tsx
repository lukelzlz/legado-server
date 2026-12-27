import React, {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { Chapter } from '../../../../api'
import {
  chapterTurnClassName,
  type ChapterTurnDirection,
  type ChapterTurnPhase,
} from '../../../../readerInteractions'
import type { ReaderFont } from '../../../../readerSettings'
import { ReaderContentSkeleton } from './ReaderContentSkeleton'
import { renderParagraphLine } from './ReaderParagraphLine'

export interface PaginatedCanvasProps {
  viewportRef: RefObject<HTMLDivElement | null>
  bodyRef: RefObject<HTMLDivElement | null>
  sourceId: string
  bookUrl: string
  chapter: Chapter
  chapterIndex: number
  font: ReaderFont
  loading: boolean
  message: string
  paragraphs: string[]
  pageIndex: number
  pageCount: number
  columnWidth: number
  columnGap: number
  stride: number
  isDoubleColumn: boolean
  chapterTurn: ChapterTurnPhase | null
  chapterTurnDirection: ChapterTurnDirection
  ttsActive: boolean
  activeParagraphIndex: number
  activeSentenceText: string
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onWheel: (event: ReactWheelEvent) => void
  onChapterTurnAnimationEnd: () => void
  onParagraphClick: (index: number) => void
  onOpenIllustration: (src: string, alt: string) => void
  onIllustrationSettled: () => void
}

export function PaginatedCanvas({
  viewportRef,
  bodyRef,
  sourceId,
  bookUrl,
  chapter,
  chapterIndex,
  font,
  loading,
  message,
  paragraphs,
  pageIndex,
  pageCount,
  columnWidth,
  columnGap,
  stride,
  isDoubleColumn,
  chapterTurn,
  chapterTurnDirection,
  ttsActive,
  activeParagraphIndex,
  activeSentenceText,
  onPointerDown,
  onPointerUp,
  onWheel,
  onChapterTurnAnimationEnd,
  onParagraphClick,
  onOpenIllustration,
  onIllustrationSettled,
}: PaginatedCanvasProps) {
  const { t } = useTranslation()
  const viewIllustrationLabel = t('reader.viewIllustration', '查看插图')
  const illustrationFailedLabel = t('reader.illustrationFailed', '插图加载失败')

  return (
    <div
      className="reader-paginated-wrap"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onWheel={onWheel}
    >
      <div ref={viewportRef} className={`reader-paginated-viewport ${isDoubleColumn ? 'is-double-column' : ''}`}>
        <div
          className={chapterTurnClassName(chapterTurn, chapterTurnDirection)}
          onAnimationEnd={event => {
            if (event.animationName === 'reader-turn-in-next' || event.animationName === 'reader-turn-in-prev') {
              onChapterTurnAnimationEnd()
            }
          }}
        >
          <div
            className={`reader-paginated-track ${chapterTurn ? 'is-turning' : ''}`}
            style={{ transform: `translateX(-${pageIndex * stride}px)` }}
          >
            <article
              ref={bodyRef}
              className={`reader-paginated-column-body font-${font}`}
              style={{ columnWidth: `${columnWidth}px`, columnGap: `${columnGap}px` }}
            >
              <h1>{chapter?.title}</h1>
              {loading && <ReaderContentSkeleton />}
              {message && <p className="reader-error">{message}</p>}
              {paragraphs.map((line, index) => (
                <p
                  key={index}
                  data-paragraph-index={index}
                  className={`reader-paragraph ${ttsActive && activeParagraphIndex === index ? 'tts-active-paragraph' : ''}`}
                  onClick={() => { if (ttsActive) onParagraphClick(index) }}
                >
                  {renderParagraphLine({
                    rawLine: line,
                    sourceId,
                    bookUrl,
                    chapterUrl: chapter?.url ?? '',
                    chapterIndex,
                    paragraphIndex: index,
                    highlight: true,
                    ttsActive,
                    activeParagraphIndex,
                    activeSentenceText,
                    viewIllustrationLabel,
                    illustrationFailedLabel,
                    onOpenIllustration,
                    onIllustrationSettled,
                  })}
                </p>
              ))}
            </article>
          </div>
        </div>
      </div>
      <footer className="reader-paginated-footer">
        <span>{chapter?.title || ''}</span>
        <span>{pageIndex + 1} / {pageCount}</span>
      </footer>
    </div>
  )
}

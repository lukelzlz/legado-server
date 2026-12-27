import React, {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { Chapter } from '../../../../api'
import { ButtonSpinner } from '../../../../ButtonSpinner'
import { scrollSectionKey, TOP_PULL_PREPEND_THRESHOLD_PX } from '../../../../readerScrollStream'
import type { ReaderFont } from '../../../../readerSettings'
import type { ScrollStreamEntry } from '../types'
import { ReaderContentSkeleton } from './ReaderContentSkeleton'
import { renderParagraphLine } from './ReaderParagraphLine'

export interface ScrollStreamCanvasProps {
  scrollWindowRef: RefObject<HTMLDivElement | null>
  sourceId: string
  bookUrl: string
  chapters: Chapter[]
  chapter: Chapter
  chapterIndex: number
  font: ReaderFont
  content: string
  loading: boolean
  message: string
  scrollStream: { head: number; tail: number }
  scrollEntries: ScrollStreamEntry[]
  liveScrollParagraphs: string[]
  scrollChapterErrors: Map<number, string>
  nextFailedChapterIndex: number | null
  scrollTailLoaded: boolean
  prependingPrev: boolean
  topPullDistance: number
  ttsActive: boolean
  activeParagraphIndex: number
  activeSentenceText: string
  getScrollSectionRef: (index: number) => (el: HTMLElement | null) => void
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onTouchStart: (event: ReactTouchEvent<HTMLDivElement>) => void
  onTouchMove: (event: ReactTouchEvent<HTMLDivElement>) => void
  onTouchEnd: () => void
  onPrependPrevChapter: () => void
  onRetryDownstream: (index: number) => void
  onOpenSwitchSource: () => void
  onParagraphClick: (index: number) => void
  onOpenIllustration: (src: string, alt: string) => void
  onIllustrationSettled: () => void
}

export function ScrollStreamCanvas({
  scrollWindowRef,
  sourceId,
  bookUrl,
  chapters,
  chapter,
  chapterIndex,
  font,
  content,
  loading,
  message,
  scrollStream,
  scrollEntries,
  liveScrollParagraphs,
  scrollChapterErrors,
  nextFailedChapterIndex,
  scrollTailLoaded,
  prependingPrev,
  topPullDistance,
  ttsActive,
  activeParagraphIndex,
  activeSentenceText,
  getScrollSectionRef,
  onPointerDown,
  onPointerUp,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onPrependPrevChapter,
  onRetryDownstream,
  onOpenSwitchSource,
  onParagraphClick,
  onOpenIllustration,
  onIllustrationSettled,
}: ScrollStreamCanvasProps) {
  const { t } = useTranslation()
  const viewIllustrationLabel = t('reader.viewIllustration', '查看插图')
  const illustrationFailedLabel = t('reader.illustrationFailed', '插图加载失败')

  return (
    <div
      ref={scrollWindowRef}
      className="reading-scroll-window"
      tabIndex={0}
      role="region"
      aria-label={t('reader.readingContent', '正文')}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      {scrollStream.head > 0 && (
        <div
          className="reader-stream-prepend-zone"
          style={topPullDistance > 0 ? { transform: `translateY(${Math.round(topPullDistance * 0.35)}px)` } : undefined}
        >
          <button
            type="button"
            className={`reader-stream-prepend-btn ${topPullDistance >= Math.round(TOP_PULL_PREPEND_THRESHOLD_PX * 0.5) ? 'is-armed' : ''}`}
            disabled={prependingPrev}
            onClick={onPrependPrevChapter}
          >
            {prependingPrev ? (
              <>
                <ButtonSpinner size={12} />
                <span className="prepend-label">{t('reader.loadingPrevChapter', '正在加载上一章...')}</span>
              </>
            ) : (
              <>
                <i className="reader-stream-prepend-arrow" aria-hidden="true">↑</i>
                <span className="prepend-label">
                  {topPullDistance >= Math.round(TOP_PULL_PREPEND_THRESHOLD_PX * 0.5)
                    ? t('reader.releaseToLoadPrevChapter', {
                      title: chapters[scrollStream.head - 1]?.title || '',
                      defaultValue: `松开加载上一章：${chapters[scrollStream.head - 1]?.title || ''}`,
                    })
                    : t('reader.pullToLoadPrevChapter', {
                      title: chapters[scrollStream.head - 1]?.title || '',
                      defaultValue: `下拉或点击加载上一章：${chapters[scrollStream.head - 1]?.title || ''}`,
                    })}
                </span>
              </>
            )}
          </button>
        </div>
      )}

      {scrollEntries.map(entry => {
        if (entry.paragraphs === null) {
          if (entry.height <= 0) {
            return (
              <article
                key={scrollSectionKey(entry.index)}
                data-chapter-index={entry.index}
                className={`reading-content is-scroll-neighbor font-${font}`}
                ref={getScrollSectionRef(entry.index)}
              >
                {entry.needsDivider && (
                  <div className="reader-chapter-stream-divider" aria-hidden="true">
                    <span className="divider-line" />
                    <span className="divider-badge">{entry.title}</span>
                    <span className="divider-line" />
                  </div>
                )}
                <h1>{entry.title}</h1>
                {entry.isCurrent && message ? <p className="reader-error">{message}</p> : <ReaderContentSkeleton />}
              </article>
            )
          }
          return (
            <div
              key={scrollSectionKey(entry.index)}
              data-chapter-index={entry.index}
              data-scroll-placeholder="true"
              className="reading-scroll-placeholder"
              ref={getScrollSectionRef(entry.index)}
              style={{
                height: `${entry.height}px`,
                containIntrinsicSize: `${entry.height}px`,
              }}
              aria-hidden="true"
            />
          )
        }
        return (
          <article
            data-chapter-index={entry.index}
            key={scrollSectionKey(entry.index)}
            className={`reading-content font-${font}${entry.isCurrent ? '' : ' is-scroll-neighbor'}`}
            ref={getScrollSectionRef(entry.index)}
          >
            {entry.needsDivider && (
              <div className="reader-chapter-stream-divider" aria-hidden="true">
                <span className="divider-line" />
                <span className="divider-badge">{entry.title}</span>
                <span className="divider-line" />
              </div>
            )}
            <h1>{entry.title}</h1>
            {entry.isCurrent && loading && !content && liveScrollParagraphs.length === 0 && <ReaderContentSkeleton />}
            {entry.isCurrent && message && <p className="reader-error">{message}</p>}
            {entry.isCurrent
              ? liveScrollParagraphs.map((line, index) => (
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
              ))
              : entry.paragraphs.map((line, index) => (
                <p key={index} data-paragraph-index={index} className="reader-paragraph">
                  {renderParagraphLine({
                    rawLine: line,
                    sourceId,
                    bookUrl,
                    chapterUrl: chapters[entry.index]?.url ?? '',
                    chapterIndex: entry.index,
                    paragraphIndex: index,
                    highlight: false,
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
        )
      })}

      {nextFailedChapterIndex !== null ? (
        <div className="reader-stream-error-card" role="alert">
          <div className="reader-stream-error-text">
            <strong>
              {t('reader.streamChapterLoadFailed', {
                title: chapters[nextFailedChapterIndex]?.title || '',
                defaultValue: `《${chapters[nextFailedChapterIndex]?.title || ''}》正文加载失败`,
              })}
            </strong>
            <small>{scrollChapterErrors.get(nextFailedChapterIndex)}</small>
          </div>
          <div className="reader-stream-error-actions">
            <button type="button" className="subtle-button" onClick={onOpenSwitchSource}>
              {t('reader.switchSource', '换源')}
            </button>
            <button type="button" className="primary-button" onClick={() => onRetryDownstream(nextFailedChapterIndex)}>
              {t('reader.retryLoadChapter', '重新加载')}
            </button>
          </div>
        </div>
      ) : !scrollTailLoaded ? (
        <div className="reader-stream-bottom-loader" role="status">
          <span className="reader-loading-spinner-ring" />
          <span>{t('reader.loadingNextChapter', '正在加载下一章...')}</span>
        </div>
      ) : scrollStream.tail >= chapters.length - 1 ? (
        <div className="reader-stream-end-notice" role="status">
          <span>{t('reader.lastChapterNotice', '— 全书完 · 已读至最后一章 —')}</span>
        </div>
      ) : null}
    </div>
  )
}

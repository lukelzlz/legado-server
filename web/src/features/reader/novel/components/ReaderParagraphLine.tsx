import React from 'react'
import { splitIllustrationSegments, type IllustrationContext } from '../../../../inlineIllustrations'
import { InlineIllustration } from '../../../../ReaderIllustration'

export interface RenderParagraphLineOptions {
  rawLine: string
  sourceId: string
  bookUrl: string
  chapterUrl: string
  chapterIndex: number
  paragraphIndex: number
  highlight: boolean
  ttsActive: boolean
  activeParagraphIndex: number
  activeSentenceText: string
  viewIllustrationLabel: string
  illustrationFailedLabel: string
  onOpenIllustration: (src: string, alt: string) => void
  onIllustrationSettled: () => void
}

function renderHighlightedText(
  rawLine: string,
  paragraphIndex: number,
  highlight: boolean,
  ttsActive: boolean,
  activeParagraphIndex: number,
  activeSentenceText: string,
): React.ReactNode {
  if (!highlight || !ttsActive || activeParagraphIndex !== paragraphIndex || !activeSentenceText) {
    return rawLine
  }
  const sIdx = rawLine.indexOf(activeSentenceText)
  if (sIdx >= 0) {
    const before = rawLine.slice(0, sIdx)
    const after = rawLine.slice(sIdx + activeSentenceText.length)
    return (
      <>
        {before}
        <span className="tts-active-sentence">{activeSentenceText}</span>
        {after}
      </>
    )
  }
  return rawLine
}

export function renderParagraphLine(opts: RenderParagraphLineOptions): React.ReactNode {
  const segments = splitIllustrationSegments(opts.rawLine)
  if (segments.length === 0) {
    return renderHighlightedText(
      opts.rawLine,
      opts.paragraphIndex,
      opts.highlight,
      opts.ttsActive,
      opts.activeParagraphIndex,
      opts.activeSentenceText,
    )
  }
  const context: IllustrationContext = {
    sourceId: opts.sourceId,
    bookUrl: opts.bookUrl,
    chapterUrl: opts.chapterUrl,
    chapterIndex: opts.chapterIndex,
  }
  return segments.map((segment, segmentIndex) => {
    if (segment.kind === 'image') {
      return (
        <InlineIllustration
          key={`illustration-${segmentIndex}-${segment.src}`}
          context={context}
          upstreamUrl={segment.src}
          alt={segment.alt}
          openLabel={opts.viewIllustrationLabel}
          failedLabel={opts.illustrationFailedLabel}
          onOpen={opts.onOpenIllustration}
          onSettled={opts.onIllustrationSettled}
        />
      )
    }
    return (
      <React.Fragment key={`text-${segmentIndex}`}>
        {renderHighlightedText(
          segment.text,
          opts.paragraphIndex,
          opts.highlight,
          opts.ttsActive,
          opts.activeParagraphIndex,
          opts.activeSentenceText,
        )}
      </React.Fragment>
    )
  })
}

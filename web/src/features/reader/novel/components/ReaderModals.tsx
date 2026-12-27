import React from 'react'
import { useTranslation } from 'react-i18next'
import type { BookmarkRecord, Chapter, SearchResult } from '../../../../api'
import { BookmarkListModal } from '../../../../BookmarkListModal'
import { GlobalSearchModal } from '../../../../GlobalSearchModal'
import { OfflineCacheModal } from '../../../../OfflineCacheModal'
import { IllustrationLightbox } from '../../../../ReaderIllustration'
import type { ReaderSettings } from '../../../../readerSettings'
import { ReplaceRulesModal } from '../../../../ReplaceRulesModal'
import { SourceSwitchModal } from '../../../../sourceSwitch'
import { matchBestChapter } from '../../../../sourceSwitchRemap'
import type { TtsPlayState } from '../../../../ttsEngine'
import { TtsPlayerBar } from '../../../../TtsPlayerBar'
import { TtsSettingsModal, type SleepTimerOption } from '../../../../TtsSettingsModal'
import type { OpenBook } from '../types'
import { OfflineTtsConfirmDialog } from './OfflineTtsConfirmDialog'

export interface ReaderModalsProps {
  currentBook: OpenBook
  bookName: string
  chapter: Chapter
  chapterIndex: number
  settings: ReaderSettings
  onSettingsChange: (next: ReaderSettings) => void
  paragraphsCount: number
  showSourceSwitch: boolean
  onCloseSourceSwitch: () => void
  onSwitchSource: (chosen: { result: SearchResult; chapters: Chapter[]; targetChapterIndex: number }) => Promise<void>
  showBookmarks: boolean
  onCloseBookmarks: () => void
  onAddBookmarkHere: () => Promise<BookmarkRecord | null>
  onJumpToBookmark: (bookmark: BookmarkRecord) => void
  showContentSearch: boolean
  onCloseContentSearch: () => void
  onChangeChapter: (nextIndex: number, targetPage?: 'first' | 'last' | 'auto') => void
  ttsActive: boolean
  ttsPlayState: TtsPlayState
  activeParagraphIndex: number
  currentChunkIndex: number
  totalChunks: number
  activeSentenceText: string
  sleepTimer: SleepTimerOption
  onSleepTimerChange: (opt: SleepTimerOption) => void
  remainingSeconds: number | null
  onToggleTts: () => void
  onPrevChunk: () => void
  onNextChunk: () => void
  onPrevChapterTts: () => void
  onNextChapterTts: () => void
  onStopTts: () => void
  showTtsSettings: boolean
  onOpenTtsSettings: () => void
  onCloseTtsSettings: () => void
  showReplaceRules: boolean
  onCloseReplaceRules: () => void
  onRulesChanged: () => void
  offlineStatsModal: boolean
  onCloseOfflineStatsModal: () => void
  offlineTtsConfirmOpen: boolean
  onCancelOfflineTts: () => void
  onConfirmOfflineTts: () => void
  illustrationLightbox: { src: string; alt: string } | null
  onCloseIllustrationLightbox: () => void
}

export function ReaderModals(props: ReaderModalsProps) {
  const { t } = useTranslation()
  const { currentBook, bookName, chapter, chapterIndex, settings } = props

  return (
    <>
      {props.showSourceSwitch && (
        <SourceSwitchModal
          bookName={bookName}
          author={currentBook.details.author}
          currentSourceId={currentBook.details.sourceId}
          currentBookUrl={currentBook.bookUrl}
          currentChapterTitle={chapter?.title}
          currentChapterIndex={chapterIndex}
          knownAlternateSources={currentBook.details.alternateSources}
          onSwitch={props.onSwitchSource}
          onClose={props.onCloseSourceSwitch}
        />
      )}

      {props.showBookmarks && (
        <BookmarkListModal
          bookName={bookName}
          bookAuthor={currentBook.details.author}
          chapters={currentBook.chapters}
          currentChapterIndex={chapterIndex}
          onAddHere={props.onAddBookmarkHere}
          onJump={props.onJumpToBookmark}
          onClose={props.onCloseBookmarks}
        />
      )}

      {props.showContentSearch && (
        <GlobalSearchModal
          theme={settings.theme}
          modes={['content']}
          scope={{ sourceId: currentBook.details.sourceId, bookUrl: currentBook.bookUrl }}
          onPick={hit => {
            const target = matchBestChapter(
              currentBook.chapters,
              hit.chapterTitle ?? undefined,
              typeof hit.chapterIndex === 'number' ? hit.chapterIndex : 0,
            ).index
            props.onChangeChapter(target, 'first')
          }}
          onClose={props.onCloseContentSearch}
        />
      )}

      {props.ttsActive && (
        <TtsPlayerBar
          playState={props.ttsPlayState}
          currentParagraphIndex={props.activeParagraphIndex}
          totalParagraphs={props.paragraphsCount}
          currentChunkIndex={props.currentChunkIndex}
          totalChunks={props.totalChunks}
          activeSentenceText={props.activeSentenceText}
          sleepTimer={props.sleepTimer}
          remainingSeconds={props.remainingSeconds}
          onTogglePlay={props.onToggleTts}
          onPrevChunk={props.onPrevChunk}
          onNextChunk={props.onNextChunk}
          onPrevChapter={props.onPrevChapterTts}
          onNextChapter={props.onNextChapterTts}
          canPrevChapter={chapterIndex > 0}
          canNextChapter={chapterIndex < currentBook.chapters.length - 1}
          onOpenSettings={props.onOpenTtsSettings}
          onClose={props.onStopTts}
        />
      )}

      {props.showTtsSettings && (
        <TtsSettingsModal
          settings={settings}
          onChange={props.onSettingsChange}
          sleepTimer={props.sleepTimer}
          onSleepTimerChange={props.onSleepTimerChange}
          remainingSeconds={props.remainingSeconds}
          onClose={props.onCloseTtsSettings}
        />
      )}

      {props.showReplaceRules && (
        <ReplaceRulesModal
          isOpen={props.showReplaceRules}
          onClose={props.onCloseReplaceRules}
          currentBookName={bookName}
          currentSourceUrl={currentBook.details.sourceId}
          onRulesChanged={props.onRulesChanged}
        />
      )}

      {props.offlineStatsModal && (
        <OfflineCacheModal onClose={props.onCloseOfflineStatsModal} />
      )}

      {props.offlineTtsConfirmOpen && (
        <OfflineTtsConfirmDialog
          onCancel={props.onCancelOfflineTts}
          onConfirm={props.onConfirmOfflineTts}
        />
      )}

      {props.illustrationLightbox && (
        <IllustrationLightbox
          src={props.illustrationLightbox.src}
          alt={props.illustrationLightbox.alt}
          closeLabel={t('reader.closeIllustration', '关闭插图')}
          onClose={props.onCloseIllustrationLightbox}
        />
      )}
    </>
  )
}

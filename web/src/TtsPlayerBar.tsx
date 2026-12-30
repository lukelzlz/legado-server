import React from 'react'
import { Icon } from './icons'
import type { TtsPlayState } from './ttsEngine'
import type { SleepTimerOption } from './TtsSettingsModal'

export interface TtsPlayerBarProps {
  playState: TtsPlayState
  currentParagraphIndex: number
  totalParagraphs: number
  currentChunkIndex: number
  totalChunks: number
  activeSentenceText: string
  sleepTimer: SleepTimerOption
  remainingSeconds: number | null
  onTogglePlay: () => void
  onPrevChunk: () => void
  onNextChunk: () => void
  onPrevChapter: () => void
  onNextChapter: () => void
  canPrevChapter?: boolean
  canNextChapter?: boolean
  onOpenSettings: () => void
  onClose: () => void
}

export const TtsPlayerBar: React.FC<TtsPlayerBarProps> = ({
  playState,
  currentParagraphIndex,
  totalParagraphs,
  currentChunkIndex,
  totalChunks,
  activeSentenceText,
  sleepTimer,
  remainingSeconds,
  onTogglePlay,
  onPrevChunk,
  onNextChunk,
  onPrevChapter,
  onNextChapter,
  canPrevChapter = true,
  canNextChapter = true,
  onOpenSettings,
  onClose,
}) => {
  const isPlaying = playState === 'playing'
  const isBuffering = playState === 'buffering'

  const formatTimerLabel = () => {
    if (sleepTimer === 'off') return null
    if (sleepTimer === 'chapter') return '本章止'
    if (sleepTimer === 'paragraph') return '本段止'
    if (remainingSeconds !== null && remainingSeconds > 0) {
      const mins = Math.ceil(remainingSeconds / 60)
      return `${mins}m`
    }
    return `${sleepTimer}m`
  }

  const timerLabel = formatTimerLabel()
  const displaySnippet = activeSentenceText
    ? (currentParagraphIndex < 0 ? activeSentenceText.replace(/。$/, '') : activeSentenceText)
    : '准备朗读...'

  return (
    <aside className="tts-floating-bar" aria-label="朗读播放控制器">
      <button
        type="button"
        className="tts-bar-info"
        onClick={onOpenSettings}
        title="点击展开朗读设置"
      >
        <div className="tts-bar-status-dot-wrap">
          <span className={`tts-bar-status-dot ${isPlaying ? 'pulse' : ''}`} />
        </div>
        <div className="tts-bar-text-group">
          <div className="tts-bar-meta">
            <span className="tts-bar-badge">
              {currentParagraphIndex >= 0
                ? `第 ${currentParagraphIndex + 1}/${totalParagraphs} 段`
                : '章节标题'}
            </span>
            {isBuffering && <span className="tts-bar-loading">加载音频中...</span>}
            {timerLabel && (
              <span className="tts-bar-timer-tag">
                <Icon name="clock" className="tts-bar-timer-icon" />
                {timerLabel}
              </span>
            )}
          </div>
          <div className="tts-bar-snippet" title={displaySnippet}>
            {displaySnippet}
          </div>
        </div>
      </button>

      <div className="tts-bar-controls">
        <button
          type="button"
          className="tts-bar-btn nav-btn"
          disabled={!canPrevChapter}
          onClick={onPrevChapter}
          title="上一章"
          aria-label="上一章"
        >
          <Icon name="skipBack" />
        </button>

        <button
          type="button"
          className="tts-bar-btn"
          onClick={onPrevChunk}
          disabled={currentChunkIndex <= 0}
          title="上一句 / 上一段"
          aria-label="上一句 / 上一段"
        >
          <Icon name="chevronLeft" />
        </button>

        <button
          type="button"
          className="tts-bar-btn primary-play-btn"
          onClick={onTogglePlay}
          title={isPlaying ? '暂停朗读' : '继续朗读'}
          aria-label={isPlaying ? '暂停朗读' : '继续朗读'}
        >
          <Icon name={isPlaying ? 'pause' : 'play'} />
        </button>

        <button
          type="button"
          className="tts-bar-btn"
          onClick={onNextChunk}
          disabled={currentChunkIndex >= totalChunks - 1}
          title="下一句 / 下一段"
          aria-label="下一句 / 下一段"
        >
          <Icon name="chevronRight" />
        </button>

        <button
          type="button"
          className="tts-bar-btn nav-btn"
          disabled={!canNextChapter}
          onClick={onNextChapter}
          title="下一章"
          aria-label="下一章"
        >
          <Icon name="skipForward" />
        </button>
      </div>

      <div className="tts-bar-actions">
        <button
          type="button"
          className="tts-bar-btn subtle-btn"
          onClick={onOpenSettings}
          title="朗读与调音设置"
          aria-label="朗读与调音设置"
        >
          <Icon name="sliders" />
        </button>

        <button
          type="button"
          className="tts-bar-btn subtle-btn close-btn"
          onClick={onClose}
          title="退出听书"
          aria-label="退出听书"
        >
          <Icon name="close" />
        </button>
      </div>
    </aside>
  )
}

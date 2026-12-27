import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  isAtBottomBoundary,
  isAtTopBoundary,
  isInteractiveReaderTarget,
  isTapGesture,
  paginateTapZone,
  scrollTapZone,
  swipeDirection,
} from '../../../../readerInteractions'
import type { ReaderPageMode } from '../../../../readerSettings'

export interface UseReaderGesturesOptions {
  pageMode: ReaderPageMode
  loading: boolean
  activeDrawerOpen: boolean
  hasBlockingOverlay: boolean
  moreDialogRef: RefObject<HTMLDialogElement | null>
  scrollWindowRef: RefObject<HTMLDivElement | null>
  chapterIndex: number
  totalChapters: number
  scrollStreamTail: number
  illustrationLightboxOpen: boolean
  onCloseIllustrationLightbox: () => void
  onCloseDrawer: () => void
  onToggleToolbars: () => void
  onChangeChapter: (nextIndex: number, targetPage?: 'first' | 'last' | 'auto') => void
  onGoPrevPage: () => void
  onGoNextPage: () => void
  onPrependPrevChapter: () => void
  onAppendDownstream: (nextIndex: number) => void
}

/**
 * Unified keyboard + pointer gesture + boundary-notice hook for Novel Reader.
 */
export function useReaderGestures({
  pageMode,
  loading,
  activeDrawerOpen,
  hasBlockingOverlay,
  moreDialogRef,
  scrollWindowRef,
  chapterIndex,
  totalChapters,
  scrollStreamTail,
  illustrationLightboxOpen,
  onCloseIllustrationLightbox,
  onCloseDrawer,
  onToggleToolbars,
  onChangeChapter,
  onGoPrevPage,
  onGoNextPage,
  onPrependPrevChapter,
  onAppendDownstream,
}: UseReaderGesturesOptions) {
  const { t } = useTranslation()
  const [boundaryMessage, setBoundaryMessage] = useState('')
  const boundaryTimerRef = useRef<number | null>(null)
  const pointerStartRef = useRef<{ x: number; y: number; target: EventTarget | null } | null>(null)

  const showBoundaryNotice = useCallback((msg: string) => {
    setBoundaryMessage(msg)
    if (boundaryTimerRef.current !== null) window.clearTimeout(boundaryTimerRef.current)
    boundaryTimerRef.current = window.setTimeout(() => {
      boundaryTimerRef.current = null
      setBoundaryMessage('')
    }, 1400)
  }, [])

  useEffect(() => () => {
    if (boundaryTimerRef.current !== null) window.clearTimeout(boundaryTimerRef.current)
  }, [])

  // Capture-phase Esc for illustration lightbox (button keeps focus when opened)
  useEffect(() => {
    if (!illustrationLightboxOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onCloseIllustrationLightbox()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [illustrationLightboxOpen, onCloseIllustrationLightbox])

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.defaultPrevented ||
        moreDialogRef.current?.open ||
        hasBlockingOverlay ||
        activeDrawerOpen
      ) return
      if (target?.closest('input, textarea, select, button, summary') || window.getSelection()?.toString()) return
      if (pageMode === 'paginate') {
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault()
          onGoPrevPage()
        } else if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
          event.preventDefault()
          onGoNextPage()
        }
      } else {
        if (event.key === 'ArrowLeft') { event.preventDefault(); onChangeChapter(chapterIndex - 1, 'last') }
        if (event.key === 'ArrowRight') { event.preventDefault(); onChangeChapter(chapterIndex + 1, 'first') }
        const scrollport = scrollWindowRef.current
        if (!scrollport) return
        if (event.key === 'PageDown' || event.key === ' ') {
          event.preventDefault()
          if (isAtBottomBoundary(scrollport.scrollTop, scrollport.scrollHeight, scrollport.clientHeight)) {
            if (scrollStreamTail < totalChapters - 1) {
              onAppendDownstream(scrollStreamTail + 1)
            } else {
              showBoundaryNotice(t('reader.lastChapter', '已是最后一章'))
            }
          } else {
            scrollport.scrollBy({ top: scrollport.clientHeight * 0.85, behavior: 'smooth' })
          }
        }
        if (event.key === 'PageUp') {
          event.preventDefault()
          if (isAtTopBoundary(scrollport.scrollTop)) {
            onPrependPrevChapter()
          } else {
            scrollport.scrollBy({ top: -scrollport.clientHeight * 0.85, behavior: 'smooth' })
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    activeDrawerOpen,
    chapterIndex,
    hasBlockingOverlay,
    moreDialogRef,
    onAppendDownstream,
    onChangeChapter,
    onGoNextPage,
    onGoPrevPage,
    onPrependPrevChapter,
    pageMode,
    scrollStreamTail,
    scrollWindowRef,
    showBoundaryNotice,
    t,
    totalChapters,
  ])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (loading || activeDrawerOpen || isInteractiveReaderTarget(event.target)) return
    pointerStartRef.current = { x: event.clientX, y: event.clientY, target: event.target }
  }, [activeDrawerOpen, loading])

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const start = pointerStartRef.current
    pointerStartRef.current = null
    if (
      !start ||
      loading ||
      isInteractiveReaderTarget(event.target) ||
      isInteractiveReaderTarget(start.target) ||
      window.getSelection()?.toString()
    ) return

    if (activeDrawerOpen) {
      onCloseDrawer()
      return
    }

    if (pageMode === 'paginate') {
      const swipe = swipeDirection(start.x, start.y, event.clientX, event.clientY)
      if (swipe === 'left') { onGoNextPage(); return }
      if (swipe === 'right') { onGoPrevPage(); return }
      if (isTapGesture(start.x, start.y, event.clientX, event.clientY)) {
        const viewport = event.currentTarget.getBoundingClientRect()
        const zone = paginateTapZone(event.clientX - viewport.left, viewport.width)
        if (zone === 'previous') onGoPrevPage()
        else if (zone === 'next') onGoNextPage()
        else if (zone === 'toggle') onToggleToolbars()
      }
    } else if (isTapGesture(start.x, start.y, event.clientX, event.clientY)) {
      const scrollport = scrollWindowRef.current
      if (!scrollport) return
      const zone = scrollTapZone(event.clientY - scrollport.getBoundingClientRect().top, scrollport.clientHeight)
      if (zone === 'previous') {
        if (isAtTopBoundary(scrollport.scrollTop)) {
          onPrependPrevChapter()
        } else {
          scrollport.scrollBy({ top: -scrollport.clientHeight * 0.85, behavior: 'smooth' })
        }
      } else if (zone === 'next') {
        if (isAtBottomBoundary(scrollport.scrollTop, scrollport.scrollHeight, scrollport.clientHeight)) {
          if (scrollStreamTail < totalChapters - 1) {
            onAppendDownstream(scrollStreamTail + 1)
          } else {
            showBoundaryNotice(t('reader.lastChapter', '已是最后一章'))
          }
        } else {
          scrollport.scrollBy({ top: scrollport.clientHeight * 0.85, behavior: 'smooth' })
        }
      } else if (zone === 'toggle') {
        onToggleToolbars()
      }
    }
  }, [
    activeDrawerOpen,
    loading,
    onAppendDownstream,
    onCloseDrawer,
    onGoNextPage,
    onGoPrevPage,
    onPrependPrevChapter,
    onToggleToolbars,
    pageMode,
    scrollStreamTail,
    scrollWindowRef,
    showBoundaryNotice,
    t,
    totalChapters,
  ])

  return {
    boundaryMessage,
    showBoundaryNotice,
    onPointerDown,
    onPointerUp,
  }
}

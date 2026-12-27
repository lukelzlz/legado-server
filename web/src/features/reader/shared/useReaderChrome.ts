import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export type ReaderDrawerKind = 'toc' | 'settings' | null

export interface UseReaderChromeOptions {
  bookName: string
  chapterTitle?: string
  serverTitle: string
  /** When true, toolbars stay visible and auto-hide timer is disabled. */
  docked?: boolean
  /** Initial toolbar visibility (for immersive readers). Defaults to true. */
  initialToolbarsVisible?: boolean
  /** Optional delay in ms before auto-hiding toolbars when not docked. */
  autoHideDelayMs?: number
  /** Disable global Esc drawer close when a higher modal/dialog/lightbox is active. */
  disableEsc?: boolean
}

export function isNarrowReaderViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(max-width: 720px)').matches
}

/**
 * Unified chrome controller shared across Novel, Manga, and Audiobook readers:
 * - `document.title` sync & cleanup (SSR-safe)
 * - `activeDrawer` ('toc' | 'settings' | null) with focus capture & restoration
 * - Unified `Escape` key closing for active drawers
 * - Immersive / auto-hide toolbar visibility management
 */
export function useReaderChrome({
  bookName,
  chapterTitle,
  serverTitle,
  docked = true,
  initialToolbarsVisible = true,
  autoHideDelayMs,
  disableEsc = false,
}: UseReaderChromeOptions) {
  const [activeDrawer, setActiveDrawer] = useState<ReaderDrawerKind>(null)
  const [toolbarsVisible, setToolbarsVisible] = useState<boolean>(() => (docked ? true : initialToolbarsVisible))
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(isNarrowReaderViewport)

  const drawerOpenerRef = useRef<HTMLElement | null>(null)
  const hideTimerRef = useRef<number | null>(null)

  // Track mobile viewport media query cleanly (SSR-safe)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(max-width: 720px)')
    const sync = () => setIsMobileViewport(mq.matches)
    sync()
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync)
      return () => mq.removeEventListener('change', sync)
    }
    return undefined
  }, [])

  // Sync document.title across all three readers
  useEffect(() => {
    if (typeof document === 'undefined') return
    const nextTitle = chapterTitle
      ? `${bookName} - ${chapterTitle} | ${serverTitle}`
      : `${bookName} | ${serverTitle}`
    document.title = nextTitle
    return () => {
      document.title = serverTitle
    }
  }, [bookName, chapterTitle, serverTitle])

  // Focus management: focus drawer header close button on open, restore opener on close
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    if (activeDrawer) {
      const side = activeDrawer === 'toc' ? 'left' : 'right'
      document
        .querySelector<HTMLElement>(`.reader-drawer-${side}.open .drawer-header button:not(.desktop-pin-btn)`)
        ?.focus({ preventScroll: true })
    } else if (drawerOpenerRef.current) {
      if (drawerOpenerRef.current.isConnected) {
        drawerOpenerRef.current.focus({ preventScroll: true })
      }
      drawerOpenerRef.current = null
    }
  }, [activeDrawer])

  // Unified Esc handler to close open drawer
  useEffect(() => {
    if (!activeDrawer || disableEsc || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      event.preventDefault()
      setActiveDrawer(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeDrawer, disableEsc])

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const scheduleHide = useCallback(() => {
    clearHideTimer()
    if (docked || !autoHideDelayMs || typeof window === 'undefined') return
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      setActiveDrawer(current => {
        if (current === null) setToolbarsVisible(false)
        return current
      })
    }, autoHideDelayMs)
  }, [autoHideDelayMs, clearHideTimer, docked])

  useEffect(() => {
    if (docked) {
      clearHideTimer()
      setToolbarsVisible(true)
      return
    }
    if (toolbarsVisible) {
      scheduleHide()
    }
    return clearHideTimer
  }, [docked, toolbarsVisible, scheduleHide, clearHideTimer])

  const openDrawer = useCallback((drawer: Exclude<ReaderDrawerKind, null>) => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      drawerOpenerRef.current = document.activeElement
    }
    setActiveDrawer(drawer)
  }, [])

  const closeDrawer = useCallback(() => {
    setActiveDrawer(null)
  }, [])

  const toggleDrawer = useCallback((drawer: Exclude<ReaderDrawerKind, null>) => {
    setActiveDrawer(prev => {
      if (prev === drawer) return null
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && prev === null) {
        drawerOpenerRef.current = document.activeElement
      }
      return drawer
    })
  }, [])

  const revealToolbars = useCallback(() => {
    setToolbarsVisible(true)
    scheduleHide()
  }, [scheduleHide])

  const toggleToolbars = useCallback(() => {
    if (docked || activeDrawer !== null) return
    setToolbarsVisible(prev => {
      const next = !prev
      if (next) scheduleHide()
      else clearHideTimer()
      return next
    })
  }, [activeDrawer, clearHideTimer, docked, scheduleHide])

  return {
    activeDrawer,
    setActiveDrawer,
    openDrawer,
    closeDrawer,
    toggleDrawer,
    toolbarsVisible: docked ? true : toolbarsVisible,
    setToolbarsVisible,
    revealToolbars,
    toggleToolbars,
    scheduleHide,
    isMobileViewport,
  }
}

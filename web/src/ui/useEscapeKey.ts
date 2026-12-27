import { useEffect, useRef } from 'react'

type EscapeHandler = () => void

const escapeStack: EscapeHandler[] = []
let globalListenerAttached = false

function handleGlobalKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (escapeStack.length === 0) return
  const top = escapeStack[escapeStack.length - 1]
  event.preventDefault()
  top()
}

function attachGlobalListener() {
  if (globalListenerAttached || typeof window === 'undefined') return
  window.addEventListener('keydown', handleGlobalKeyDown)
  globalListenerAttached = true
}

function detachGlobalListenerIfEmpty() {
  if (!globalListenerAttached || escapeStack.length > 0 || typeof window === 'undefined') return
  window.removeEventListener('keydown', handleGlobalKeyDown)
  globalListenerAttached = false
}

/**
 * Registers an Escape-key dismissal handler on a LIFO stack so only the
 * topmost active modal/overlay responds to Escape. SSR-safe.
 */
export function useEscapeKey(active: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!active || typeof window === 'undefined') return
    const handler: EscapeHandler = () => onCloseRef.current()
    escapeStack.push(handler)
    attachGlobalListener()
    return () => {
      const idx = escapeStack.lastIndexOf(handler)
      if (idx !== -1) escapeStack.splice(idx, 1)
      detachGlobalListenerIfEmpty()
    }
  }, [active])
}

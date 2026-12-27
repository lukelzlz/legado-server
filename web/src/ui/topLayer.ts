import { useEffect, type RefObject } from 'react'

/**
 * Custom event dispatched whenever a modal `<dialog>` enters the HTML Top Layer
 * so floating `popover="manual"` notifications (`ToastContainer`, `PwaManager`)
 * can re-promote themselves above the newly opened modal and its `::backdrop`.
 */
export const TOP_LAYER_PROMOTE_EVENT = 'legado:toplayer-promote'

/**
 * Feature-detects native HTML Popover API support without throwing in SSR/Node.
 */
export function supportsPopoverApi(): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    Object.hasOwn(HTMLElement.prototype, 'popover')
  )
}

function isPopoverOpen(el: HTMLElement): boolean {
  try {
    return typeof el.matches === 'function' && el.matches(':popover-open')
  } catch {
    return false
  }
}

/**
 * Promotes (or re-promotes) a `popover="manual"` element to the top of the
 * HTML Top Layer stack. Returns `false` if Popover API is unavailable so
 * callers seamlessly rely on CSS `--z-toast: 500` fixed stacking.
 */
export function promoteToTopLayer(el: HTMLElement | null): boolean {
  if (!el || !supportsPopoverApi()) return false
  const popoverEl = el as HTMLElement & {
    showPopover?: () => void
    hidePopover?: () => void
  }
  if (typeof popoverEl.showPopover !== 'function') return false
  try {
    if (isPopoverOpen(el) && typeof popoverEl.hidePopover === 'function') {
      popoverEl.hidePopover()
    }
    popoverEl.showPopover()
    return true
  } catch {
    return false
  }
}

/**
 * Safely hides a `popover="manual"` element if currently open in the Top Layer.
 */
export function hideFromTopLayer(el: HTMLElement | null): void {
  if (!el || !supportsPopoverApi()) return
  const popoverEl = el as HTMLElement & { hidePopover?: () => void }
  if (typeof popoverEl.hidePopover !== 'function') return
  try {
    if (isPopoverOpen(el)) {
      popoverEl.hidePopover()
    }
  } catch {
    // Ignore invalid state transitions during unmount
  }
}

/**
 * Signals all mounted Top Layer floating notifications to re-promote above a
 * freshly opened modal `<dialog>`.
 */
export function notifyTopLayerPromote(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  try {
    window.dispatchEvent(new CustomEvent(TOP_LAYER_PROMOTE_EVENT))
  } catch {
    // Ignore in restricted environments
  }
}

/**
 * Subscribes to `TOP_LAYER_PROMOTE_EVENT` in a browser-safe manner.
 */
export function subscribeTopLayerPromote(listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  window.addEventListener(TOP_LAYER_PROMOTE_EVENT, listener)
  return () => {
    window.removeEventListener(TOP_LAYER_PROMOTE_EVENT, listener)
  }
}

/**
 * Keeps a `popover="manual"` container promoted above modal `<dialog>` elements
 * whenever `active` is true, `promoteKey` changes, or a new modal opens.
 */
export function useTopLayerPopover(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  promoteKey?: unknown,
): void {
  useEffect(() => {
    if (!active) {
      hideFromTopLayer(ref.current)
      return
    }
    promoteToTopLayer(ref.current)
    return subscribeTopLayerPromote(() => {
      promoteToTopLayer(ref.current)
    })
  }, [ref, active, promoteKey])
}

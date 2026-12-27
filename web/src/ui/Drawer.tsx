import React, { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from '../icons'

export type DrawerSide = 'left' | 'right' | 'bottom'

export interface DrawerProps {
  open: boolean
  onClose: () => void
  side?: DrawerSide
  title?: ReactNode
  header?: ReactNode
  headerActions?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  theme?: string
  showCloseButton?: boolean
  closeLabel?: string
  closeOnEsc?: boolean
  closeOnBackdrop?: boolean
  className?: string
  backdropClassName?: string
  ariaLabel?: string
}

export function Drawer({
  open,
  onClose,
  side = 'left',
  title,
  header,
  headerActions,
  footer,
  children,
  theme,
  showCloseButton = true,
  closeLabel = '关闭',
  closeOnEsc = true,
  closeOnBackdrop = true,
  className = '',
  backdropClassName = '',
  ariaLabel,
}: DrawerProps) {
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const titleId = useId()

  useEffect(() => {
    if (typeof document === 'undefined') return

    if (open && !wasOpenRef.current) {
      triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const drawerEl = drawerRef.current
      if (drawerEl && !drawerEl.contains(document.activeElement)) {
        const focusTarget = drawerEl.querySelector<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )
        if (focusTarget) {
          focusTarget.focus({ preventScroll: true })
        } else {
          drawerEl.focus({ preventScroll: true })
        }
      }
    } else if (!open && wasOpenRef.current) {
      const prev = triggerRef.current
      triggerRef.current = null
      if (prev && prev.isConnected) {
        prev.focus({ preventScroll: true })
      }
    }

    wasOpenRef.current = open
  }, [open])

  useEffect(() => {
    if (!open || !closeOnEsc || typeof window === 'undefined') return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, closeOnEsc, onClose])

  const themeClass = theme ? `theme-${theme}` : ''
  const backdropClasses = [
    'ui-drawer-backdrop',
    open ? 'is-open' : '',
    themeClass,
    backdropClassName,
  ]
    .filter(Boolean)
    .join(' ')

  const drawerClasses = [
    'ui-drawer',
    `ui-drawer--${side}`,
    open ? 'is-open' : '',
    themeClass,
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const hasDefaultHeader = !header && (title !== undefined || headerActions || showCloseButton)

  return (
    <>
      <div
        className={backdropClasses}
        aria-hidden="true"
        inert={!open}
        onClick={closeOnBackdrop ? onClose : undefined}
      />
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal={open ? true : undefined}
        aria-hidden={!open}
        aria-labelledby={title !== undefined && !ariaLabel ? titleId : undefined}
        aria-label={ariaLabel}
        tabIndex={-1}
        inert={!open}
        className={drawerClasses}
      >
        {header}
        {hasDefaultHeader && (
          <div className="ui-drawer__header">
            {title !== undefined && (
              <h2 id={titleId} className="ui-drawer__title">
                {title}
              </h2>
            )}
            <div className="ui-drawer__header-actions">
              {headerActions}
              {showCloseButton && (
                <button
                  type="button"
                  className="ui-btn ui-btn--ghost ui-btn--sm ui-btn--icon ui-drawer__close"
                  onClick={onClose}
                  aria-label={closeLabel}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          </div>
        )}
        <div className="ui-drawer__body">{children}</div>
        {footer !== undefined && <div className="ui-drawer__footer">{footer}</div>}
      </div>
    </>
  )
}

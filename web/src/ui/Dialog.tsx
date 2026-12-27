import React, {
  useEffect,
  useId,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import { Icon } from '../icons'
import { notifyTopLayerPromote } from './topLayer'

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl'

export interface DialogProps {
  open: boolean
  onClose: () => void
  size?: DialogSize
  title?: ReactNode
  description?: ReactNode
  header?: ReactNode
  headerActions?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  theme?: string
  blurless?: boolean
  dismissOnBackdrop?: boolean
  showCloseButton?: boolean
  closeLabel?: string
  className?: string
  bodyClassName?: string
  ariaLabel?: string
  role?: 'dialog' | 'alertdialog'
  onOpen?: () => void
}

function isOutsideRect(e: ReactPointerEvent<HTMLDialogElement>, el: HTMLDialogElement): boolean {
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  return e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom
}

export function Dialog({
  open,
  onClose,
  size = 'md',
  title,
  description,
  header,
  headerActions,
  footer,
  children,
  theme,
  blurless = false,
  dismissOnBackdrop = true,
  showCloseButton = true,
  closeLabel = '关闭',
  className = '',
  bodyClassName = '',
  ariaLabel,
  role = 'dialog',
  onOpen,
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const pressedBackdropRef = useRef(false)
  const titleId = useId()
  const descId = useId()
  const isServer = typeof window === 'undefined'

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) {
          try {
            dialog.showModal()
          } catch {
            dialog.setAttribute('open', '')
          }
        }
      } else {
        dialog.setAttribute('open', '')
      }
      notifyTopLayerPromote()
      onOpen?.()
    } else if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close()
    } else {
      dialog.removeAttribute('open')
    }
  }, [open, onOpen])

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault()
    onClose()
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDialogElement>) => {
    if (!dismissOnBackdrop) return
    const dialog = dialogRef.current
    pressedBackdropRef.current = Boolean(dialog && event.target === dialog && isOutsideRect(event, dialog))
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDialogElement>) => {
    const startedOnBackdrop = pressedBackdropRef.current
    pressedBackdropRef.current = false
    if (!dismissOnBackdrop || !startedOnBackdrop) return
    const dialog = dialogRef.current
    if (dialog && event.target === dialog && isOutsideRect(event, dialog)) {
      onClose()
    }
  }

  const classes = [
    'ui-dialog',
    `ui-dialog--${size}`,
    theme ? `theme-${theme}` : '',
    blurless ? 'is-blurless' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const hasDefaultHeader = !header && (title !== undefined || description !== undefined || showCloseButton || headerActions)

  return (
    <dialog
      ref={dialogRef}
      open={isServer ? (open || undefined) : undefined}
      suppressHydrationWarning
      role={role}
      aria-modal={open ? true : undefined}
      aria-labelledby={title !== undefined && !ariaLabel ? titleId : undefined}
      aria-describedby={description !== undefined ? descId : undefined}
      aria-label={ariaLabel}
      className={classes}
      onCancel={handleCancel}
      onClose={() => {
        if (open) onClose()
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        pressedBackdropRef.current = false
      }}
    >
      {open && (
        <div className="ui-dialog__surface">
          {header}
          {hasDefaultHeader && (
            <div className="ui-dialog__header">
              <div className="ui-dialog__heading">
                {title !== undefined && (
                  <h2 id={titleId} className="ui-dialog__title">
                    {title}
                  </h2>
                )}
                {description !== undefined && (
                  <p id={descId} className="ui-dialog__description">
                    {description}
                  </p>
                )}
              </div>
              {(headerActions || showCloseButton) && (
                <div className="ui-dialog__header-actions">
                  {headerActions}
                  {showCloseButton && (
                    <button
                      type="button"
                      className="ui-btn ui-btn--ghost ui-btn--sm ui-btn--icon ui-dialog__close"
                      onClick={onClose}
                      aria-label={closeLabel}
                    >
                      <Icon name="close" />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <div className={`ui-dialog__body ${bodyClassName}`.trim()}>{children}</div>
          {footer !== undefined && <div className="ui-dialog__footer">{footer}</div>}
        </div>
      )}
    </dialog>
  )
}

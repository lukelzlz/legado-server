import React, {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTopLayerPopover } from './topLayer'

export interface PopoverMenuProps {
  open: boolean
  onClose: () => void
  anchorRef?: RefObject<HTMLElement | null>
  children: ReactNode
  theme?: string
  ariaLabel?: string
  className?: string
  role?: 'menu' | 'dialog'
  useTopLayer?: boolean
}

export function PopoverMenu({
  open,
  onClose,
  anchorRef,
  children,
  theme,
  ariaLabel,
  className = '',
  role = 'menu',
  useTopLayer = false,
}: PopoverMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null)

  useTopLayerPopover(menuRef, Boolean(useTopLayer && open), open)

  useEffect(() => {
    if (!open || typeof window === 'undefined') return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target)) return
      if (anchorRef?.current?.contains(target)) return
      onClose()
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('pointerdown', handlePointerDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [open, onClose, anchorRef])

  if (!open) return null

  const classes = [
    'ui-popover-menu',
    theme ? `theme-${theme}` : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={menuRef}
      role={role}
      aria-label={ariaLabel}
      popover={useTopLayer ? 'manual' : undefined}
      className={classes}
    >
      {children}
    </div>
  )
}

export interface PopoverMenuItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: ReactNode
  danger?: boolean
}

export function PopoverMenuItem({
  icon,
  danger = false,
  type = 'button',
  role = 'menuitem',
  className = '',
  children,
  ...props
}: PopoverMenuItemProps) {
  const classes = [
    'ui-popover-menu__item',
    danger ? 'is-danger' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button type={type} role={role} className={classes} {...props}>
      {icon && <span className="ui-popover-menu__icon">{icon}</span>}
      <span className="ui-popover-menu__label">{children}</span>
    </button>
  )
}

export function PopoverMenuDivider({ className = '' }: { className?: string }) {
  return <div role="separator" className={`ui-popover-menu__divider ${className}`.trim()} />
}

export function PopoverMenuSection({
  label,
  children,
  className = '',
}: {
  label?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div className={`ui-popover-menu__section ${className}`.trim()}>
      {label !== undefined && <div className="ui-popover-menu__section-label">{label}</div>}
      {children}
    </div>
  )
}

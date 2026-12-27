import React, { type ReactNode } from 'react'
import { Icon, type IconName } from '../../../icons'
import { ReaderIconButton } from './ReaderHeader'

export interface ReaderDrawerProps {
  side: 'left' | 'right'
  open: boolean
  pinned?: boolean
  onClose: () => void
  ariaLabel: string
  icon: IconName
  title: ReactNode
  subtitle?: ReactNode
  headerActions?: ReactNode
  closeLabel: string
  className?: string
  children: ReactNode
}

export function ReaderDrawer({
  side,
  open,
  pinned = false,
  onClose,
  ariaLabel,
  icon,
  title,
  subtitle,
  headerActions,
  closeLabel,
  className = '',
  children,
}: ReaderDrawerProps) {
  const isVisible = open || pinned
  const classes = [
    'reader-drawer',
    `reader-drawer-${side}`,
    open ? 'open' : '',
    pinned ? 'pinned' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <aside className={classes} inert={!isVisible} aria-label={ariaLabel}>
      <header className="drawer-header">
        <div className="drawer-title">
          <Icon name={icon} />
          <strong>{title}</strong>
          {subtitle !== undefined && <small>{subtitle}</small>}
        </div>
        <div className="drawer-header-actions">
          {headerActions}
          <ReaderIconButton label={closeLabel} icon="close" onClick={onClose} />
        </div>
      </header>
      {children}
    </aside>
  )
}

export function ReaderDrawerBackdrop({ onClose }: { onClose: () => void }) {
  return <div className="reader-drawer-backdrop" onClick={onClose} aria-hidden="true" />
}

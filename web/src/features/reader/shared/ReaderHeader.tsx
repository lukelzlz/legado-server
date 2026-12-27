import React, { type ReactNode } from 'react'
import { Icon, type IconName } from '../../../icons'

export interface ReaderIconButtonProps {
  label: string
  icon: IconName
  onClick: () => void
  className?: string
  disabled?: boolean
  ariaPressed?: boolean
}

export function ReaderIconButton({
  label,
  icon,
  onClick,
  className = '',
  disabled = false,
  ariaPressed,
}: ReaderIconButtonProps) {
  return (
    <button
      type="button"
      className={`reader-icon-button ${className}`.trim()}
      title={label}
      aria-label={label}
      aria-pressed={ariaPressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  )
}

export interface ReaderHeaderProps {
  left?: ReactNode
  title: ReactNode
  titleTooltip?: string
  right?: ReactNode
  className?: string
  inert?: boolean
}

export function ReaderHeader({
  left,
  title,
  titleTooltip,
  right,
  className = '',
  inert = false,
}: ReaderHeaderProps) {
  return (
    <header className={`reader-header ${className}`.trim()} inert={inert}>
      <div className="reader-header-left">{left}</div>
      <strong className="reader-header-title" title={titleTooltip}>{title}</strong>
      <div className="reader-header-actions">{right}</div>
    </header>
  )
}

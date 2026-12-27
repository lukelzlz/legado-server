import React, { type ReactNode } from 'react'

export interface EmptyStateProps {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  compact?: boolean
  role?: 'status' | 'alert'
  className?: string
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  role = 'status',
  className = '',
}: EmptyStateProps) {
  const classes = [
    'ui-empty-state',
    compact ? 'ui-empty-state--compact' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes} role={role}>
      {icon !== undefined && (
        <div className="ui-empty-state__icon" aria-hidden="true">
          {icon}
        </div>
      )}
      <div className="ui-empty-state__title">{title}</div>
      {description !== undefined && (
        <p className="ui-empty-state__description">{description}</p>
      )}
      {action !== undefined && <div className="ui-empty-state__action">{action}</div>}
    </div>
  )
}

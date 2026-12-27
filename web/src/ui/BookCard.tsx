import React, { type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

export type BookCardLayout = 'grid' | 'list'

export interface BookCardProps {
  layout?: BookCardLayout
  title: ReactNode
  titleText?: string
  cover?: ReactNode
  subtitle?: ReactNode
  meta?: ReactNode
  badge?: ReactNode
  footer?: ReactNode
  progress?: number
  selected?: boolean
  onClick?: (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void
  ariaLabel?: string
  className?: string
  containerClassName?: string
}

export function BookCard({
  layout = 'grid',
  title,
  titleText,
  cover,
  subtitle,
  meta,
  badge,
  footer,
  progress,
  selected = false,
  onClick,
  ariaLabel,
  className = '',
  containerClassName = '',
}: BookCardProps) {
  const clampedProgress =
    typeof progress === 'number' && Number.isFinite(progress)
      ? Math.max(0, Math.min(100, progress))
      : null

  const cardClasses = [
    'ui-book-card',
    `ui-book-card--${layout}`,
    onClick ? 'is-interactive' : '',
    selected ? 'is-selected' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const handleKeyDown = onClick
    ? (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onClick(event)
        }
      }
    : undefined

  return (
    <div className={`ui-book-card-container ${containerClassName}`.trim()}>
      <div
        className={cardClasses}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        aria-label={ariaLabel}
        aria-pressed={onClick && selected ? true : undefined}
        onClick={onClick}
        onKeyDown={handleKeyDown}
      >
        {cover !== undefined && (
          <div className="ui-book-card__cover">
            {cover}
            {badge !== undefined && <div className="ui-book-card__badge">{badge}</div>}
          </div>
        )}

        <div className="ui-book-card__body">
          <div
            className="ui-book-card__title"
            title={titleText ?? (typeof title === 'string' ? title : undefined)}
          >
            {title}
          </div>

          {subtitle !== undefined && <div className="ui-book-card__subtitle">{subtitle}</div>}

          {meta !== undefined && <div className="ui-book-card__meta">{meta}</div>}

          {clampedProgress !== null && (
            <div
              className="ui-book-card__progress"
              role="progressbar"
              aria-valuenow={Math.round(clampedProgress)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="ui-book-card__progress-bar"
                style={{ width: `${clampedProgress}%` }}
              />
            </div>
          )}

          {footer !== undefined && <div className="ui-book-card__footer">{footer}</div>}
        </div>
      </div>
    </div>
  )
}

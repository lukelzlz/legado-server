import React, { type ReactNode } from 'react'

export interface PageHeaderProps {
  title: ReactNode
  subtitle?: ReactNode
  leading?: ReactNode
  actions?: ReactNode
  headingLevel?: 1 | 2 | 3
  className?: string
}

export function PageHeader({
  title,
  subtitle,
  leading,
  actions,
  headingLevel = 1,
  className = '',
}: PageHeaderProps) {
  const HeadingTag = headingLevel === 2 ? 'h2' : headingLevel === 3 ? 'h3' : 'h1'

  return (
    <header className={`ui-page-header ${className}`.trim()}>
      <div className="ui-page-header__main">
        {leading !== undefined && <div className="ui-page-header__leading">{leading}</div>}
        <div className="ui-page-header__text">
          <HeadingTag className="ui-page-header__title">{title}</HeadingTag>
          {subtitle !== undefined && <p className="ui-page-header__subtitle">{subtitle}</p>}
        </div>
      </div>
      {actions !== undefined && <div className="ui-page-header__actions">{actions}</div>}
    </header>
  )
}

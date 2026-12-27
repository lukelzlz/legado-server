import React, { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { ButtonSpinner } from '../ButtonSpinner'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  iconOnly?: boolean
  loading?: boolean
  spinnerSize?: 'sm' | 'md' | 'lg'
  leftIcon?: ReactNode
  rightIcon?: ReactNode
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    iconOnly = false,
    loading = false,
    spinnerSize,
    leftIcon,
    rightIcon,
    type = 'button',
    disabled = false,
    className = '',
    children,
    ...props
  },
  ref,
) {
  const classes = [
    'ui-btn',
    `ui-btn--${variant}`,
    `ui-btn--${size}`,
    iconOnly ? 'ui-btn--icon' : '',
    loading ? 'is-loading' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const resolvedSpinnerSize = spinnerSize ?? (size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : 'md')

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={classes}
      {...props}
    >
      {loading ? <ButtonSpinner size={resolvedSpinnerSize} /> : leftIcon}
      {children}
      {!loading && rightIcon}
    </button>
  )
})

import React, { useRef, type KeyboardEvent, type ReactNode } from 'react'

export interface SegmentedOption<T extends string> {
  value: T
  label: ReactNode
  icon?: ReactNode
  disabled?: boolean
  ariaLabel?: string
}

export interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>
  value: T
  onChange: (value: T) => void
  role?: 'tablist' | 'radiogroup'
  ariaLabel?: string
  size?: 'sm' | 'md'
  fullWidth?: boolean
  className?: string
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  role = 'radiogroup',
  ariaLabel,
  size = 'md',
  fullWidth = false,
  className = '',
}: SegmentedControlProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const itemRole = role === 'tablist' ? 'tab' : 'radio'

  const moveFocus = (fromIndex: number, direction: 1 | -1 | 'first' | 'last') => {
    const enabledIndices = options
      .map((opt, idx) => (opt.disabled ? -1 : idx))
      .filter(idx => idx >= 0)
    if (enabledIndices.length === 0) return

    let targetIndex: number
    if (direction === 'first') {
      targetIndex = enabledIndices[0]
    } else if (direction === 'last') {
      targetIndex = enabledIndices[enabledIndices.length - 1]
    } else {
      const pos = enabledIndices.indexOf(fromIndex)
      const nextPos = (pos + direction + enabledIndices.length) % enabledIndices.length
      targetIndex = enabledIndices[nextPos]
    }

    const nextOption = options[targetIndex]
    if (nextOption && nextOption.value !== value) {
      onChange(nextOption.value)
    }
    buttonRefs.current[targetIndex]?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocus(index, 1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(index, -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      moveFocus(index, 'first')
    } else if (event.key === 'End') {
      event.preventDefault()
      moveFocus(index, 'last')
    }
  }

  const classes = [
    'ui-segmented',
    size === 'sm' ? 'ui-segmented--sm' : '',
    fullWidth ? 'ui-segmented--full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes} role={role} aria-label={ariaLabel}>
      {options.map((option, index) => {
        const isActive = option.value === value
        return (
          <button
            key={option.value}
            ref={el => {
              buttonRefs.current[index] = el
            }}
            type="button"
            role={itemRole}
            aria-selected={role === 'tablist' ? isActive : undefined}
            aria-checked={role === 'radiogroup' ? isActive : undefined}
            aria-label={option.ariaLabel}
            disabled={option.disabled}
            tabIndex={isActive ? 0 : -1}
            className={`ui-segmented__item ${isActive ? 'is-active' : ''}`.trim()}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onChange(option.value)
              }
            }}
            onKeyDown={event => handleKeyDown(event, index)}
          >
            {option.icon && <span className="ui-segmented__icon">{option.icon}</span>}
            <span className="ui-segmented__label">{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

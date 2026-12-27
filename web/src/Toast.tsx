import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from './icons'
import { useTopLayerPopover } from './ui/topLayer'

export type ToastType = 'success' | 'info' | 'error' | 'warning'

export type ToastItem = {
  id: string
  type: ToastType
  message: string
  duration?: number
}

type ToastListener = (toasts: ToastItem[]) => void

class ToastStore {
  private toasts: ToastItem[] = []
  private listeners = new Set<ToastListener>()

  subscribe(listener: ToastListener) {
    this.listeners.add(listener)
    listener(this.toasts)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify() {
    this.listeners.forEach(listener => listener([...this.toasts]))
  }

  show(message: string, type: ToastType = 'info', duration = 2800) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const toast: ToastItem = { id, message, type, duration }
    this.toasts = [...this.toasts, toast]
    this.notify()

    if (duration > 0) {
      setTimeout(() => {
        this.dismiss(id)
      }, duration)
    }
    return id
  }

  dismiss(id: string) {
    this.toasts = this.toasts.filter(t => t.id !== id)
    this.notify()
  }

  success(message: string, duration = 2800) {
    return this.show(message, 'success', duration)
  }

  info(message: string, duration = 2800) {
    return this.show(message, 'info', duration)
  }

  error(message: string, duration = 3500) {
    return this.show(message, 'error', duration)
  }

  warning(message: string, duration = 3000) {
    return this.show(message, 'warning', duration)
  }
}

export const toast = new ToastStore()

export function ToastContainer() {
  const { t } = useTranslation()
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    return toast.subscribe(setToasts)
  }, [])

  // Re-promote above newly opened modal `<dialog>` elements whenever toasts appear/update
  useTopLayerPopover(containerRef, toasts.length > 0, toasts.map(item => item.id).join(','))

  if (toasts.length === 0) return null

  return (
    <div
      ref={containerRef}
      popover="manual"
      className="toast-container"
      aria-live="polite"
      role="region"
    >
      {toasts.map(item => {
        const iconName = item.type === 'success' ? 'check'
          : item.type === 'error' ? 'alertTriangle'
          : item.type === 'warning' ? 'alertTriangle'
          : 'info'

        return (
          <div key={item.id} className={`toast-item toast-${item.type}`} role="status">
            <span className="toast-icon">
              <Icon name={iconName} />
            </span>
            <span className="toast-message">{item.message}</span>
            <button
              type="button"
              className="toast-close"
              onClick={() => toast.dismiss(item.id)}
              aria-label={t('common.close')}
            >
              <Icon name="close" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

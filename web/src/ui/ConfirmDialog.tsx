import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { Button } from './Button'
import { Dialog } from './Dialog'

export type ConfirmTone = 'default' | 'danger'

export interface ConfirmOptions {
  title?: ReactNode
  message: ReactNode
  confirmText?: string
  cancelText?: string
  tone?: ConfirmTone
  hideCancel?: boolean
  theme?: string
}

export interface PromptOptions {
  title?: ReactNode
  message?: ReactNode
  label?: string
  defaultValue?: string
  placeholder?: string
  confirmText?: string
  cancelText?: string
  inputType?: 'text' | 'password' | 'url' | 'number'
  required?: boolean
  validate?: (value: string) => string | null
  theme?: string
}

interface ConfirmContextValue {
  confirm: (options: string | ConfirmOptions) => Promise<boolean>
  prompt: (options: string | PromptOptions) => Promise<string | null>
  alert: (options: string | Omit<ConfirmOptions, 'hideCancel' | 'cancelText'>) => Promise<void>
}

type ActiveRequest =
  | {
      kind: 'confirm'
      options: ConfirmOptions
      resolve: (value: boolean) => void
    }
  | {
      kind: 'prompt'
      options: PromptOptions
      resolve: (value: string | null) => void
    }

const ConfirmContext = createContext<ConfirmContextValue | null>(null)

export function ConfirmProvider({
  children,
  theme,
}: {
  children: ReactNode
  theme?: string
}) {
  const [request, setRequest] = useState<ActiveRequest | null>(null)
  const [promptValue, setPromptValue] = useState('')
  const [promptError, setPromptError] = useState<string | null>(null)
  const activeRef = useRef<ActiveRequest | null>(null)
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null)
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const inputId = useId()

  const settleCurrent = useCallback((accepted: boolean, value?: string) => {
    const current = activeRef.current
    if (!current) return
    activeRef.current = null
    setRequest(null)
    setPromptError(null)
    if (current.kind === 'confirm') {
      current.resolve(accepted)
    } else {
      current.resolve(accepted ? (value ?? '') : null)
    }
  }, [])

  useEffect(() => {
    return () => {
      const current = activeRef.current
      if (!current) return
      activeRef.current = null
      if (current.kind === 'confirm') {
        current.resolve(false)
      } else {
        current.resolve(null)
      }
    }
  }, [])

  const confirm = useCallback((input: string | ConfirmOptions): Promise<boolean> => {
    if (activeRef.current) {
      settleCurrent(false)
    }
    const options: ConfirmOptions = typeof input === 'string' ? { message: input } : input
    return new Promise<boolean>(resolve => {
      const next: ActiveRequest = { kind: 'confirm', options, resolve }
      activeRef.current = next
      setRequest(next)
    })
  }, [settleCurrent])

  const prompt = useCallback((input: string | PromptOptions): Promise<string | null> => {
    if (activeRef.current) {
      settleCurrent(false)
    }
    const options: PromptOptions = typeof input === 'string' ? { title: input } : input
    setPromptValue(options.defaultValue ?? '')
    setPromptError(null)
    return new Promise<string | null>(resolve => {
      const next: ActiveRequest = { kind: 'prompt', options, resolve }
      activeRef.current = next
      setRequest(next)
    })
  }, [settleCurrent])

  const alert = useCallback(async (input: string | Omit<ConfirmOptions, 'hideCancel' | 'cancelText'>): Promise<void> => {
    const options: ConfirmOptions = typeof input === 'string'
      ? { message: input, hideCancel: true }
      : { ...input, hideCancel: true }
    await confirm(options)
  }, [confirm])

  useEffect(() => {
    if (!request || typeof document === 'undefined') return
    if (request.kind === 'prompt') {
      inputRef.current?.focus()
      inputRef.current?.select()
    } else if (request.options.tone === 'danger' && !request.options.hideCancel) {
      cancelBtnRef.current?.focus()
    } else {
      confirmBtnRef.current?.focus()
    }
  }, [request])

  const handlePromptSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!request || request.kind !== 'prompt') return
    const val = promptValue
    if (request.options.required && !val.trim()) {
      setPromptError('请输入内容')
      inputRef.current?.focus()
      return
    }
    if (request.options.validate) {
      const err = request.options.validate(val)
      if (err) {
        setPromptError(err)
        inputRef.current?.focus()
        return
      }
    }
    settleCurrent(true, val)
  }

  const contextValue = useMemo<ConfirmContextValue>(
    () => ({ confirm, prompt, alert }),
    [confirm, prompt, alert],
  )

  const isOpen = request !== null
  const activeTheme = request?.options.theme ?? theme
  const isDanger = request?.kind === 'confirm' && request.options.tone === 'danger'

  return (
    <ConfirmContext.Provider value={contextValue}>
      {children}
      {request?.kind === 'confirm' && (
        <Dialog
          open={isOpen}
          onClose={() => settleCurrent(false)}
          size="sm"
          role="alertdialog"
          theme={activeTheme}
          title={request.options.title ?? (isDanger ? '确认操作' : '提示')}
          showCloseButton={false}
          className={`ui-confirm-dialog ${isDanger ? 'ui-confirm-dialog--danger' : ''}`.trim()}
          footer={
            <div className="ui-confirm-actions">
              {!request.options.hideCancel && (
                <Button
                  ref={cancelBtnRef}
                  variant="secondary"
                  onClick={() => settleCurrent(false)}
                >
                  {request.options.cancelText ?? '取消'}
                </Button>
              )}
              <Button
                ref={confirmBtnRef}
                variant={isDanger ? 'danger' : 'primary'}
                onClick={() => settleCurrent(true)}
              >
                {request.options.confirmText ?? '确定'}
              </Button>
            </div>
          }
        >
          <div className="ui-confirm-message">{request.options.message}</div>
        </Dialog>
      )}
      {request?.kind === 'prompt' && (
        <Dialog
          open={isOpen}
          onClose={() => settleCurrent(false)}
          size="sm"
          theme={activeTheme}
          title={request.options.title ?? '请输入'}
          showCloseButton={false}
          className="ui-confirm-dialog ui-prompt-dialog"
        >
          <form className="ui-confirm-form" onSubmit={handlePromptSubmit}>
            {request.options.message !== undefined && (
              <div className="ui-confirm-message">{request.options.message}</div>
            )}
            <div className="ui-confirm-field">
              {request.options.label && (
                <label htmlFor={inputId} className="ui-confirm-label">
                  {request.options.label}
                </label>
              )}
              <input
                ref={inputRef}
                id={inputId}
                type={request.options.inputType ?? 'text'}
                className="ui-confirm-input"
                value={promptValue}
                placeholder={request.options.placeholder}
                onChange={e => {
                  setPromptValue(e.target.value)
                  if (promptError) setPromptError(null)
                }}
              />
              {promptError && (
                <p className="ui-confirm-error" role="alert">
                  {promptError}
                </p>
              )}
            </div>
            <div className="ui-confirm-actions">
              <Button variant="secondary" onClick={() => settleCurrent(false)}>
                {request.options.cancelText ?? '取消'}
              </Button>
              <Button type="submit" variant="primary">
                {request.options.confirmText ?? '确定'}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </ConfirmContext.Provider>
  )
}

const fallbackConfirm: ConfirmContextValue['confirm'] = async () => false
const fallbackPrompt: ConfirmContextValue['prompt'] = async () => null
const fallbackAlert: ConfirmContextValue['alert'] = async () => undefined

export function useConfirm(): ConfirmContextValue['confirm'] {
  const ctx = useContext(ConfirmContext)
  return ctx ? ctx.confirm : fallbackConfirm
}

export function usePrompt(): ConfirmContextValue['prompt'] {
  const ctx = useContext(ConfirmContext)
  return ctx ? ctx.prompt : fallbackPrompt
}

export function useAlert(): ConfirmContextValue['alert'] {
  const ctx = useContext(ConfirmContext)
  return ctx ? ctx.alert : fallbackAlert
}

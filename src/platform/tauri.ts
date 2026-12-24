export interface TauriEvent<T = unknown> {
  event: string
  id?: number
  payload: T
}

export type TauriUnlistenFn = () => void

export interface TauriWindowHandle {
  label?: string
  show?: () => Promise<void>
  hide?: () => Promise<void>
  close?: () => Promise<void>
  setFocus?: () => Promise<void>
  minimize?: () => Promise<void>
  maximize?: () => Promise<void>
  unmaximize?: () => Promise<void>
  isMaximized?: () => Promise<boolean>
  toggleMaximize?: () => Promise<void>
  startDragging?: () => Promise<void>
  outerPosition?: () => Promise<{ x: number; y: number }>
  outerSize?: () => Promise<{ width: number; height: number }>
}

export interface TauriGlobal {
  core?: {
    invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>
  }
  event?: {
    listen<T = unknown>(event: string, handler: (event: TauriEvent<T>) => void): Promise<TauriUnlistenFn>
    once?<T = unknown>(event: string, handler: (event: TauriEvent<T>) => void): Promise<TauriUnlistenFn>
    emit?(event: string, payload?: unknown): Promise<void>
  }
  window?: {
    getCurrentWindow?(): TauriWindowHandle
  }
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal
  }
}

const getTauriGlobal = (): TauriGlobal | undefined => {
  if (typeof window === 'undefined') return undefined
  return window.__TAURI__
}

export const isTauri = (): boolean => {
  const tauri = getTauriGlobal()
  return Boolean(tauri?.core && typeof tauri.core.invoke === 'function')
}

export const invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  const tauri = getTauriGlobal()
  if (!tauri?.core || typeof tauri.core.invoke !== 'function') {
    return Promise.reject(new Error(`Tauri bridge unavailable when invoking "${cmd}"`))
  }
  return tauri.core.invoke<T>(cmd, args)
}

export const listen = <T = unknown>(event: string, handler: (payload: T) => void): Promise<TauriUnlistenFn> => {
  const tauri = getTauriGlobal()
  if (!tauri?.event || typeof tauri.event.listen !== 'function') {
    return Promise.resolve(() => undefined)
  }
  return tauri.event.listen<T>(event, (tauriEvent) => {
    handler(tauriEvent ? tauriEvent.payload : (undefined as unknown as T))
  })
}

export const emit = (event: string, payload?: unknown): Promise<void> => {
  const tauri = getTauriGlobal()
  if (!tauri?.event || typeof tauri.event.emit !== 'function') {
    return Promise.resolve()
  }
  return tauri.event.emit(event, payload)
}

export const getCurrentWindow = (): TauriWindowHandle | undefined => {
  const tauri = getTauriGlobal()
  return tauri?.window?.getCurrentWindow?.()
}

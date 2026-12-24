import { getBootstrapSnapshot } from '@/utils/bootstrap'
import { getCurrentWindow, invoke, isTauri } from './tauri'

const INTERACTIVE_SELECTOR = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  'option',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[role="button"]',
  '.el-button',
  '.el-input',
  '.el-select',
  '.el-dropdown',
  '.el-switch',
  '.el-checkbox',
  '.el-radio',
].join(', ')

const resolveElement = (target: EventTarget | null): Element | null => {
  if (!target) return null
  if (typeof Element !== 'undefined' && target instanceof Element) return target
  if (typeof Node !== 'undefined' && target instanceof Node) return target.parentElement
  return null
}

/**
 * Checks whether a pointer target lies inside a CSS `--app-region: drag` area
 * and is not overridden by `--app-region: no-drag` or an interactive control.
 */
export const isWindowDragTarget = (target: EventTarget | null): boolean => {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false
  }
  const element = resolveElement(target)
  if (!element) return false

  const appRegion = window.getComputedStyle(element).getPropertyValue('--app-region').trim()
  if (appRegion !== 'drag') {
    return false
  }

  return !element.closest(INTERACTIVE_SELECTOR)
}

const detectMacOS = (): boolean => {
  const bootstrapPlatform = getBootstrapSnapshot().platform || ''
  if (/mac|darwin/i.test(bootstrapPlatform)) return true
  if (bootstrapPlatform === 'win32' || bootstrapPlatform === 'linux') return false
  if (typeof navigator !== 'undefined') {
    return /mac/i.test(navigator.platform || navigator.userAgent || '')
  }
  return false
}

const startWindowDragging = (): void => {
  const currentWindow = getCurrentWindow()
  const result =
    typeof currentWindow?.startDragging === 'function'
      ? currentWindow.startDragging()
      : invoke<void>('plugin:window|start_dragging')
  void Promise.resolve(result).catch(() => undefined)
}

const toggleWindowMaximize = (): void => {
  void invoke<void>('plugin:window|internal_toggle_maximize').catch(() => undefined)
}

let defaultCleanup: (() => void) | null = null

export interface InitWindowDragOptions {
  isMacOS?: boolean
  doc?: Document
}

/**
 * Enables native Tauri window dragging and double-click maximize for elements
 * inheriting `--app-region: drag`, matching Electron's `-webkit-app-region`.
 */
export const initWindowDrag = (options: InitWindowDragOptions = {}): (() => void) => {
  if (typeof document === 'undefined' && !options.doc) {
    return () => undefined
  }
  const targetDoc = options.doc ?? document
  const isDefaultDoc = !options.doc
  if (isDefaultDoc && defaultCleanup) {
    return defaultCleanup
  }

  const isMacOS = options.isMacOS ?? detectMacOS()
  let initialX = 0
  let initialY = 0
  let pendingMaximize = false

  const onMouseDown = (event: MouseEvent): void => {
    if (!isTauri() || event.button !== 0 || (event.detail !== 1 && event.detail !== 2)) {
      pendingMaximize = false
      return
    }
    if (!isWindowDragTarget(event.target)) {
      pendingMaximize = false
      return
    }
    if (isMacOS && event.detail === 2) {
      initialX = event.clientX
      initialY = event.clientY
      pendingMaximize = true
      return
    }

    pendingMaximize = false
    event.preventDefault()
    if (event.detail === 2) {
      toggleWindowMaximize()
    } else {
      startWindowDragging()
    }
  }

  const onMouseUp = (event: MouseEvent): void => {
    const shouldCheck = pendingMaximize
    pendingMaximize = false
    if (!shouldCheck || !isTauri() || event.button !== 0 || event.detail !== 2) {
      return
    }
    if (event.clientX === initialX && event.clientY === initialY && isWindowDragTarget(event.target)) {
      toggleWindowMaximize()
    }
  }

  targetDoc.addEventListener('mousedown', onMouseDown)
  if (isMacOS) {
    targetDoc.addEventListener('mouseup', onMouseUp)
  }

  const cleanup = (): void => {
    targetDoc.removeEventListener('mousedown', onMouseDown)
    if (isMacOS) {
      targetDoc.removeEventListener('mouseup', onMouseUp)
    }
    if (isDefaultDoc && defaultCleanup === cleanup) {
      defaultCleanup = null
    }
  }

  if (isDefaultDoc) {
    defaultCleanup = cleanup
  }
  return cleanup
}

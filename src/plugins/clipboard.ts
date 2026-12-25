import type { App } from 'vue'

export interface CopyTextResult {
  text: string
  action: 'copy'
  trigger: HTMLElement | undefined
}

const fallbackCopyText = (text: string, container?: HTMLElement): Promise<CopyTextResult> =>
  new Promise((resolve, reject) => {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.left = '-9999px'
    textarea.style.opacity = '0'

    const parent = container || document.body
    parent.appendChild(textarea)
    const selection = document.getSelection()
    const previousRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null

    textarea.focus()
    textarea.select()
    textarea.setSelectionRange(0, textarea.value.length)

    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch (error) {
      parent.removeChild(textarea)
      reject(error)
      return
    }

    parent.removeChild(textarea)
    if (previousRange && selection) {
      selection.removeAllRanges()
      selection.addRange(previousRange)
    }

    if (ok) {
      resolve({ text, action: 'copy', trigger: container })
    } else {
      reject(new Error('Copy command was unsuccessful'))
    }
  })

export const copyText = async (text: string, container?: HTMLElement): Promise<CopyTextResult> => {
  const value = String(text ?? '')
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(value)
      return { text: value, action: 'copy', trigger: container }
    } catch {
      return fallbackCopyText(value, container)
    }
  }
  return fallbackCopyText(value, container)
}

const ClipboardPlugin = {
  install(app: App) {
    app.config.globalProperties.$copyText = copyText
  },
}

export default ClipboardPlugin

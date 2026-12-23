import { invoke } from './tauri'

export interface DialogFilter {
  name: string
  extensions: string[]
}

export interface OpenFileDialogOptions {
  title?: string
  defaultPath?: string
  multiple?: boolean
  directory?: boolean
  filters?: DialogFilter[]
}

export interface SaveFileDialogOptions {
  title?: string
  defaultPath?: string
  filters?: DialogFilter[]
}

export interface DialogOpenResult {
  canceled: boolean
  filePaths: string[]
}

export interface DialogSaveResult {
  canceled: boolean
  filePath?: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

export const openFileDialog = async (options: OpenFileDialogOptions = {}): Promise<string | string[] | null> => {
  const result = await invoke<DialogOpenResult | string | string[] | null>('dialog_open_file', { options })
  if (result === null || result === undefined || typeof result === 'string' || Array.isArray(result)) {
    return result ?? null
  }
  if (isRecord(result)) {
    if (result.canceled) return null
    const filePaths = Array.isArray(result.filePaths)
      ? result.filePaths.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : []
    if (filePaths.length === 0) return null
    return options.multiple ? filePaths : filePaths[0]
  }
  return null
}

export const saveFileDialog = async (options: SaveFileDialogOptions = {}): Promise<string | null> => {
  const result = await invoke<DialogSaveResult | string | null>('dialog_save_file', { options })
  if (result === null || result === undefined || typeof result === 'string') {
    return result ?? null
  }
  if (isRecord(result)) {
    if (result.canceled) return null
    return typeof result.filePath === 'string' && result.filePath.length > 0 ? result.filePath : null
  }
  return null
}

export const readTextFile = (path: string): Promise<string> => invoke<string>('fs_read_text_file', { path })

export const readBinaryFileBase64 = (path: string): Promise<string> => invoke<string>('fs_read_binary_file', { path })

export const writeTextFile = (path: string, content: string): Promise<void> =>
  invoke<void>('fs_write_text_file', { path, content })

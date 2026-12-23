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

export const openFileDialog = (options: OpenFileDialogOptions = {}): Promise<string | string[] | null> =>
  invoke<string | string[] | null>('dialog_open_file', { options })

export const saveFileDialog = (options: SaveFileDialogOptions = {}): Promise<string | null> =>
  invoke<string | null>('dialog_save_file', { options })

export const readTextFile = (path: string): Promise<string> => invoke<string>('fs_read_text_file', { path })

export const readBinaryFileBase64 = (path: string): Promise<string> => invoke<string>('fs_read_binary_file', { path })

export const writeTextFile = (path: string, content: string): Promise<void> =>
  invoke<void>('fs_write_text_file', { path, content })

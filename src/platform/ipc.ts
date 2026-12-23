import { invoke, isTauri, listen, type TauriUnlistenFn } from './tauri'

export interface DbProgressPayload {
  id: number
  progress: number
}

export interface AppBootstrap {
  sharedData: Record<string, unknown>
  store: Record<string, unknown>
  platform: string
  arch: string
  version: string
  osDark: boolean
  lowGraphicsMode: boolean
  lowGraphicsDetected: boolean
}

export interface AppSettingPayload {
  settingType: string
  value: unknown
  effective?: boolean
}

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface ExportResult {
  status: 'saved' | 'cancelled' | 'error'
  filePath?: string
  error?: string
}

export interface ExportProgressPayload {
  progress: number
}

export interface ExportErrorPayload {
  error: string
}

export type MenuEventName =
  | 'menu:about'
  | 'menu:preferences'
  | 'menu:clickUpdate'
  | 'menu:newWindow'
  | 'menu:newConnections'
  | 'menu:sendPayload'
  | 'menu:searchContent'

// DB
export const dbReady = (): Promise<void> => invoke<void>('db_ready')

export const dbCall = <T = unknown>(service: string, method: string, args: unknown[]): Promise<T> =>
  invoke<T>('db_call', { service, method, args })

export const dbRebuild = (): Promise<void> => invoke<void>('db_rebuild')

export const onDbProgress = (cb: (payload: DbProgressPayload) => void): Promise<TauriUnlistenFn> =>
  listen<DbProgressPayload>('db:progress', cb)

// App & Store
export const appGetBootstrap = (): Promise<AppBootstrap> => invoke<AppBootstrap>('app_get_bootstrap')

export const storeGet = <T = unknown>(key: string): Promise<T> => invoke<T>('store_get', { key })

export const storeSet = (key: string, value: unknown): Promise<void> => invoke<void>('store_set', { key, value })

export const appBroadcastSetting = (settingType: string, value: unknown, effective?: boolean): Promise<void> =>
  invoke<void>('app_broadcast_setting', { settingType, value, effective })

export const onAppSetting = (cb: (payload: AppSettingPayload) => void): Promise<TauriUnlistenFn> =>
  listen<AppSettingPayload>('app:setting', cb)

export const appGetOsDark = (): Promise<boolean> =>
  isTauri() ? invoke<boolean>('app_get_os_dark') : Promise.resolve(false)

export const appRelaunch = (): Promise<void> => invoke<void>('app_relaunch')

export const appOpenExternalUrl = (url: string): Promise<void> => invoke<void>('app_open_external_url', { url })

// Window
export const windowOpenConnection = (connectionId: string): Promise<void> =>
  invoke<void>('window_open_connection', { connectionId })

export const windowGetBounds = (): Promise<WindowBounds> => invoke<WindowBounds>('window_get_bounds')

// Export
export const exportConnectionPackage = (filename: string, payload: string): Promise<ExportResult> =>
  invoke<ExportResult>('export_connection_package', { filename, payload })

export const exportTextData = (filename: string, content: string, fileType: string): Promise<ExportResult> =>
  invoke<ExportResult>('export_text_data', { filename, content, fileType })

export const exportStreamData = (filename: string, format: string, connectionId?: string): Promise<void> =>
  invoke<void>('export_stream_data', { filename, format, connectionId })

export const onExportProgress = (cb: (payload: ExportProgressPayload) => void): Promise<TauriUnlistenFn> =>
  listen<ExportProgressPayload>('export:progress', cb)

export const onExportSaved = (cb: (payload?: unknown) => void): Promise<TauriUnlistenFn> =>
  listen<unknown>('export:saved', cb)

export const onExportError = (cb: (payload: ExportErrorPayload) => void): Promise<TauriUnlistenFn> =>
  listen<ExportErrorPayload>('export:error', cb)

// Crypto
export const cryptoEncryptPackage = <T = Record<string, unknown>>(pkg: unknown, passphrase: string): Promise<T> =>
  invoke<T>('crypto_encrypt_package', { pkg, passphrase })

export const cryptoDecryptPackage = <T = Record<string, unknown>>(raw: unknown, passphrase: string): Promise<T> =>
  invoke<T>('crypto_decrypt_package', { raw, passphrase })

// Menu
export const onMenuEvent = (
  eventName: MenuEventName,
  cb: (payload?: unknown) => void,
): Promise<TauriUnlistenFn> => listen<unknown>(eventName, cb)

import path from 'path'
import fs from 'fs-extra'
import { getAppDataPath as getLegacyAppDataPath } from 'appdata-path'

/**
 * Pure Node.js app data path helper retained for database services and Node unit tests.
 * The Tauri runtime manages paths natively in Rust (`src-tauri/src/paths.rs`).
 */
export const getUnifiedAppDataPath = (subDir?: string): string => {
  const runtimeEnv =
    typeof globalThis !== 'undefined' ? (globalThis as { process?: NodeJS.Process }).process?.env : undefined
  const envAppData = runtimeEnv?.APPDATA
  const userDataPath = envAppData ? path.join(envAppData, 'MQTTX') : getLegacyAppDataPath('MQTTX')
  if (subDir) {
    if (subDir === 'MQTTX' && userDataPath.includes('MQTTX')) {
      return userDataPath
    }
    return path.join(userDataPath, subDir)
  }
  return userDataPath
}

export const ensureAppDataDir = (dirPath: string): void => {
  try {
    if (!fs.pathExistsSync(dirPath)) {
      fs.mkdirpSync(dirPath)
    }
  } catch (err) {
    console.error('[AppDataPath] Failed to create app data directory:', err)
  }
}

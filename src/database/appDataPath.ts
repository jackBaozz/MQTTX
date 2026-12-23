import path from 'path'
import fs from 'fs-extra'
import { getAppDataPath as getLegacyAppDataPath } from 'appdata-path'

/**
 * Pure Node.js app data path helper retained for database services and Node unit tests.
 * The Tauri runtime manages paths natively in Rust (`src-tauri/src/paths.rs`).
 */
export const getUnifiedAppDataPath = (subDir?: string): string => {
  const userDataPath = getLegacyAppDataPath('MQTTX')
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

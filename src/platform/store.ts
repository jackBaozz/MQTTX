import { appGetBootstrap, storeSet } from './ipc'
import { isTauri } from './tauri'

const LOCAL_STORAGE_KEY = 'mqttx_platform_store'
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const cloneValue = <T>(value: T): T => {
  if (value === undefined) return value
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return value
  }
}

const splitKey = (key: string): string[] => key.split('.').filter((part) => part.length > 0)

const readFromLocalStorage = (): Record<string, unknown> => {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const writeToLocalStorage = (data: Record<string, unknown>): void => {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data))
  } catch {
    // Ignore storage quota or serialization errors in browser fallback mode.
  }
}

const getByPath = (target: Record<string, unknown>, key: string): unknown => {
  const parts = splitKey(key)
  if (parts.length === 0) return undefined
  let current: unknown = target
  for (const part of parts) {
    if (FORBIDDEN_SEGMENTS.has(part) || !isPlainObject(current) || !(part in current)) {
      return undefined
    }
    current = current[part]
  }
  return current
}

const setByPath = (target: Record<string, unknown>, key: string, value: unknown): boolean => {
  const parts = splitKey(key)
  if (parts.length === 0) return false
  let current: Record<string, unknown> = target
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]
    if (FORBIDDEN_SEGMENTS.has(part)) return false
    const next = current[part]
    if (!isPlainObject(next)) {
      const created: Record<string, unknown> = {}
      current[part] = created
      current = created
    } else {
      current = next
    }
  }
  const leaf = parts[parts.length - 1]
  if (FORBIDDEN_SEGMENTS.has(leaf)) return false
  if (value === undefined) {
    delete current[leaf]
  } else {
    current[leaf] = cloneValue(value)
  }
  return true
}

let memoryStore: Record<string, unknown> = isTauri() ? {} : readFromLocalStorage()

export const initPlatformStore = async (snapshot?: Record<string, unknown>): Promise<Record<string, unknown>> => {
  if (snapshot !== undefined) {
    memoryStore = isPlainObject(snapshot) ? cloneValue(snapshot) : {}
    return memoryStore
  }
  if (isTauri()) {
    const bootstrap = await appGetBootstrap()
    memoryStore = isPlainObject(bootstrap?.store) ? cloneValue(bootstrap.store) : {}
    return memoryStore
  }
  memoryStore = readFromLocalStorage()
  return memoryStore
}

export interface PlatformStore {
  get<T = unknown>(key: string, fallback?: T): T
  set(key: string, value: unknown): void
  readonly store: Record<string, unknown>
}

export const platformStore: PlatformStore = {
  get<T = unknown>(key: string, fallback?: T): T {
    const value = getByPath(memoryStore, key)
    return (value === undefined ? fallback : value) as T
  },

  set(key: string, value: unknown): void {
    if (!setByPath(memoryStore, key, value)) return
    if (isTauri()) {
      void storeSet(key, value).catch((error) => {
        if (process.env.NODE_ENV !== 'production') {
          console.warn(`[platformStore] Failed to persist "${key}":`, error)
        }
      })
      return
    }
    writeToLocalStorage(memoryStore)
  },

  get store(): Record<string, unknown> {
    return memoryStore
  },
}

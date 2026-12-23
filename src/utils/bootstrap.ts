import type { AppBootstrap } from '@/platform/ipc'

const detectOsDarkFallback = (): boolean => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }
  return false
}

const detectPlatformFallback = (): string => {
  if (typeof navigator === 'undefined') return 'browser'
  const platform = navigator.platform || ''
  if (/mac/i.test(platform)) return 'darwin'
  if (/win/i.test(platform)) return 'win32'
  if (/linux/i.test(platform)) return 'linux'
  return platform.toLowerCase() || 'browser'
}

const createDefaultBootstrap = (): AppBootstrap => ({
  sharedData: {},
  store: {},
  platform: detectPlatformFallback(),
  arch: '',
  version: '',
  osDark: detectOsDarkFallback(),
  lowGraphicsMode: false,
  lowGraphicsDetected: false,
})

let cachedBootstrap: AppBootstrap | null = null

export const setBootstrapSnapshot = (snapshot: AppBootstrap): void => {
  cachedBootstrap = {
    ...createDefaultBootstrap(),
    ...snapshot,
    sharedData: snapshot?.sharedData && typeof snapshot.sharedData === 'object' ? snapshot.sharedData : {},
    store: snapshot?.store && typeof snapshot.store === 'object' ? snapshot.store : {},
  }
}

export const getBootstrapSnapshot = (): AppBootstrap => {
  if (!cachedBootstrap) {
    cachedBootstrap = createDefaultBootstrap()
  }
  return cachedBootstrap
}

export const isOsDark = (): boolean => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }
  return getBootstrapSnapshot().osDark
}

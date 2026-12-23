import { appBroadcastSetting } from '@/platform/ipc'
import { isTauri } from '@/platform/tauri'
import { isOsDark } from '@/utils/bootstrap'

/**
 * Theme and language changes are broadcast through the Tauri backend so every open window
 * updates the body class, `documentElement.lang`, and the i18n locale together.
 */
export const applyThemeChange = (theme: string): void => {
  if (isTauri()) {
    void appBroadcastSetting('theme', theme).catch(() => undefined)
    return
  }
  if (typeof document !== 'undefined' && document.body) {
    document.body.className = theme
  }
}

export const applyLangChange = (lang: string): void => {
  if (isTauri()) {
    void appBroadcastSetting('lang', lang).catch(() => undefined)
    return
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = lang
  }
}

/** Theme to use when "follow the operating system theme" is switched on */
export const themeFromOs = (): 'night' | 'light' => (isOsDark() ? 'night' : 'light')

export const ENABLE_HARDWARE_ACCELERATION_SETTING_KEY = 'settings.enableHardwareAcceleration'

interface BooleanSettingStore {
  get: (key: string) => unknown
}

export const getEnableHardwareAccelerationSetting = (store: BooleanSettingStore): boolean => {
  const value = store.get(ENABLE_HARDWARE_ACCELERATION_SETTING_KEY)

  return value === undefined ? true : value === true
}

export const LOW_GRAPHICS_PREFERENCE_SETTING_KEY = 'settings.lowGraphicsPreference'

/** 'auto' follows GPU detection; 'on' / 'off' force the mode. Persisted in electron-store so main reads it before `ready`. */
export const getLowGraphicsPreferenceSetting = (store: BooleanSettingStore): 'auto' | 'on' | 'off' => {
  const value = store.get(LOW_GRAPHICS_PREFERENCE_SETTING_KEY)
  return value === 'on' || value === 'off' ? value : 'auto'
}

export const LANG_PREFERENCE_SETTING_KEY = 'settings.langPreference'

export const SUPPORTED_LANGUAGES = ['zh', 'en', 'ja', 'tr', 'hu', 'ko'] as const
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number]
export type LanguagePreference = 'system' | SupportedLanguage

const isSupportedLanguage = (value: unknown): value is SupportedLanguage =>
  typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value)

export const normalizeLanguagePreference = (value: unknown): LanguagePreference =>
  isSupportedLanguage(value) ? value : 'system'

export const getLanguagePreferenceSetting = (store: BooleanSettingStore): LanguagePreference =>
  normalizeLanguagePreference(store.get(LANG_PREFERENCE_SETTING_KEY))

export const detectSystemLanguage = (locale?: string | null): SupportedLanguage => {
  if (!locale || typeof locale !== 'string') return 'en'
  const primary = locale.trim().toLowerCase().split(/[-_.]/)[0]
  return isSupportedLanguage(primary) ? primary : 'en'
}

export const resolveEffectiveLanguage = (
  preference: LanguagePreference,
  systemLocale?: string | null,
): SupportedLanguage => (preference === 'system' ? detectSystemLanguage(systemLocale) : preference)

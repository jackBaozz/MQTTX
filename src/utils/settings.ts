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

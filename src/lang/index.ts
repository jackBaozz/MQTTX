import zhLocale from 'element-plus/es/locale/lang/zh-cn'
import enLocale from 'element-plus/es/locale/lang/en'
import jaLocale from 'element-plus/es/locale/lang/ja'
import trLocale from 'element-plus/es/locale/lang/tr'
import huLocale from 'element-plus/es/locale/lang/hu'
import koLocale from 'element-plus/es/locale/lang/ko'

import { formati18n } from '@/utils/i18n'

const supportLang: SupportLangModel = ['zh', 'en', 'ja', 'tr', 'hu', 'ko']
const i18nModules: i18nLocaleModel = [
  'connections',
  'settings',
  'common',
  'about',
  'script',
  'log',
  'help',
  'update',
  'viewer',
  'monitor',
  'agent',
  'cloud',
]

const { en, zh, ja, tr, hu, ko } = formati18n(i18nModules, supportLang)

const lang: Record<string, any> = {
  en: { ...en, ...enLocale },
  zh: { ...zh, ...zhLocale },
  ja: { ...ja, ...jaLocale },
  tr: { ...tr, ...trLocale },
  hu: { ...hu, ...huLocale },
  ko: { ...ko, ...koLocale },
}

// Locale changes remain reactive; the static dictionaries do not need observation.
Object.values(lang).forEach((messages) => Object.freeze(messages))
Object.freeze(lang)

export default lang

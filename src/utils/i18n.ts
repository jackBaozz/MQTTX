import connections from '@/lang/connections'
import settings from '@/lang/settings'
import common from '@/lang/common'
import about from '@/lang/about'
import script from '@/lang/script'
import log from '@/lang/log'
import help from '@/lang/help'
import update from '@/lang/update'
import viewer from '@/lang/viewer'
import monitor from '@/lang/monitor'
import agent from '@/lang/agent'
import cloud from '@/lang/cloud'

type FormatLang = {
  [key in Language]?: any
}

const LOCALE_MODULES: Record<i18nLocaleModel[number], any> = {
  connections,
  settings,
  common,
  about,
  script,
  log,
  help,
  update,
  viewer,
  monitor,
  agent,
  cloud,
}

const LANGUAGE_KEYS: Language[] = ['zh', 'en', 'ja', 'tr', 'hu', 'ko']

/** A node whose keys are language codes, for example `{ en: 'Hello', zh: '你好' }` */
const isLanguageMap = (value: any): boolean =>
  Boolean(value) && typeof value === 'object' && LANGUAGE_KEYS.some((lang) => lang in value)

/** Picks the value of every language map in a (possibly nested) locale object */
const buildLocale = (values: any, lang: Language): any => {
  const result: any = {}
  Object.keys(values).forEach((key) => {
    const value = values[key]
    if (isLanguageMap(value)) {
      result[key] = value[lang]
    } else if (value && typeof value === 'object') {
      result[key] = buildLocale(value, lang)
    } else {
      result[key] = value
    }
  })
  return result
}

export const formati18n = (transItems: i18nLocaleModel, langs: SupportLangModel): Record<string, any> => {
  const formatLang: FormatLang = {}
  langs.forEach((lang) => {
    formatLang[lang] = {
      connections: {},
      settings: {},
      common: {},
      about: {},
      script: {},
      log: {},
      help: {},
      update: {},
      viewer: {},
      monitor: {},
      agent: {},
      cloud: {},
    }
  })
  transItems.forEach((item) => {
    const values = LOCALE_MODULES[item]
    langs.forEach((lang) => {
      formatLang[lang][item] = buildLocale(values, lang)
    })
  })
  return formatLang
}

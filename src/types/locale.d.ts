type i18nLocaleModel = [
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
type SupportLangModel = ['zh', 'en', 'ja', 'tr', 'hu', 'ko']

declare module '*.json' {
  const value: any
  export default value
}

declare module '*.txt' {
  const value: string
  export default value
}

declare module '*.md' {
  const value: string
  export default value
}

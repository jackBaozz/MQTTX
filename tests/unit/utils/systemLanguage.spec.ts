import { expect } from 'chai'
import {
  LANG_PREFERENCE_SETTING_KEY,
  detectSystemLanguage,
  getLanguagePreferenceSetting,
  normalizeLanguagePreference,
  resolveEffectiveLanguage,
} from '@/utils/settings'

describe('system language detection and preference', () => {
  it('maps supported BCP-47 and POSIX locales to app languages and falls back to en', () => {
    expect(detectSystemLanguage('zh-CN')).to.equal('zh')
    expect(detectSystemLanguage('zh_Hans_CN')).to.equal('zh')
    expect(detectSystemLanguage('zh-TW')).to.equal('zh')
    expect(detectSystemLanguage('ja-JP')).to.equal('ja')
    expect(detectSystemLanguage('ko-KR')).to.equal('ko')
    expect(detectSystemLanguage('tr-TR')).to.equal('tr')
    expect(detectSystemLanguage('hu-HU')).to.equal('hu')
    expect(detectSystemLanguage('en-US')).to.equal('en')
    expect(detectSystemLanguage('fr-FR')).to.equal('en')
    expect(detectSystemLanguage('de-DE')).to.equal('en')
    expect(detectSystemLanguage('')).to.equal('en')
    expect(detectSystemLanguage(undefined)).to.equal('en')
    expect(detectSystemLanguage(null)).to.equal('en')
  })

  it('normalizes unknown or missing language preferences to system', () => {
    expect(normalizeLanguagePreference(undefined)).to.equal('system')
    expect(normalizeLanguagePreference('')).to.equal('system')
    expect(normalizeLanguagePreference('fr')).to.equal('system')
    expect(normalizeLanguagePreference('system')).to.equal('system')
    expect(normalizeLanguagePreference('zh')).to.equal('zh')
    expect(normalizeLanguagePreference('ja')).to.equal('ja')
  })

  it('reads language preference from store and defaults to system', () => {
    expect(getLanguagePreferenceSetting({ get: () => undefined })).to.equal('system')
    expect(
      getLanguagePreferenceSetting({
        get: (key) => (key === LANG_PREFERENCE_SETTING_KEY ? 'ko' : undefined),
      }),
    ).to.equal('ko')
    expect(
      getLanguagePreferenceSetting({
        get: (key) => (key === LANG_PREFERENCE_SETTING_KEY ? 'invalid' : undefined),
      }),
    ).to.equal('system')
  })

  it('resolves effective language from preference or system locale', () => {
    expect(resolveEffectiveLanguage('system', 'zh-CN')).to.equal('zh')
    expect(resolveEffectiveLanguage('system', 'ja_JP.UTF-8')).to.equal('ja')
    expect(resolveEffectiveLanguage('system', 'es-ES')).to.equal('en')
    expect(resolveEffectiveLanguage('en', 'zh-CN')).to.equal('en')
    expect(resolveEffectiveLanguage('ko', 'en-US')).to.equal('ko')
  })
})

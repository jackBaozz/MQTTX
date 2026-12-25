import { expect } from 'chai'
import { createApp, h, isProxy, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '@/lang'

describe('static locale messages', () => {
  it('keeps all dictionaries outside Vue observation and switches languages live', async () => {
    const i18n = createI18n({ legacy: true, locale: 'en', messages })
    const i18nGlobal = i18n.global as unknown as {
      locale: string
      t: (key: string) => string
    }
    const root = document.createElement('div')
    const app = createApp({
      render: () => h('span', String(i18nGlobal.t('common.cancel'))),
    })
    app.use(i18n)
    app.mount(root)
    try {
      expect(Object.isFrozen(messages)).to.equal(true)
      for (const locale of ['en', 'zh', 'ja', 'tr', 'hu', 'ko']) {
        expect(Object.isFrozen(messages[locale])).to.equal(true)
        expect(isProxy(messages[locale])).to.equal(false)
        expect(isProxy(messages[locale].common)).to.equal(false)
        const dictionary = messages[locale] as { common: { cancel: string }; el: { messagebox: { cancel: string } } }
        i18nGlobal.locale = locale
        await nextTick()
        expect(root.textContent).to.equal(dictionary.common.cancel)
        expect(i18nGlobal.t('el.messagebox.cancel')).to.equal(dictionary.el.messagebox.cancel)
      }
    } finally {
      app.unmount()
    }
  })
})

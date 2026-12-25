<template>
  <el-config-provider :locale="elLocale">
    <div class="app">
      <RouterView />
    </div>
  </el-config-provider>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import Store from 'electron-store'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import en from 'element-plus/es/locale/lang/en'
import ja from 'element-plus/es/locale/lang/ja'
import tr from 'element-plus/es/locale/lang/tr'
import hu from 'element-plus/es/locale/lang/hu'
import ko from 'element-plus/es/locale/lang/ko'

const ELEMENT_LOCALES: Record<Language, typeof en> = {
  zh: zhCn,
  en,
  ja,
  tr,
  hu,
  ko,
}

export default defineComponent({
  name: 'App',
  computed: {
    elLocale(): typeof en {
      const lang = this.$store.getters.currentLang as Language
      return ELEMENT_LOCALES[lang] || en
    },
  },
  created() {
    this.$log.info('MQTTX Desktop App init')
    const settings = new Store()
    const adjusted = ['batchStorageMode', 'batchMaxItems', 'batchMaxBytes'].filter((key) => {
      const saved = settings.get(`settings.${key}`)
      return saved !== undefined && saved !== this.$store.getters[key]
    })
    if (adjusted.length) {
      this.$message.warning(
        this.$t('settings.batchSettingsNormalized', {
          settings: adjusted
            .map((key) => this.$t(`settings.${key}`))
            .join(this.$t('connections.batchSettingsSeparator') as string),
        }) as string,
      )
    }
  },
})
</script>

<style lang="scss">
@import './assets/font/iconfont.css';
@import './assets/scss/base.scss';
@import './assets/scss/theme/dark.scss';
@import './assets/scss/theme/light.scss';
@import './assets/scss/theme/night.scss';
</style>

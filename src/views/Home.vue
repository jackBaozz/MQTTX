<template>
  <DatabaseError v-if="connectDatabaseFailMessage" />
  <div class="home-view" v-else>
    <Leftbar />
    <!-- Keep the iframe attached: removing it would reload the extension on return. -->
    <Cloud v-if="cloudVisited" v-show="$route.name === 'Cloud'" />
    <RouterView v-slot="{ Component }">
      <KeepAlive :include="cachedViews" :max="3">
        <component :is="Component" />
      </KeepAlive>
    </RouterView>
    <Ipc
      @setTheme="setTheme"
      @setLang="setLang"
      @setLangPreference="setLangPreference"
      @setLowGraphicsPreference="setLowGraphicsPreference"
      @setLowGraphicsDetected="setLowGraphicsDetected"
    />
    <Update v-if="updateActive" />
  </div>
</template>

<script lang="ts">
import { defineComponent, defineAsyncComponent } from 'vue'
import { mapGetters, mapActions } from 'vuex'
import { nativeTheme } from '@electron/remote'
import { ipcRenderer } from 'electron'
import Ipc from '@/components/Ipc.vue'
import Leftbar from '@/components/Leftbar.vue'
import DatabaseError from '@/components/DatabaseError.vue'
import { detectSoftwareRenderer, normalizeLowGraphicsPreference, readWebGLRenderer } from '@/utils/lowGraphics'
import { normalizeLanguagePreference } from '@/utils/settings'

export default defineComponent({
  name: 'Home',
  components: {
    Ipc,
    Leftbar,
    Cloud: defineAsyncComponent(() => import('@/views/cloud/index.vue')),
    Update: defineAsyncComponent(() => import('@/views/update/index.vue')),
    DatabaseError,
  },
  data() {
    return {
      updateActive: false,
      cloudVisited: false,
      cachedViews: ['Connections', 'Monitor', 'MessageHistory'],
    }
  },
  computed: {
    ...mapGetters({
      getterTheme: 'currentTheme',
      getterLang: 'currentLang',
      syncOsTheme: 'syncOsTheme',
      connectDatabaseFailMessage: 'connectDatabaseFailMessage',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
  },
  watch: {
    '$route.name': {
      immediate: true,
      handler() {
        this.onRouteChanged()
      },
    },
    lowGraphicsMode: {
      immediate: true,
      handler() {
        this.onLowGraphicsModeChanged()
      },
    },
  },
  created() {
    this.detectLowGraphics()
    this.setTheme(this.getterTheme as Theme, false)
    this.setLang(this.getterLang as Language, false)
    setTimeout(() => {
      this.updateActive = true
    }, 3000)
  },
  methods: {
    ...mapActions({
      actionTheme: 'TOGGLE_THEME',
      actionLang: 'TOGGLE_LANG',
      actionSetLowGraphicsPreference: 'SET_LOW_GRAPHICS_PREFERENCE',
    }),
    onRouteChanged(): void {
      if (this.$route.name === 'Cloud') this.cloudVisited = true
    },
    setTheme(theme: Theme, persist = true): void {
      const { shouldUseDarkColors } = nativeTheme
      let currentTheme = theme
      if (this.syncOsTheme) {
        currentTheme = shouldUseDarkColors ? 'night' : 'light'
      }
      const bodyTag: HTMLBodyElement | null = document.querySelector('body')
      if (!bodyTag) {
        return
      }
      bodyTag.className = currentTheme
      // Startup applies what the store already holds; only menu-driven changes
      // (via Ipc) persist, avoiding two pointless SQLite writes on every launch.
      if (persist) this.actionTheme({ currentTheme })
    },
    setLang(currentLang: Language, persist = true): void {
      document.documentElement.lang = currentLang
      this.$i18n.locale = currentLang
      if (persist && currentLang !== this.getterLang) this.actionLang({ currentLang })
    },
    // Another window changed the language preference; commit only so we do not echo IPC back.
    setLangPreference(preference: string): void {
      this.$store.commit('SET_LANG_PREFERENCE', normalizeLanguagePreference(preference))
    },
    /**
     * Lives on <html>, not <body>: setTheme() rewrites body.className wholesale, so
     * a class there would be dropped on every theme switch. CSS hooks: the
     * `:root[data-low-graphics='true']` blocks in base.scss.
     */
    applyLowGraphicsFlag(): void {
      document.documentElement.dataset.lowGraphics = String(this.lowGraphicsMode)
    },
    // Follows the getter so flipping the setting (this window or another one) takes
    // effect immediately, without a reload or restart.
    onLowGraphicsModeChanged() {
      this.applyLowGraphicsFlag()
    },
    // A preference changed in another window arrives through Ipc. Commit only: the
    // action also broadcasts to main, which would echo back here and loop forever.
    setLowGraphicsPreference(preference: string) {
      this.$store.commit('SET_LOW_GRAPHICS_PREFERENCE', normalizeLowGraphicsPreference(preference))
    },
    // Another window's GPU verdict, relayed by main. Commit only; no IPC back.
    setLowGraphicsDetected(detected: boolean) {
      this.$store.commit('SET_LOW_GRAPHICS_DETECTED', detected === true)
    },
    /**
     * Detects a software GPU from what this window actually renders with (the WebGL
     * renderer string) and reports it to main, which decides for every window.
     * Runs once per window: the renderer does not change while the app is open.
     */
    detectLowGraphics() {
      if (!this.$store.getters.enableHardwareAcceleration) return
      const software = detectSoftwareRenderer(readWebGLRenderer)
      if (software === null) return
      this.$store.commit('SET_LOW_GRAPHICS_DETECTED', software)
      ipcRenderer.send('setting', 'lowGraphicsDetected', software)
    },
  },
})
</script>

<style lang="scss" scoped>
.home-view {
  height: 100%;
  background-color: var(--color-bg-primary);
  // Shell classes sit on the routed views, which are outside this template.
  :deep(.right-topbar) {
    position: fixed;
    right: 0;
    z-index: 2;
    background: var(--color-bg-glass);
    // No backdrop-filter: the child containers cover this bar with opaque
    // backgrounds, so the blur was invisible while still costing a compositing
    // layer over the scrolling message area (expensive without GPU accel).
    // No transition either: nothing on this bar changes, so it only forced a
    // transition-ready layer.
    border-bottom: 1px solid var(--color-border-default);
  }
  :deep(.rightbar) {
    margin-left: 76px;
    height: 100%;
    background-color: var(--color-bg-primary);
    border-left: 1px solid var(--color-border-rightbar);
  }
  :deep(.right-content) {
    height: 100%;
    background-color: var(--color-bg-primary);
  }
}
</style>

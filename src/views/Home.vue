<template>
  <DatabaseError v-if="connectDatabaseFailMessage" />
  <div class="home-view" v-else>
    <Leftbar />
    <!-- Keep the iframe attached: removing it would reload the extension on return. -->
    <Cloud v-if="cloudVisited" v-show="$route.name === 'Cloud'" />
    <RouterView />
    <Ipc
      @setTheme="setTheme"
      @setLang="setLang"
      @setLowGraphicsPreference="setLowGraphicsPreference"
      @setLowGraphicsDetected="setLowGraphicsDetected"
    />
    <Update v-if="updateActive" />
    <!--
      Lazy like `cloudVisited`: mounting on startup would download and parse the
      whole agent-panel chunk (ai SDK tree, 14 tools, 22 Prism languages) and run
      conversation DB queries before the user ever opens the Agent.
    -->
    <AgentPanel ref="agent" v-if="enableAgent && agentActivated" />
  </div>
</template>

<script lang="ts">
import { Component, Vue, Watch } from 'vue-property-decorator'
import { Getter, Action } from 'vuex-class'
import { nativeTheme } from '@electron/remote'
import { ipcRenderer } from 'electron'
import Ipc from '@/components/Ipc.vue'
import Leftbar from '@/components/Leftbar.vue'
import DatabaseError from '@/components/DatabaseError.vue'
import { agentRouteLocation, isAgentRoute } from '@/utils/ai/agent/agentRoute'
import type AgentPanel from '@/components/agent/AgentPanel.vue'
import { detectSoftwareRenderer, normalizeLowGraphicsPreference, readWebGLRenderer } from '@/utils/lowGraphics'
import type { LowGraphicsPreference } from '@/utils/lowGraphics'

@Component({
  components: {
    Ipc,
    Leftbar,
    Cloud: () => import('@/views/cloud/index.vue'),
    Update: () => import('@/views/update/index.vue'),
    DatabaseError,
    AgentPanel: () => import(/* webpackChunkName: "agent-panel" */ '@/components/agent/AgentPanel.vue'),
  },
})
export default class Home extends Vue {
  @Getter('currentTheme') private getterTheme!: Theme
  @Getter('currentLang') private getterLang!: Language
  @Getter('syncOsTheme') private syncOsTheme!: boolean
  @Getter('connectDatabaseFailMessage') private connectDatabaseFailMessage!: string
  @Getter('enableAgent') private enableAgent!: boolean
  @Getter('lowGraphicsMode') private lowGraphicsMode!: boolean
  @Action('TOGGLE_THEME') private actionTheme!: (payload: { currentTheme: string }) => void
  @Action('TOGGLE_LANG') private actionLang!: (payload: { currentLang: string }) => void
  @Action('SET_LOW_GRAPHICS_PREFERENCE')
  private actionSetLowGraphicsPreference!: (payload: { preference: LowGraphicsPreference }) => void
  private updateActive = false
  private cloudVisited = false
  private agentActivated = false

  @Watch('$route.name', { immediate: true })
  private onRouteChanged(): void {
    if (this.$route.name === 'Cloud') this.cloudVisited = true
    if (isAgentRoute(this.$route.name)) this.agentActivated = true
  }

  private setTheme(theme: Theme, persist = true): void {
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
  }

  private setLang(currentLang: Language, persist = true): void {
    document.documentElement.lang = currentLang
    this.$i18n.locale = currentLang
    if (persist) this.actionLang({ currentLang })
  }

  /**
   * Lives on <html>, not <body>: setTheme() rewrites body.className wholesale, so
   * a class there would be dropped on every theme switch. CSS hooks: the
   * `:root[data-low-graphics='true']` blocks in base.scss.
   */
  private applyLowGraphicsFlag(): void {
    document.documentElement.dataset.lowGraphics = String(this.lowGraphicsMode)
  }

  // Follows the getter so flipping the setting (this window or another one) takes
  // effect immediately, without a reload or restart.
  @Watch('lowGraphicsMode', { immediate: true })
  private onLowGraphicsModeChanged() {
    this.applyLowGraphicsFlag()
  }

  // A preference changed in another window arrives through Ipc.
  // A preference changed in another window arrives through Ipc. Commit only: the
  // action also broadcasts to main, which would echo back here and loop forever.
  private setLowGraphicsPreference(preference: string) {
    this.$store.commit('SET_LOW_GRAPHICS_PREFERENCE', normalizeLowGraphicsPreference(preference))
  }

  // Another window's GPU verdict, relayed by main. Commit only; no IPC back.
  private setLowGraphicsDetected(detected: boolean) {
    this.$store.commit('SET_LOW_GRAPHICS_DETECTED', detected === true)
  }

  /**
   * Detects a software GPU from what this window actually renders with (the WebGL
   * renderer string) and reports it to main, which decides for every window.
   * Runs once per window: the renderer does not change while the app is open.
   */
  private detectLowGraphics() {
    if (!this.$store.getters.enableHardwareAcceleration) return
    const software = detectSoftwareRenderer(readWebGLRenderer)
    if (software === null) return
    this.$store.commit('SET_LOW_GRAPHICS_DETECTED', software)
    ipcRenderer.send('setting', 'lowGraphicsDetected', software)
  }

  private created() {
    this.detectLowGraphics()
    this.setTheme(this.getterTheme, false)
    this.setLang(this.getterLang, false)
    // Cmd/Ctrl+J must work before the lazily mounted AgentPanel exists.
    // Once mounted, the panel owns the shortcut, so this listener hands off.
    document.addEventListener('keydown', this.onGlobalAgentKeydown)
    setTimeout(() => {
      this.updateActive = true
    }, 3000)
  }

  private onGlobalAgentKeydown(event: KeyboardEvent) {
    if (!this.enableAgent || this.agentActivated) return
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'j') return
    if (this.$refs.agent) return // the mounted panel owns the shortcut now
    event.preventDefault()
    this.agentActivated = true
    // AgentPanel is an async chunk, so $refs.agent is not mounted on nextTick yet.
    // Navigating to the Agent route opens it in full mode as soon as the chunk mounts.
    this.$router.push(agentRouteLocation()).catch(() => undefined)
  }

  private beforeDestroy() {
    document.removeEventListener('keydown', this.onGlobalAgentKeydown)
  }
}
</script>

<style lang="scss" scoped>
.home-view {
  height: 100%;
  background-color: var(--color-bg-primary);
  // Shell classes sit on the routed views, which are outside this template.
  ::v-deep .right-topbar {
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
  ::v-deep .rightbar {
    margin-left: 76px;
    height: 100%;
    background-color: var(--color-bg-primary);
    border-left: 1px solid var(--color-border-rightbar);
  }
  ::v-deep .right-content {
    height: 100%;
    background-color: var(--color-bg-primary);
  }
}
</style>

<template>
  <div v-if="false"></div>
</template>

<script lang="ts">
import { Component, Vue } from 'vue-property-decorator'
import { onAppSetting, onMenuEvent, windowOpenConnection } from '@/platform/ipc'
import { isTauri, type TauriUnlistenFn } from '@/platform/tauri'

@Component
export default class Ipc extends Vue {
  private unlistenFns: TauriUnlistenFn[] = []
  private isDestroyed = false

  private registerListener(promise: Promise<TauriUnlistenFn>): void {
    void promise
      .then((unlisten) => {
        if (this.isDestroyed) {
          unlisten()
        } else {
          this.unlistenFns.push(unlisten)
        }
      })
      .catch(() => undefined)
  }

  private bindIpcEvents(): void {
    this.registerListener(
      onAppSetting(({ settingType, value }) => {
        this.handleIpcEvents(settingType, value)
      }),
    )
    this.registerListener(
      onMenuEvent('menu:preferences', () => {
        this.$router.push({ path: '/settings' }).catch(() => undefined)
      }),
    )
    this.registerListener(
      onMenuEvent('menu:about', () => {
        this.$router.push({ path: '/about' }).catch(() => undefined)
      }),
    )
    this.registerListener(
      onMenuEvent('menu:newWindow', () => {
        const { id } = this.$route.params
        if (id && isTauri()) {
          void windowOpenConnection(id).catch(() => undefined)
        }
      }),
    )
    this.registerListener(
      onMenuEvent('menu:newConnections', () => {
        this.$router.push({ path: '/recent_connections/0?oper=create' }).catch(() => undefined)
      }),
    )
  }

  private unbindIpcEvents(): void {
    for (const unlisten of this.unlistenFns) {
      unlisten()
    }
    this.unlistenFns = []
  }

  private handleIpcEvents(event: string, value: unknown): void {
    switch (event) {
      case 'theme':
        this.$emit('setTheme', value)
        break
      case 'lang':
        this.$emit('setLang', value)
        break
      case 'lowGraphics':
        // Broadcast from backend after another window changed the preference.
        this.$emit('setLowGraphicsPreference', value)
        break
      case 'lowGraphicsDetected':
        // Echoed to every window so they share one GPU verdict.
        this.$emit('setLowGraphicsDetected', value)
        break
      default:
        return
    }
  }

  private created(): void {
    this.bindIpcEvents()
  }

  private destroyed(): void {
    this.isDestroyed = true
    this.unbindIpcEvents()
  }
}
</script>

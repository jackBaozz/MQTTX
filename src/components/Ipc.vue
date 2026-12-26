<template>
  <div v-if="false"></div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { ipcRenderer } from 'electron'

export default defineComponent({
  name: 'Ipc',
  emits: ['setTheme', 'setLang', 'setLangPreference', 'setLowGraphicsPreference', 'setLowGraphicsDetected'],
  created(): void {
    this.bindIpcEvents()
  },
  unmounted(): void {
    this.unbindIpcEvents()
  },
  methods: {
    bindIpcEvents(): void {
      ipcRenderer.on('setting', (_event: any, ...args: any[]) => {
        const eventType: any = args[0]
        const value: any = args[1]
        this.handleIcpEvents(eventType, value, args[2])
      })
      ipcRenderer.on('preferences', () => {
        this.$router.push({ path: '/settings' })
      })
      ipcRenderer.on('about', () => {
        this.$router.push({ path: '/about' })
      })
      ipcRenderer.on('newWindow', () => {
        const { id } = this.$route.params
        if (id) {
          ipcRenderer.send('newWindow', id)
        }
      })
      ipcRenderer.on('newConnections', () => {
        this.$router.push({ path: '/recent_connections/0', query: { oper: 'create' } })
      })
    },
    unbindIpcEvents(): void {
      ipcRenderer.removeAllListeners('setting')
      ipcRenderer.removeAllListeners('preferences')
      ipcRenderer.removeAllListeners('about')
      ipcRenderer.removeAllListeners('newWindow')
      ipcRenderer.removeAllListeners('newConnections')
    },
    handleIcpEvents(event: string, value: any, extra?: any): void {
      switch (event) {
        case 'theme':
          this.$emit('setTheme', value)
          break
        case 'lang':
          this.$emit('setLang', value)
          if (extra !== undefined) this.$emit('setLangPreference', extra)
          break
        case 'lowGraphics':
          // Broadcast from main after another window changed the preference.
          this.$emit('setLowGraphicsPreference', value)
          break
        case 'lowGraphicsDetected':
          // Echoed to every window so they share one GPU verdict (the first to
          // report wins in main; the rest adopt it).
          this.$emit('setLowGraphicsDetected', value)
          break
        default:
          return
      }
    },
  },
})
</script>

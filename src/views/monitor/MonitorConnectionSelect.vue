<template>
  <div class="monitor-conn-select" :style="{ width }">
    <div class="select-row">
      <el-select
        v-model="selectedValue"
        class="conn-dropdown"
        size="small"
        :disabled="disabled"
        :placeholder="$t('monitor.selectConnectionFirst')"
        popper-class="connection-select__popper monitor-conn-popper"
      >
        <el-option
          v-for="conn in connections"
          :key="conn.id"
          :label="`${conn.name}@${conn.host}:${conn.port}`"
          :value="conn.id"
        >
          <span class="opt-label">{{ conn.name }}@{{ conn.host }}:{{ conn.port }}</span>
          <span class="opt-status">
            <el-tag size="small" :type="badgeTypeOf(conn.id || '')">
              {{ badgeLabelOf(conn.id || '') }}
            </el-tag>
          </span>
        </el-option>
      </el-select>
      <el-button
        size="small"
        icon="el-icon-connection"
        :loading="testingOne"
        :disabled="disabled || !selectedValue"
        @click="handleTestSelected"
      >
        {{ $t('monitor.testConnection') }}
      </el-button>
      <el-button
        v-if="showTestAll"
        size="small"
        icon="el-icon-refresh"
        :loading="testingAll"
        :disabled="disabled || connections.length === 0"
        @click="handleTestAll"
      >
        {{ $t('monitor.testAllConnections') }}
      </el-button>
    </div>
    <div v-if="showStatusHint && selectedValue" :class="['status-hint', statusHintClass]">
      <el-icon :class="statusHintIcon"><component :is="statusHintIcon" /></el-icon>
      <span>{{ statusHintText }}</span>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import { ipcRenderer } from 'electron'
import useServices from '@/database/useServices'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'

interface ConnectionProbeResult {
  ok: boolean
  durationMs: number
  error?: string
}

export default defineComponent({
  name: 'MonitorConnectionSelect',
  props: {
    modelValue: {
      type: String,
      default: '',
    },
    width: {
      type: String,
      default: '100%',
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    showTestAll: {
      type: Boolean,
      default: false,
    },
    showStatusHint: {
      type: Boolean,
      default: false,
    },
    trustedConnectionId: {
      type: String,
      default: '',
    },
  },
  emits: ['update:modelValue', 'change', 'verified-change'],
  data() {
    return {
      connections: [] as ConnectionModel[],
      selectedValue: this.modelValue,
      probeResults: {} as Record<string, ConnectionProbeResult>,
      testingOne: false,
      testingAll: false,
    }
  },
  computed: {
    ...mapGetters(['activeConnection']),
    statusHintClass(): string {
      if (this.isConnected(this.selectedValue)) return 'is-ok'
      const probe = this.probeResults[this.selectedValue]
      if (!probe) return 'is-warn'
      return probe.ok ? 'is-ok' : 'is-err'
    },
    statusHintIcon(): string {
      if (this.isConnected(this.selectedValue)) return 'el-icon-circle-check'
      const probe = this.probeResults[this.selectedValue]
      if (!probe) return 'el-icon-warning-outline'
      return probe.ok ? 'el-icon-circle-check' : 'el-icon-circle-close'
    },
    statusHintText(): string {
      if (this.isConnected(this.selectedValue)) {
        return `${this.$t('monitor.connConnected')} (${this.$t('monitor.connVerified')})`
      }
      const probe = this.probeResults[this.selectedValue]
      if (!probe) {
        return this.$t('monitor.connUntested') as string
      }
      if (probe.ok) {
        return `${this.$t('monitor.connConnectable', { ms: probe.durationMs })} (${this.$t('monitor.connVerified')})`
      }
      return `${this.$t('monitor.connFailed')}${probe.error ? `: ${probe.error}` : ''}`
    },
  },
  watch: {
    modelValue(newVal: string) {
      this.selectedValue = newVal
      this.emitVerified()
    },
    selectedValue(newVal: string) {
      this.$emit('update:modelValue', newVal)
      this.$emit('change', newVal)
      this.emitVerified()
    },
    activeConnection: {
      deep: true,
      handler() {
        this.emitVerified()
      },
    },
    trustedConnectionId() {
      this.emitVerified()
    },
  },
  async created() {
    await this.loadConnections()
  },
  methods: {
    async refresh() {
      await this.loadConnections()
    },
    isConnected(connectionId: string): boolean {
      if (!connectionId) return false
      if (this.trustedConnectionId && connectionId === this.trustedConnectionId) return true
      return isConnectionConnected(this.activeConnection as ActiveConnection, connectionId)
    },
    isVerified(connectionId: string): boolean {
      if (!connectionId) return false
      if (this.isConnected(connectionId)) return true
      const probe = this.probeResults[connectionId]
      return Boolean(probe && probe.ok)
    },
    emitVerified() {
      this.$emit('verified-change', this.isVerified(this.selectedValue))
    },
    badgeTypeOf(connectionId: string): string {
      if (this.isConnected(connectionId)) return 'success'
      const probe = this.probeResults[connectionId]
      if (!probe) return 'info'
      return probe.ok ? 'success' : 'danger'
    },
    badgeLabelOf(connectionId: string): string {
      if (this.isConnected(connectionId)) {
        return this.$t('monitor.connConnected') as string
      }
      const probe = this.probeResults[connectionId]
      if (!probe) return this.$t('monitor.connUntested') as string
      if (probe.ok) {
        return this.$t('monitor.connConnectable', { ms: probe.durationMs }) as string
      }
      return this.$t('monitor.connFailed') as string
    },
    async loadConnections() {
      const { connectionService } = useServices()
      try {
        this.connections = (await connectionService.getAll()) ?? []
        if (this.connections.length > 0 && !this.selectedValue) {
          const connected = this.connections.find((conn) => conn.id && this.isConnected(conn.id))
          if (connected?.id) {
            this.selectedValue = connected.id
          } else {
            const latestId = await connectionService.getLeatestId()
            this.selectedValue = latestId || this.connections[0].id || ''
          }
        }
        this.emitVerified()
      } catch (error) {
        this.$log.error(`MonitorConnectionSelect: load connections failed: ${error}`)
      }
    },
    async handleTestSelected() {
      if (!this.selectedValue) return
      this.testingOne = true
      try {
        const result: ConnectionProbeResult = await ipcRenderer.invoke('monitor:testConnection', this.selectedValue)
        this.probeResults[this.selectedValue] = result
        if (result.ok) {
          this.$message.success(this.$t('monitor.connConnectable', { ms: result.durationMs }) as string)
        } else {
          this.$message.error(`${this.$t('monitor.connFailed')}: ${result.error || ''}`)
        }
        this.emitVerified()
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        this.probeResults[this.selectedValue] = { ok: false, durationMs: 0, error: message }
        this.$message.error(message)
        this.emitVerified()
      } finally {
        this.testingOne = false
      }
    },
    async handleTestAll() {
      const ids = this.connections.map((c) => c.id).filter((id): id is string => Boolean(id))
      if (!ids.length) return
      this.testingAll = true
      try {
        const results: Record<string, ConnectionProbeResult> = await ipcRenderer.invoke('monitor:testConnections', ids)
        this.probeResults = { ...this.probeResults, ...results }
        this.emitVerified()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.testingAll = false
      }
    },
  },
})
</script>

<style lang="scss" scoped>
.monitor-conn-select {
  -webkit-app-region: no-drag;
  .select-row {
    display: flex;
    align-items: center;
    gap: 8px;
    .conn-dropdown {
      flex: 1;
      min-width: 140px;
    }
    .el-button + .el-button {
      margin-left: 0;
    }
  }
  .status-hint {
    margin-top: 4px;
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    line-height: 1.3;
    &.is-ok {
      color: var(--color-main-green);
    }
    &.is-warn {
      color: var(--monitor-warn, #e6a23c);
    }
    &.is-err {
      color: var(--color-minor-red);
    }
  }
}
.opt-label {
  float: left;
}
.opt-status {
  float: right;
  margin-left: 16px;
}
</style>

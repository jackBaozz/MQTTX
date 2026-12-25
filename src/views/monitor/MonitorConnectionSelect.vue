<template>
  <div class="monitor-conn-select" :style="{ width }">
    <div class="select-row">
      <el-select
        v-model="modelValue"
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
            <el-tag size="mini" :type="badgeTypeOf(conn.id)">
              {{ badgeLabelOf(conn.id) }}
            </el-tag>
          </span>
        </el-option>
      </el-select>
      <el-button
        size="small"
        icon="el-icon-connection"
        :loading="testingOne"
        :disabled="disabled || !modelValue"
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
    <div v-if="showStatusHint && modelValue" :class="['status-hint', statusHintClass]">
      <i :class="statusHintIcon"></i>
      <span>{{ statusHintText }}</span>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import { ipcRenderer } from 'electron'
import useServices from '@/database/useServices'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'

interface ConnectionProbeResult {
  ok: boolean
  durationMs: number
  error?: string
}

@Component
export default class MonitorConnectionSelect extends Vue {
  @Prop({ type: String, default: '' }) readonly value!: string
  @Prop({ default: '100%' }) private width!: string
  @Prop({ type: Boolean, default: false }) private disabled!: boolean
  @Prop({ type: Boolean, default: false }) private showTestAll!: boolean
  @Prop({ type: Boolean, default: false }) private showStatusHint!: boolean
  @Prop({ type: String, default: '' }) private trustedConnectionId!: string
  @Getter('activeConnection') private activeConnection!: ActiveConnection

  private connections: ConnectionModel[] = []
  private modelValue = this.value
  private probeResults: Record<string, ConnectionProbeResult> = {}
  private testingOne = false
  private testingAll = false

  @Watch('value')
  private onValueChange(newVal: string) {
    this.modelValue = newVal
    this.emitVerified()
  }

  @Watch('modelValue')
  private onModelValueChange(newVal: string) {
    this.$emit('input', newVal)
    this.$emit('change', newVal)
    this.emitVerified()
  }

  @Watch('activeConnection', { deep: true })
  private onActiveConnectionChange() {
    this.emitVerified()
  }

  @Watch('trustedConnectionId')
  private onTrustedConnectionIdChange() {
    this.emitVerified()
  }

  public async refresh() {
    await this.loadConnections()
  }

  private isConnected(connectionId: string): boolean {
    if (!connectionId) return false
    if (this.trustedConnectionId && connectionId === this.trustedConnectionId) return true
    return isConnectionConnected(this.activeConnection, connectionId)
  }

  private isVerified(connectionId: string): boolean {
    if (!connectionId) return false
    if (this.isConnected(connectionId)) return true
    const probe = this.probeResults[connectionId]
    return Boolean(probe && probe.ok)
  }

  private emitVerified() {
    this.$emit('verified-change', this.isVerified(this.modelValue))
  }

  private badgeTypeOf(connectionId: string): string {
    if (this.isConnected(connectionId)) return 'success'
    const probe = this.probeResults[connectionId]
    if (!probe) return 'info'
    return probe.ok ? 'success' : 'danger'
  }

  private badgeLabelOf(connectionId: string): string {
    if (this.isConnected(connectionId)) {
      return this.$t('monitor.connConnected') as string
    }
    const probe = this.probeResults[connectionId]
    if (!probe) return this.$t('monitor.connUntested') as string
    if (probe.ok) {
      return this.$t('monitor.connConnectable', { ms: probe.durationMs }) as string
    }
    return this.$t('monitor.connFailed') as string
  }

  private get statusHintClass(): string {
    if (this.isConnected(this.modelValue)) return 'is-ok'
    const probe = this.probeResults[this.modelValue]
    if (!probe) return 'is-warn'
    return probe.ok ? 'is-ok' : 'is-err'
  }

  private get statusHintIcon(): string {
    if (this.isConnected(this.modelValue)) return 'el-icon-circle-check'
    const probe = this.probeResults[this.modelValue]
    if (!probe) return 'el-icon-warning-outline'
    return probe.ok ? 'el-icon-circle-check' : 'el-icon-circle-close'
  }

  private get statusHintText(): string {
    if (this.isConnected(this.modelValue)) {
      return `${this.$t('monitor.connConnected')} (${this.$t('monitor.connVerified')})`
    }
    const probe = this.probeResults[this.modelValue]
    if (!probe) {
      return this.$t('monitor.connUntested') as string
    }
    if (probe.ok) {
      return `${this.$t('monitor.connConnectable', { ms: probe.durationMs })} (${this.$t('monitor.connVerified')})`
    }
    return `${this.$t('monitor.connFailed')}${probe.error ? `: ${probe.error}` : ''}`
  }

  private async loadConnections() {
    const { connectionService } = useServices()
    try {
      this.connections = (await connectionService.getAll()) ?? []
      if (this.connections.length > 0 && !this.modelValue) {
        const connected = this.connections.find((conn) => conn.id && this.isConnected(conn.id))
        if (connected?.id) {
          this.modelValue = connected.id
        } else {
          const latestId = await connectionService.getLeatestId()
          this.modelValue = latestId || this.connections[0].id || ''
        }
      }
      this.emitVerified()
    } catch (error) {
      this.$log.error(`MonitorConnectionSelect: load connections failed: ${error}`)
    }
  }

  private async handleTestSelected() {
    if (!this.modelValue) return
    this.testingOne = true
    try {
      const result: ConnectionProbeResult = await ipcRenderer.invoke('monitor:testConnection', this.modelValue)
      this.$set(this.probeResults, this.modelValue, result)
      if (result.ok) {
        this.$message.success(this.$t('monitor.connConnectable', { ms: result.durationMs }) as string)
      } else {
        this.$message.error(`${this.$t('monitor.connFailed')}: ${result.error || ''}`)
      }
      this.emitVerified()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.$set(this.probeResults, this.modelValue, { ok: false, durationMs: 0, error: message })
      this.$message.error(message)
      this.emitVerified()
    } finally {
      this.testingOne = false
    }
  }

  private async handleTestAll() {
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
  }

  private async created() {
    await this.loadConnections()
  }
}
</script>

<style lang="scss" scoped>
.monitor-conn-select {
  -webkit-app-region: no-drag;
  .select-row {
    display: flex;
    align-items: center;
    gap: 6px;
    .conn-dropdown {
      flex: 1;
      min-width: 140px;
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

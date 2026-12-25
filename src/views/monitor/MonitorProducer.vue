<template>
  <div class="monitor-producer">
    <div class="producer-toolbar">
      <el-alert type="info" :title="$t('monitor.platformNote')" show-icon :closable="false" class="platform-alert" />
      <el-button type="primary" size="small" icon="el-icon-plus" @click="openCreateDialog">
        {{ $t('monitor.newTask') }}
      </el-button>
    </div>

    <el-alert
      v-for="item in taskErrors"
      :key="`err-${item.id}`"
      type="error"
      :title="`${item.name}: ${item.error}`"
      show-icon
      :closable="false"
      class="task-error-alert"
    />

    <div v-if="tasks.length === 0" class="producer-empty">
      <i class="iconfont icon-server empty-icon"></i>
      <span>{{ $t('monitor.noTasks') }}</span>
    </div>

    <el-table
      v-else
      ref="producerTable"
      key="producer-tasks-table"
      :data="tasks"
      size="small"
      border
      class="producer-table"
    >
      <el-table-column key="col-status" :label="$t('monitor.colStatus')" width="105" align="center">
        <template slot-scope="{ row }">
          <el-tooltip v-if="runtimeOf(row.id).lastError" :content="runtimeOf(row.id).lastError" placement="top">
            <el-tag size="mini" :type="statusTagType(runtimeOf(row.id).status)">
              {{ statusLabel(runtimeOf(row.id).status) }}
            </el-tag>
          </el-tooltip>
          <el-tag v-else size="mini" :type="statusTagType(runtimeOf(row.id).status)">
            {{ statusLabel(runtimeOf(row.id).status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column key="col-name" :label="$t('monitor.taskName')" min-width="150">
        <template slot-scope="{ row }">
          <span class="task-name-text" :title="row.name">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column key="col-connection" :label="$t('monitor.connection')" min-width="200">
        <template slot-scope="{ row }">
          <el-tooltip
            v-if="row.connectionId"
            placement="top"
            :open-delay="200"
            :content="connectionTooltipOf(row.connectionId)"
          >
            <span
              :class="['copyable-cell', { 'is-missing-conn': isConnectionMissing(row.connectionId) }]"
              @click="copyText(connectionLabelOf(row.connectionId))"
            >
              <span class="copyable-text">{{ connectionLabelOf(row.connectionId) }}</span>
              <i v-if="!isConnectionMissing(row.connectionId)" class="el-icon-document-copy copy-icon"></i>
            </span>
          </el-tooltip>
          <span v-else>—</span>
        </template>
      </el-table-column>
      <el-table-column key="col-encryption" :label="$t('monitor.encryption')" width="105" align="center">
        <template slot-scope="{ row }">
          <el-tag size="mini" :type="row.encryptionEnabled ? 'warning' : 'info'">
            <i v-if="row.encryptionEnabled" class="el-icon-lock"></i>
            {{ row.encryptionEnabled ? $t('monitor.encryptedBadge') : $t('monitor.plaintextBadge') }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column key="col-nodeId" :label="$t('monitor.nodeId')" min-width="150">
        <template slot-scope="{ row }">
          <el-tooltip placement="top" :open-delay="200" :content="`${row.nodeId} (${$t('monitor.clickToCopy')})`">
            <span class="copyable-cell" @click="copyText(row.nodeId)">
              <span class="copyable-text">{{ row.nodeId }}</span>
              <i class="el-icon-document-copy copy-icon"></i>
            </span>
          </el-tooltip>
        </template>
      </el-table-column>
      <el-table-column key="col-topic" :label="$t('monitor.publishTopic')" min-width="210">
        <template slot-scope="{ row }">
          <el-tooltip
            placement="top"
            :open-delay="200"
            :content="`${metricTopicOf(row)} (${$t('monitor.clickToCopy')})`"
          >
            <span class="copyable-cell" @click="copyText(metricTopicOf(row))">
              <span class="copyable-text">{{ metricTopicOf(row) }}</span>
              <i class="el-icon-document-copy copy-icon"></i>
            </span>
          </el-tooltip>
        </template>
      </el-table-column>
      <el-table-column key="col-interval" :label="$t('monitor.intervalSec')" width="112" align="center">
        <template slot-scope="{ row }">{{ row.intervalSec }}s</template>
      </el-table-column>
      <el-table-column key="col-published" :label="$t('monitor.colPublished')" width="82" align="center">
        <template slot-scope="{ row }">{{ runtimeOf(row.id).publishedCount }}</template>
      </el-table-column>
      <el-table-column key="col-actions" :label="$t('monitor.colActions')" width="290" fixed="right">
        <template slot-scope="{ row }">
          <div class="action-buttons">
            <el-button
              v-if="!isRunning(row.id)"
              type="text"
              size="mini"
              :disabled="Boolean(pendingTaskIds[row.id])"
              @click="handleStart(row.id)"
            >
              {{ $t('monitor.start') }}
            </el-button>
            <el-button
              v-else
              type="text"
              size="mini"
              class="danger-btn"
              :disabled="Boolean(pendingTaskIds[row.id])"
              @click="handleStop(row.id)"
            >
              {{ $t('monitor.stop') }}
            </el-button>
            <el-button type="text" size="mini" @click="openLogs(row.id)">
              {{ $t('monitor.viewLogs') }}
            </el-button>
            <el-button type="text" size="mini" @click="openPreview(row.id)">
              {{ $t('monitor.previewPayload') }}
            </el-button>
            <el-button type="text" size="mini" @click="openEditDialog(row)">
              {{ $t('common.edit') }}
            </el-button>
            <el-button type="text" size="mini" class="danger-btn" @click="handleDelete(row)">
              {{ $t('common.delete') }}
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <ProducerTaskDialog
      :visible.sync="dialogVisible"
      :task="editingTask"
      :task-status="editingTaskStatus"
      @saved="loadState"
    />

    <el-dialog
      :title="$t('monitor.previewPayload')"
      :visible.sync="previewVisible"
      width="600px"
      custom-class="monitor-dialog"
      append-to-body
    >
      <div v-if="previewHasEncrypted" class="preview-mode-bar">
        <el-radio-group v-model="previewTab" size="mini" class="preview-tab-group">
          <el-radio-button label="encrypted">{{ $t('monitor.previewEncryptedTab') }}</el-radio-button>
          <el-radio-button label="plaintext">{{ $t('monitor.previewPlaintextTab') }}</el-radio-button>
        </el-radio-group>
      </div>
      <pre v-if="previewText" class="payload-preview">{{ previewText }}</pre>
      <div v-else class="preview-empty">{{ $t('monitor.noPayloadYet') }}</div>
    </el-dialog>

    <el-dialog
      :title="$t('monitor.producerLogsTitle')"
      :visible.sync="logsVisible"
      width="840px"
      custom-class="monitor-dialog"
      append-to-body
    >
      <div class="logs-toolbar">
        <div class="logs-toolbar-left">
          <span class="logs-task-name" :title="logsTaskName">{{ logsTaskName }}</span>
          <el-select v-model="logsLimit" size="mini" class="logs-limit-select" @change="loadProducerLogs(false)">
            <el-option :value="10" :label="$t('monitor.recentN', { count: 10 })" />
            <el-option :value="20" :label="$t('monitor.recentN', { count: 20 })" />
            <el-option :value="50" :label="$t('monitor.recentN', { count: 50 })" />
            <el-option :value="100" :label="$t('monitor.recentN', { count: 100 })" />
          </el-select>
        </div>
        <div class="logs-toolbar-right">
          <el-button size="mini" icon="el-icon-refresh" :loading="logsLoading" @click="loadProducerLogs(false)">
            {{ $t('monitor.refresh') }}
          </el-button>
          <el-button size="mini" icon="el-icon-delete" :disabled="producerLogs.length === 0" @click="handleClearLogs">
            {{ $t('monitor.clearLogs') }}
          </el-button>
        </div>
      </div>

      <div v-if="producerLogs.length === 0" class="preview-empty">{{ $t('monitor.noLogsYet') }}</div>
      <el-table v-else :data="producerLogs" size="mini" border row-key="id" max-height="300" class="logs-table">
        <el-table-column key="log-time" :label="$t('monitor.colTime')" width="86" align="center">
          <template slot-scope="{ row }">{{ formatClock(row.ts) }}</template>
        </el-table-column>
        <el-table-column key="log-kind" :label="$t('monitor.colType')" width="68" align="center">
          <template slot-scope="{ row }">
            <el-tag size="mini" type="info">
              {{ row.kind === 'status' ? $t('monitor.logKindStatus') : $t('monitor.logKindMetrics') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column key="log-result" :label="$t('monitor.colResult')" width="68" align="center">
          <template slot-scope="{ row }">
            <el-tag size="mini" :type="row.status === 'success' ? 'success' : 'danger'">
              {{ row.status === 'success' ? $t('monitor.logStatusSuccess') : $t('monitor.logStatusError') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column key="log-enc" :label="$t('monitor.encryption')" width="78" align="center">
          <template slot-scope="{ row }">
            <el-tag size="mini" :type="row.encrypted ? 'warning' : 'info'">
              {{ row.encrypted ? $t('monitor.encryptedBadge') : $t('monitor.plaintextBadge') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column key="log-size" :label="$t('monitor.colSize')" width="80" align="right">
          <template slot-scope="{ row }">{{ formatBytesSafe(row.bytes) }}</template>
        </el-table-column>
        <el-table-column key="log-summary" :label="$t('monitor.colSummary')" min-width="220">
          <template slot-scope="{ row }">
            <el-tooltip placement="top" :open-delay="200" :content="row.summary">
              <span class="log-summary-text">{{ row.summary }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column key="log-detail" :label="$t('monitor.colActions')" width="68" align="center">
          <template slot-scope="{ row }">
            <el-button type="text" size="mini" @click="toggleLogDetail(row)">
              {{ selectedLogId === row.id ? $t('monitor.hideDetail') : $t('monitor.viewDetail') }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="selectedLog" class="log-detail-panel">
        <div class="log-detail-header">
          <div class="log-detail-meta">
            <span class="detail-title">{{ $t('monitor.logDetailTitle') }}</span>
            <el-tooltip
              placement="top"
              :open-delay="200"
              :content="`${selectedLog.topic} (${$t('monitor.clickToCopy')})`"
            >
              <span class="copyable-cell detail-topic" @click="copyText(selectedLog.topic)">
                <span class="copyable-text">{{ selectedLog.topic }}</span>
                <i class="el-icon-document-copy copy-icon"></i>
              </span>
            </el-tooltip>
            <el-tag size="mini" type="info">QoS {{ selectedLog.qos }}</el-tag>
            <el-tag v-if="selectedLog.retain" size="mini" type="warning">Retain</el-tag>
          </div>
          <div class="log-detail-actions">
            <el-radio-group
              v-if="selectedLog.encrypted && selectedLog.plainPayload"
              v-model="logDetailTab"
              size="mini"
              class="preview-tab-group"
            >
              <el-radio-button label="encrypted">{{ $t('monitor.previewEncryptedTab') }}</el-radio-button>
              <el-radio-button label="plaintext">{{ $t('monitor.previewPlaintextTab') }}</el-radio-button>
            </el-radio-group>
            <el-button type="text" size="mini" :disabled="!selectedLogBody" @click="copyText(selectedLogBody)">
              {{ $t('monitor.copyPayload') }}
            </el-button>
            <el-button type="text" size="mini" @click="selectedLogId = ''">
              {{ $t('monitor.hideDetail') }}
            </el-button>
          </div>
        </div>
        <div v-if="selectedLog.error" class="log-detail-error">{{ selectedLog.error }}</div>
        <pre v-if="selectedLogBody" class="payload-preview detail-payload">{{ selectedLogBody }}</pre>
        <div v-else class="preview-empty">{{ $t('monitor.noPayloadYet') }}</div>
      </div>
    </el-dialog>
  </div>
</template>

<script lang="ts">
import { Component, Vue } from 'vue-property-decorator'
import { clipboard, ipcRenderer } from 'electron'
import useServices from '@/database/useServices'
import { formatBytes } from '@/utils/formatter'
import {
  MonitorRunStatus,
  MonitorStatePayload,
  MonitorUpdateEvent,
  ProducerLogEntry,
  ProducerRuntimeState,
  ProducerTaskConfig,
} from '@/utils/monitorProtocol'
import ProducerTaskDialog from './ProducerTaskDialog.vue'

@Component({
  components: {
    ProducerTaskDialog,
  },
})
export default class MonitorProducer extends Vue {
  private tasks: ProducerTaskConfig[] = []
  private runtimes: Record<string, ProducerRuntimeState> = {}
  private connectionMap: Record<string, ConnectionModel> = {}
  private pendingTaskIds: Record<string, boolean> = {}
  private dialogVisible = false
  private editingTask: ProducerTaskConfig | null = null
  private previewVisible = false
  private previewTaskId = ''
  private previewTab: 'encrypted' | 'plaintext' = 'encrypted'
  private logsVisible = false
  private logsTaskId = ''
  private logsLimit = 10
  private logsLoading = false
  private producerLogs: ProducerLogEntry[] = []
  private selectedLogId = ''
  private logDetailTab: 'encrypted' | 'plaintext' = 'encrypted'

  private get editingTaskStatus(): MonitorRunStatus {
    return this.editingTask ? this.runtimeOf(this.editingTask.id).status : 'stopped'
  }

  private get logsTaskName(): string {
    const task = this.tasks.find((item) => item.id === this.logsTaskId)
    return task ? task.name : this.logsTaskId
  }

  private get selectedLog(): ProducerLogEntry | null {
    if (!this.selectedLogId) return null
    return this.producerLogs.find((item) => item.id === this.selectedLogId) ?? null
  }

  private get selectedLogBody(): string {
    const log = this.selectedLog
    if (!log) return ''
    const raw =
      log.encrypted && log.plainPayload && this.logDetailTab === 'plaintext'
        ? log.plainPayload
        : log.wirePayload || log.plainPayload
    if (!raw) return ''
    try {
      return JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      return raw
    }
  }

  private get taskErrors(): Array<{ id: string; name: string; error: string }> {
    return this.tasks
      .map((task) => ({
        id: task.id,
        name: task.name,
        error: this.runtimeOf(task.id).lastError || '',
      }))
      .filter((item) => Boolean(item.error))
  }

  private get previewTask(): ProducerTaskConfig | undefined {
    return this.tasks.find((task) => task.id === this.previewTaskId)
  }

  private get previewHasEncrypted(): boolean {
    const rt = this.runtimes[this.previewTaskId]
    return Boolean(this.previewTask?.encryptionEnabled && rt?.lastWirePayload)
  }

  private get previewText(): string {
    const rt = this.runtimes[this.previewTaskId]
    if (!rt) return ''
    if (this.previewHasEncrypted && this.previewTab === 'encrypted' && rt.lastWirePayload) {
      try {
        return JSON.stringify(JSON.parse(rt.lastWirePayload), null, 2)
      } catch {
        return rt.lastWirePayload
      }
    }
    return rt.lastPayload ? JSON.stringify(rt.lastPayload, null, 2) : ''
  }

  private connectionLabelOf(connectionId: string): string {
    if (!connectionId) return '—'
    const conn = this.connectionMap[connectionId]
    if (!conn) return this.$t('monitor.connectionMissing') as string
    return `${conn.name}@${conn.host}:${conn.port}`
  }

  private connectionTooltipOf(connectionId: string): string {
    if (!connectionId) return ''
    const conn = this.connectionMap[connectionId]
    if (!conn) return `${this.$t('monitor.connectionMissing')} (${connectionId})`
    return `${conn.name} (${conn.protocol || 'mqtt'}://${conn.host}:${conn.port}) (${this.$t('monitor.clickToCopy')})`
  }

  private isConnectionMissing(connectionId: string): boolean {
    return Boolean(connectionId) && !this.connectionMap[connectionId]
  }

  private metricTopicOf(row: ProducerTaskConfig): string {
    return `${row.topicPrefix}/${row.nodeId}/metrics`
  }

  private async copyText(text: string) {
    if (!text) return
    try {
      clipboard.writeText(text)
      this.$message.success(this.$t('common.copySuccess') as string)
    } catch {
      try {
        await navigator.clipboard.writeText(text)
        this.$message.success(this.$t('common.copySuccess') as string)
      } catch {
        this.$message.error(this.$t('common.copyFailed') as string)
      }
    }
  }

  private runtimeOf(taskId: string): ProducerRuntimeState {
    return (
      this.runtimes[taskId] ?? {
        taskId,
        status: 'stopped',
        publishedCount: 0,
        lastPublishedAt: null,
        lastError: null,
        lastPayload: null,
        lastWirePayload: null,
      }
    )
  }

  private isRunning(taskId: string): boolean {
    const status = this.runtimeOf(taskId).status
    return status === 'running' || status === 'connecting'
  }

  private statusTagType(status: MonitorRunStatus): string {
    if (status === 'running') return 'success'
    if (status === 'connecting') return 'warning'
    if (status === 'error') return 'danger'
    return 'info'
  }

  private statusLabel(status: MonitorRunStatus): string {
    switch (status) {
      case 'running':
        return this.$t('monitor.runRunning') as string
      case 'connecting':
        return this.$t('monitor.runConnecting') as string
      case 'error':
        return this.$t('monitor.runError') as string
      default:
        return this.$t('monitor.runStopped') as string
    }
  }

  private syncTableLayout() {
    this.$nextTick(() => {
      const table = this.$refs.producerTable as { doLayout?: () => void } | undefined
      table?.doLayout?.()
    })
  }

  private async loadConnections() {
    const { connectionService } = useServices()
    try {
      const list = (await connectionService.getAll()) ?? []
      const map: Record<string, ConnectionModel> = {}
      list.forEach((conn) => {
        if (conn.id) map[conn.id] = conn
      })
      this.connectionMap = map
    } catch (error) {
      this.$log.error(`MonitorProducer: load connections failed: ${error}`)
    }
  }

  private async loadState() {
    try {
      const [state]: [MonitorStatePayload, void] = await Promise.all([
        ipcRenderer.invoke('monitor:getState'),
        this.loadConnections(),
      ])
      this.tasks = state.producers
      this.runtimes = state.producerRuntimes
      this.syncTableLayout()
    } catch (err) {
      this.$message.error(err instanceof Error ? err.message : String(err))
    }
  }

  private openCreateDialog() {
    this.editingTask = null
    this.dialogVisible = true
  }

  private openEditDialog(task: ProducerTaskConfig) {
    this.editingTask = task
    this.dialogVisible = true
  }

  private formatBytesSafe(bytes: number): string {
    return Number.isFinite(bytes) && bytes >= 0 ? formatBytes(bytes) : '—'
  }

  private formatClock(ts: number): string {
    if (!ts) return '—'
    const d = new Date(ts)
    const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  private openLogs(taskId: string) {
    this.logsTaskId = taskId
    this.logsLimit = 10
    this.selectedLogId = ''
    this.logDetailTab = 'encrypted'
    this.logsVisible = true
    this.loadProducerLogs(false)
  }

  private async loadProducerLogs(silent = false) {
    if (!this.logsTaskId) return
    if (!silent) this.logsLoading = true
    try {
      const list: ProducerLogEntry[] = await ipcRenderer.invoke(
        'monitor:getProducerLogs',
        this.logsTaskId,
        this.logsLimit,
      )
      this.producerLogs = Array.isArray(list) ? list : []
      if (this.selectedLogId && !this.producerLogs.some((item) => item.id === this.selectedLogId)) {
        this.selectedLogId = ''
      }
    } catch (err) {
      if (!silent) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (!silent) this.logsLoading = false
    }
  }

  private async handleClearLogs() {
    if (!this.logsTaskId) return
    try {
      await ipcRenderer.invoke('monitor:clearProducerLogs', this.logsTaskId)
      this.producerLogs = []
      this.selectedLogId = ''
    } catch (err) {
      this.$message.error(err instanceof Error ? err.message : String(err))
    }
  }

  private toggleLogDetail(row: ProducerLogEntry) {
    if (this.selectedLogId === row.id) {
      this.selectedLogId = ''
      return
    }
    this.selectedLogId = row.id
    this.logDetailTab = row.encrypted ? 'encrypted' : 'plaintext'
  }

  private openPreview(taskId: string) {
    this.previewTaskId = taskId
    const task = this.tasks.find((t) => t.id === taskId)
    this.previewTab = task?.encryptionEnabled ? 'encrypted' : 'plaintext'
    this.previewVisible = true
  }

  private async handleStart(taskId: string) {
    this.$set(this.pendingTaskIds, taskId, true)
    try {
      const runtime: ProducerRuntimeState = await ipcRenderer.invoke('monitor:startProducer', taskId)
      this.$set(this.runtimes, taskId, runtime)
      this.syncTableLayout()
    } catch (err) {
      this.$message.error(err instanceof Error ? err.message : String(err))
    } finally {
      this.$set(this.pendingTaskIds, taskId, false)
    }
  }

  private async handleStop(taskId: string) {
    this.$set(this.pendingTaskIds, taskId, true)
    try {
      const runtime: ProducerRuntimeState = await ipcRenderer.invoke('monitor:stopProducer', taskId)
      this.$set(this.runtimes, taskId, runtime)
      this.syncTableLayout()
    } catch (err) {
      this.$message.error(err instanceof Error ? err.message : String(err))
    } finally {
      this.$set(this.pendingTaskIds, taskId, false)
    }
  }

  private async handleDelete(task: ProducerTaskConfig) {
    try {
      await this.$confirm(
        this.$t('monitor.confirmDeleteTask', { name: task.name }) as string,
        this.$t('common.warning') as string,
        { type: 'warning' },
      )
      await ipcRenderer.invoke('monitor:deleteProducerTask', task.id)
      this.$message.success(this.$t('common.deleteSuccess') as string)
      await this.loadState()
    } catch (err) {
      if (err === 'cancel' || err === 'close') return
      this.$message.error(err instanceof Error ? err.message : String(err))
    }
  }

  private onMonitorUpdate = (_event: unknown, payload: MonitorUpdateEvent) => {
    if (payload.producerRuntimes) {
      this.runtimes = payload.producerRuntimes
      this.syncTableLayout()
      if (this.logsVisible && this.logsTaskId) {
        this.loadProducerLogs(true)
      }
    }
  }

  private mounted() {
    this.loadState()
    ipcRenderer.on('monitor:update', this.onMonitorUpdate)
  }

  private beforeDestroy() {
    ipcRenderer.removeListener('monitor:update', this.onMonitorUpdate)
  }
}
</script>

<style lang="scss" scoped>
.monitor-producer {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  .producer-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
    .platform-alert {
      flex: 1;
    }
  }
  .task-error-alert {
    margin-bottom: 10px;
  }
  .task-name-text {
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    vertical-align: middle;
  }
  .producer-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--color-text-light);
    .empty-icon {
      font-size: 36px;
      opacity: 0.5;
    }
  }
  .copyable-cell {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    cursor: pointer;
    color: var(--color-text-default);
    transition: color 0.15s ease;
    .copyable-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .copy-icon {
      flex-shrink: 0;
      font-size: 13px;
      opacity: 0.45;
      transition: opacity 0.15s ease;
    }
    &:hover {
      color: var(--color-main-green);
      .copy-icon {
        opacity: 1;
      }
    }
    &.is-missing-conn {
      color: var(--color-minor-red);
    }
  }
  .action-buttons {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    white-space: nowrap;
    ::v-deep .el-button {
      padding: 4px 0;
      margin-left: 0;
      border: none;
      background: transparent;
      box-shadow: none;
    }
  }
  .danger-btn {
    color: var(--color-minor-red);
  }
}
.preview-mode-bar {
  margin-bottom: 10px;
  .preview-tab-group {
    ::v-deep .el-radio-button {
      margin-right: 0;
    }
    ::v-deep .el-radio-button__inner {
      width: auto;
      min-width: 92px;
      padding: 7px 12px;
      white-space: nowrap;
    }
  }
}
.payload-preview {
  max-height: 420px;
  overflow: auto;
  padding: 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-primary);
  color: var(--color-text-default);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
}
.preview-empty {
  text-align: center;
  padding: 24px 0;
  color: var(--color-text-light);
}
.logs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 10px;
  .logs-toolbar-left,
  .logs-toolbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .logs-task-name {
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
    color: var(--color-text-title);
  }
  .logs-limit-select {
    width: 112px;
  }
}
.log-summary-text {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}
.log-detail-panel {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  background: var(--color-bg-normal);
  .log-detail-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 8px;
  }
  .log-detail-meta,
  .log-detail-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .detail-title {
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text-title);
  }
  .detail-topic {
    max-width: 280px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
    font-size: 12px;
    color: var(--color-text-default);
    .copyable-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .copy-icon {
      flex-shrink: 0;
      opacity: 0.6;
    }
    &:hover {
      color: var(--color-main-green);
      .copy-icon {
        opacity: 1;
      }
    }
    &.is-missing-conn {
      color: var(--color-minor-red);
    }
  }
  .log-detail-error {
    font-size: 12px;
    color: var(--color-minor-red);
    margin-bottom: 6px;
  }
  .detail-payload {
    max-height: 240px;
    margin: 0;
  }
  .preview-tab-group {
    ::v-deep .el-radio-button {
      margin-right: 0;
    }
    ::v-deep .el-radio-button__inner {
      width: auto;
      min-width: 92px;
      padding: 6px 10px;
      white-space: nowrap;
    }
  }
}
</style>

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
        <template #default="{ row }">
          <el-tooltip v-if="runtimeOf(row.id).lastError" :content="runtimeOf(row.id).lastError" placement="top">
            <el-tag size="small" :type="statusTagType(runtimeOf(row.id).status)">
              {{ statusLabel(runtimeOf(row.id).status) }}
            </el-tag>
          </el-tooltip>
          <el-tag v-else size="small" :type="statusTagType(runtimeOf(row.id).status)">
            {{ statusLabel(runtimeOf(row.id).status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column key="col-name" :label="$t('monitor.taskName')" min-width="150">
        <template #default="{ row }">
          <span class="task-name-text" :title="row.name">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column key="col-connection" :label="$t('monitor.connection')" min-width="200">
        <template #default="{ row }">
          <el-tooltip
            v-if="row.connectionId"
            placement="top"
            :show-after="200"
            :content="connectionTooltipOf(row.connectionId)"
          >
            <span
              :class="['copyable-cell', { 'is-missing-conn': isConnectionMissing(row.connectionId) }]"
              @click="copyText(connectionLabelOf(row.connectionId))"
            >
              <span class="copyable-text">{{ connectionLabelOf(row.connectionId) }}</span>
              <el-icon v-if="!isConnectionMissing(row.connectionId)" class="el-icon-document-copy copy-icon">
                <el-icon-document-copy />
              </el-icon>
            </span>
          </el-tooltip>
          <span v-else>—</span>
        </template>
      </el-table-column>
      <el-table-column key="col-encryption" :label="$t('monitor.encryption')" width="105" align="center">
        <template #default="{ row }">
          <el-tag size="small" :type="row.encryptionEnabled ? 'warning' : 'info'">
            <el-icon v-if="row.encryptionEnabled" class="el-icon-lock"><el-icon-lock /></el-icon>
            {{ row.encryptionEnabled ? $t('monitor.encryptedBadge') : $t('monitor.plaintextBadge') }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column key="col-nodeId" :label="$t('monitor.nodeId')" min-width="150">
        <template #default="{ row }">
          <el-tooltip placement="top" :show-after="200" :content="`${row.nodeId} (${$t('monitor.clickToCopy')})`">
            <span class="copyable-cell" @click="copyText(row.nodeId)">
              <span class="copyable-text">{{ row.nodeId }}</span>
              <el-icon class="el-icon-document-copy copy-icon"><el-icon-document-copy /></el-icon>
            </span>
          </el-tooltip>
        </template>
      </el-table-column>
      <el-table-column key="col-topic" :label="$t('monitor.publishTopic')" min-width="240">
        <template #default="{ row }">
          <div class="topic-stack">
            <el-tooltip
              placement="top"
              :show-after="200"
              :content="`${metricTopicOf(row)} (${$t('monitor.clickToCopy')})`"
            >
              <span class="copyable-cell topic-stack-row" @click="copyText(metricTopicOf(row))">
                <span class="topic-kind-tag">{{ $t('monitor.logKindMetrics') }}</span>
                <span class="copyable-text">{{ metricTopicOf(row) }}</span>
                <el-icon class="el-icon-document-copy copy-icon"><el-icon-document-copy /></el-icon>
              </span>
            </el-tooltip>
            <el-tooltip
              placement="top"
              :show-after="200"
              :content="`${statusTopicOf(row)} (${$t('monitor.clickToCopy')})`"
            >
              <span class="copyable-cell topic-stack-row" @click="copyText(statusTopicOf(row))">
                <span class="topic-kind-tag">{{ $t('monitor.logKindStatus') }}</span>
                <span class="copyable-text">{{ statusTopicOf(row) }}</span>
                <el-icon class="el-icon-document-copy copy-icon"><el-icon-document-copy /></el-icon>
              </span>
            </el-tooltip>
          </div>
        </template>
      </el-table-column>
      <el-table-column key="col-interval" :label="$t('monitor.intervalSec')" width="112" align="center">
        <template #default="{ row }">{{ row.intervalSec }}s</template>
      </el-table-column>
      <el-table-column key="col-published" :label="$t('monitor.colPublished')" width="82" align="center">
        <template #default="{ row }">{{ runtimeOf(row.id).publishedCount }}</template>
      </el-table-column>
      <el-table-column key="col-actions" :label="$t('monitor.colActions')" width="290" fixed="right">
        <template #default="{ row }">
          <div class="action-buttons">
            <el-button
              v-if="!isRunning(row.id)"
              link
              size="small"
              :disabled="Boolean(pendingTaskIds[row.id])"
              @click="handleStart(row.id)"
            >
              {{ $t('monitor.start') }}
            </el-button>
            <el-button
              v-else
              link
              size="small"
              class="danger-btn"
              :disabled="Boolean(pendingTaskIds[row.id])"
              @click="handleStop(row.id)"
            >
              {{ $t('monitor.stop') }}
            </el-button>
            <el-button link size="small" @click="openLogs(row.id)">
              {{ $t('monitor.viewLogs') }}
            </el-button>
            <el-button link size="small" @click="openPreview(row.id)">
              {{ $t('monitor.previewPayload') }}
            </el-button>
            <el-button link size="small" @click="openEditDialog(row)">
              {{ $t('common.edit') }}
            </el-button>
            <el-button link size="small" class="danger-btn" @click="handleDelete(row)">
              {{ $t('common.delete') }}
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <ProducerTaskDialog
      v-model:visible="dialogVisible"
      :task="editingTask"
      :task-status="editingTaskStatus"
      @saved="loadState"
    />

    <el-dialog
      :title="$t('monitor.previewPayload')"
      v-model="previewVisible"
      width="600px"
      class="monitor-dialog"
      append-to-body
    >
      <div v-if="previewHasEncrypted" class="preview-mode-bar">
        <el-radio-group v-model="previewTab" size="small" class="preview-tab-group">
          <el-radio-button value="encrypted">{{ $t('monitor.previewEncryptedTab') }}</el-radio-button>
          <el-radio-button value="plaintext">{{ $t('monitor.previewPlaintextTab') }}</el-radio-button>
        </el-radio-group>
      </div>
      <pre v-if="previewText" class="payload-preview">{{ previewText }}</pre>
      <div v-else class="preview-empty">{{ $t('monitor.noPayloadYet') }}</div>
    </el-dialog>

    <el-dialog
      :title="$t('monitor.producerLogsTitle')"
      v-model="logsVisible"
      width="840px"
      class="monitor-dialog"
      append-to-body
    >
      <div class="logs-toolbar">
        <div class="logs-toolbar-left">
          <span class="logs-task-name" :title="logsTaskName">{{ logsTaskName }}</span>
          <el-select v-model="logsLimit" size="small" class="logs-limit-select" @change="loadProducerLogs(false)">
            <el-option :value="10" :label="$t('monitor.recentN', { count: 10 })" />
            <el-option :value="20" :label="$t('monitor.recentN', { count: 20 })" />
            <el-option :value="50" :label="$t('monitor.recentN', { count: 50 })" />
            <el-option :value="100" :label="$t('monitor.recentN', { count: 100 })" />
          </el-select>
        </div>
        <div class="logs-toolbar-right">
          <el-button size="small" icon="el-icon-refresh" :loading="logsLoading" @click="loadProducerLogs(false)">
            {{ $t('monitor.refresh') }}
          </el-button>
          <el-button size="small" icon="el-icon-delete" :disabled="producerLogs.length === 0" @click="handleClearLogs">
            {{ $t('monitor.clearLogs') }}
          </el-button>
        </div>
      </div>

      <div v-if="producerLogs.length === 0" class="preview-empty">{{ $t('monitor.noLogsYet') }}</div>
      <el-table v-else :data="producerLogs" size="small" border row-key="id" max-height="300" class="logs-table">
        <el-table-column key="log-time" :label="$t('monitor.colTime')" width="86" align="center">
          <template #default="{ row }">{{ formatClock(row.ts) }}</template>
        </el-table-column>
        <el-table-column key="log-kind" :label="$t('monitor.colType')" width="68" align="center">
          <template #default="{ row }">
            <el-tag size="small" type="info">
              {{ row.kind === 'status' ? $t('monitor.logKindStatus') : $t('monitor.logKindMetrics') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column key="log-result" :label="$t('monitor.colResult')" width="68" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'success' ? 'success' : 'danger'">
              {{ row.status === 'success' ? $t('monitor.logStatusSuccess') : $t('monitor.logStatusError') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column key="log-enc" :label="$t('monitor.encryption')" width="78" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.encrypted ? 'warning' : 'info'">
              {{ row.encrypted ? $t('monitor.encryptedBadge') : $t('monitor.plaintextBadge') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column key="log-size" :label="$t('monitor.colSize')" width="80" align="right">
          <template #default="{ row }">{{ formatBytesSafe(row.bytes) }}</template>
        </el-table-column>
        <el-table-column key="log-summary" :label="$t('monitor.colSummary')" min-width="220">
          <template #default="{ row }">
            <el-tooltip placement="top" :show-after="200" :content="row.summary">
              <span class="log-summary-text">{{ row.summary }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column key="log-detail" :label="$t('monitor.colActions')" width="68" align="center">
          <template #default="{ row }">
            <el-button link size="small" @click="toggleLogDetail(row)">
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
              :show-after="200"
              :content="`${selectedLog.topic} (${$t('monitor.clickToCopy')})`"
            >
              <span class="copyable-cell detail-topic" @click="copyText(selectedLog.topic)">
                <span class="copyable-text">{{ selectedLog.topic }}</span>
                <el-icon class="el-icon-document-copy copy-icon"><el-icon-document-copy /></el-icon>
              </span>
            </el-tooltip>
            <el-tag size="small" type="info">QoS {{ selectedLog.qos }}</el-tag>
            <el-tag v-if="selectedLog.retain" size="small" type="warning">Retain</el-tag>
          </div>
          <div class="log-detail-actions">
            <el-radio-group
              v-if="selectedLog.encrypted && selectedLog.plainPayload"
              v-model="logDetailTab"
              size="small"
              class="preview-tab-group"
            >
              <el-radio-button value="encrypted">{{ $t('monitor.previewEncryptedTab') }}</el-radio-button>
              <el-radio-button value="plaintext">{{ $t('monitor.previewPlaintextTab') }}</el-radio-button>
            </el-radio-group>
            <el-button link size="small" :disabled="!selectedLogBody" @click="copyText(selectedLogBody)">
              {{ $t('monitor.copyPayload') }}
            </el-button>
            <el-button link size="small" @click="selectedLogId = ''">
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
import { defineComponent } from 'vue'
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

export default defineComponent({
  name: 'MonitorProducer',
  components: {
    ProducerTaskDialog,
  },
  data() {
    return {
      tasks: [] as ProducerTaskConfig[],
      runtimes: {} as Record<string, ProducerRuntimeState>,
      connectionMap: {} as Record<string, ConnectionModel>,
      pendingTaskIds: {} as Record<string, boolean>,
      dialogVisible: false,
      editingTask: null as ProducerTaskConfig | null,
      previewVisible: false,
      previewTaskId: '',
      previewTab: 'encrypted' as 'encrypted' | 'plaintext',
      logsVisible: false,
      logsTaskId: '',
      logsLimit: 10,
      logsLoading: false,
      producerLogs: [] as ProducerLogEntry[],
      selectedLogId: '',
      logDetailTab: 'encrypted' as 'encrypted' | 'plaintext',
      isViewActive: false,
      subscribed: false,
    }
  },
  computed: {
    editingTaskStatus(): MonitorRunStatus {
      return this.editingTask ? this.runtimeOf(this.editingTask.id).status : 'stopped'
    },
    logsTaskName(): string {
      const task = this.tasks.find((item) => item.id === this.logsTaskId)
      return task ? task.name : this.logsTaskId
    },
    selectedLog(): ProducerLogEntry | null {
      if (!this.selectedLogId) return null
      return this.producerLogs.find((item) => item.id === this.selectedLogId) ?? null
    },
    selectedLogBody(): string {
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
    },
    taskErrors(): Array<{ id: string; name: string; error: string }> {
      return this.tasks
        .map((task) => ({
          id: task.id,
          name: task.name,
          error: this.runtimeOf(task.id).lastError || '',
        }))
        .filter((item) => Boolean(item.error))
    },
    previewTask(): ProducerTaskConfig | undefined {
      return this.tasks.find((task) => task.id === this.previewTaskId)
    },
    previewHasEncrypted(): boolean {
      const rt = this.runtimes[this.previewTaskId]
      return Boolean(this.previewTask?.encryptionEnabled && rt?.lastWirePayload)
    },
    previewText(): string {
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
    },
  },
  mounted() {
    this.activateMonitor()
  },
  activated() {
    this.activateMonitor()
  },
  deactivated() {
    this.deactivateMonitor()
  },
  beforeUnmount() {
    this.deactivateMonitor()
  },
  methods: {
    connectionLabelOf(connectionId: string): string {
      if (!connectionId) return '—'
      const conn = this.connectionMap[connectionId]
      if (!conn) return this.$t('monitor.connectionMissing') as string
      return `${conn.name}@${conn.host}:${conn.port}`
    },
    connectionTooltipOf(connectionId: string): string {
      if (!connectionId) return ''
      const conn = this.connectionMap[connectionId]
      if (!conn) return `${this.$t('monitor.connectionMissing')} (${connectionId})`
      return `${conn.name} (${conn.protocol || 'mqtt'}://${conn.host}:${conn.port}) (${this.$t('monitor.clickToCopy')})`
    },
    isConnectionMissing(connectionId: string): boolean {
      return Boolean(connectionId) && !this.connectionMap[connectionId]
    },
    metricTopicOf(row: ProducerTaskConfig): string {
      return `${row.topicPrefix}/${row.nodeId}/metrics`
    },
    statusTopicOf(row: ProducerTaskConfig): string {
      return `${row.topicPrefix}/${row.nodeId}/status`
    },
    async copyText(text: string) {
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
    },
    runtimeOf(taskId: string): ProducerRuntimeState {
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
    },
    isRunning(taskId: string): boolean {
      const status = this.runtimeOf(taskId).status
      return status === 'running' || status === 'connecting'
    },
    statusTagType(status: MonitorRunStatus): string {
      if (status === 'running') return 'success'
      if (status === 'connecting') return 'warning'
      if (status === 'error') return 'danger'
      return 'info'
    },
    statusLabel(status: MonitorRunStatus): string {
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
    },
    syncTableLayout() {
      this.$nextTick(() => {
        const table = this.$refs.producerTable as { doLayout?: () => void } | undefined
        table?.doLayout?.()
      })
    },
    async loadConnections() {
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
    },
    async loadState() {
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
    },
    openCreateDialog() {
      this.editingTask = null
      this.dialogVisible = true
    },
    openEditDialog(task: ProducerTaskConfig) {
      this.editingTask = task
      this.dialogVisible = true
    },
    formatBytesSafe(bytes: number): string {
      return Number.isFinite(bytes) && bytes >= 0 ? formatBytes(bytes) : '—'
    },
    formatClock(ts: number): string {
      if (!ts) return '—'
      const d = new Date(ts)
      const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    },
    openLogs(taskId: string) {
      this.logsTaskId = taskId
      this.logsLimit = 10
      this.selectedLogId = ''
      this.logDetailTab = 'encrypted'
      this.logsVisible = true
      this.loadProducerLogs(false)
    },
    async loadProducerLogs(silent = false) {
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
    },
    async handleClearLogs() {
      if (!this.logsTaskId) return
      try {
        await ipcRenderer.invoke('monitor:clearProducerLogs', this.logsTaskId)
        this.producerLogs = []
        this.selectedLogId = ''
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
    toggleLogDetail(row: ProducerLogEntry) {
      if (this.selectedLogId === row.id) {
        this.selectedLogId = ''
        return
      }
      this.selectedLogId = row.id
      this.logDetailTab = row.encrypted ? 'encrypted' : 'plaintext'
    },
    openPreview(taskId: string) {
      this.previewTaskId = taskId
      const task = this.tasks.find((t) => t.id === taskId)
      this.previewTab = task?.encryptionEnabled ? 'encrypted' : 'plaintext'
      this.previewVisible = true
    },
    async handleStart(taskId: string) {
      this.pendingTaskIds[taskId] = true
      try {
        const runtime: ProducerRuntimeState = await ipcRenderer.invoke('monitor:startProducer', taskId)
        this.runtimes[taskId] = runtime
        this.syncTableLayout()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.pendingTaskIds[taskId] = false
      }
    },
    async handleStop(taskId: string) {
      this.pendingTaskIds[taskId] = true
      try {
        const runtime: ProducerRuntimeState = await ipcRenderer.invoke('monitor:stopProducer', taskId)
        this.runtimes[taskId] = runtime
        this.syncTableLayout()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.pendingTaskIds[taskId] = false
      }
    },
    async handleDelete(task: ProducerTaskConfig) {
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
    },
    activateMonitor() {
      if (this.isViewActive) return
      this.isViewActive = true
      if (!this.subscribed) {
        ipcRenderer.send('monitor:subscribe')
        this.subscribed = true
      }
      ipcRenderer.on('monitor:update', this.onMonitorUpdate)
      this.loadState()
    },
    deactivateMonitor() {
      if (!this.isViewActive && !this.subscribed) return
      this.isViewActive = false
      ipcRenderer.removeListener('monitor:update', this.onMonitorUpdate)
      if (this.subscribed) {
        ipcRenderer.send('monitor:unsubscribe')
        this.subscribed = false
      }
    },
    onMonitorUpdate(_event: unknown, payload: MonitorUpdateEvent) {
      if (payload.producerRuntimes) {
        this.runtimes = payload.producerRuntimes
        this.syncTableLayout()
        if (this.logsVisible && this.logsTaskId) {
          this.loadProducerLogs(true)
        }
      }
    },
  },
})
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
  .topic-stack {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    min-width: 0;
  }
  .topic-stack-row {
    width: 100%;
    .copyable-text {
      flex: 1;
      min-width: 0;
    }
  }
  .topic-kind-tag {
    flex-shrink: 0;
    padding: 0 5px;
    border-radius: 3px;
    font-size: 11px;
    line-height: 16px;
    color: var(--color-text-light);
    background: var(--color-bg-tags);
    border: 1px solid var(--color-border-default);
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
    :deep(.el-button) {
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
    :deep(.el-radio-button) {
      margin-right: 0;
    }
    :deep(.el-radio-button__inner) {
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
    :deep(.el-radio-button) {
      margin-right: 0;
    }
    :deep(.el-radio-button__inner) {
      width: auto;
      min-width: 92px;
      padding: 6px 10px;
      white-space: nowrap;
    }
  }
}
</style>

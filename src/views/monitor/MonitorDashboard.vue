<template>
  <div class="monitor-dashboard">
    <div class="monitor-toolbar">
      <div class="toolbar-row toolbar-row--primary">
        <div class="toolbar-group">
          <div class="toolbar-field">
            <span class="field-label">{{ $t('monitor.connection') }}</span>
            <MonitorConnectionSelect v-model="config.connectionId" width="320px" :disabled="isActive" />
          </div>
          <div class="toolbar-field toolbar-field--grow">
            <span class="field-label">{{ $t('monitor.topicPrefix') }}</span>
            <el-input
              v-model="config.topicPrefix"
              size="small"
              class="prefix-input"
              :disabled="isActive"
              :placeholder="$t('monitor.topicPrefix')"
            />
          </div>
        </div>
        <div class="toolbar-actions">
          <el-button
            v-if="!isActive"
            type="primary"
            size="small"
            icon="el-icon-video-play"
            :loading="actionLoading"
            @click="handleStart"
          >
            {{ $t('monitor.startMonitor') }}
          </el-button>
          <el-button
            v-else
            type="danger"
            size="small"
            plain
            icon="el-icon-video-pause"
            :loading="actionLoading"
            @click="handleStop"
          >
            {{ $t('monitor.stopMonitor') }}
          </el-button>
        </div>
      </div>

      <div class="toolbar-row toolbar-row--secondary">
        <div class="toolbar-status">
          <el-tooltip
            v-if="runtime.subscribedTopics.length > 0"
            placement="bottom-start"
            :content="runtime.subscribedTopics.join(', ')"
          >
            <el-tag size="small" :type="runTagType">{{ runStatusLabel }}</el-tag>
          </el-tooltip>
          <el-tag v-else size="small" :type="runTagType">{{ runStatusLabel }}</el-tag>
          <span v-if="isActive || runtime.receivedCount > 0 || runtime.ignoredCount > 0" class="received-stats">
            {{ $t('monitor.receivedStats', { received: runtime.receivedCount, ignored: runtime.ignoredCount }) }}
          </span>
        </div>
        <div class="toolbar-tools">
          <div class="toolbar-field">
            <span class="field-label">{{ $t('monitor.timeWindow') }}</span>
            <el-select v-model="config.windowMinutes" size="small" class="window-select" @change="handleWindowChange">
              <el-option :value="0" :label="$t('monitor.windowRealtime')" />
              <el-option :value="1" label="1m" />
              <el-option :value="5" label="5m" />
              <el-option :value="15" label="15m" />
              <el-option :value="60" label="60m" />
            </el-select>
          </div>
          <el-divider direction="vertical" />
          <el-popover
            v-model:visible="decryptPopoverVisible"
            placement="bottom-end"
            :width="300"
            trigger="click"
            popper-class="monitor-popover"
          >
            <div class="decrypt-popover">
              <div class="decrypt-row">
                <span>{{ $t('monitor.enableDecrypt') }}</span>
                <el-switch v-model="config.decryptEnabled" />
              </div>
              <div v-if="config.decryptEnabled" class="decrypt-key-block">
                <div class="decrypt-label"><span class="required-mark">*</span> {{ $t('monitor.decryptKey') }}</div>
                <el-input
                  v-model="config.decryptKey"
                  size="small"
                  type="password"
                  show-password
                  :placeholder="$t('monitor.encryptionKeyPlaceholder')"
                />
                <div v-if="decryptKeyError" class="field-error">{{ decryptKeyError }}</div>
              </div>
              <div class="decrypt-hint">{{ $t('monitor.decryptKeyHint') }}</div>
              <el-button
                type="primary"
                size="small"
                class="save-decrypt-btn"
                :disabled="Boolean(decryptKeyError)"
                @click="saveDecryptConfig"
              >
                {{ $t('common.save') }}
              </el-button>
            </div>
            <template #reference>
              <el-button
                size="small"
                :type="config.decryptEnabled ? 'warning' : 'default'"
                :plain="Boolean(config.decryptEnabled)"
                :icon="config.decryptEnabled ? 'el-icon-unlock' : 'el-icon-lock'"
              >
                {{ $t('monitor.decryptSettings') }}
              </el-button>
            </template>
          </el-popover>
          <el-dropdown trigger="click" @command="handleClearCommand">
            <el-button size="small" icon="el-icon-delete" />
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="offline">{{ $t('monitor.clearOffline') }}</el-dropdown-item>
                <el-dropdown-item command="all">{{ $t('monitor.clearAll') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>
    </div>

    <el-alert
      v-if="runtime.lastError"
      type="error"
      :title="runtime.lastError"
      show-icon
      :closable="false"
      class="mb-2"
    />

    <div v-if="nodes.length === 0" class="monitor-empty">
      <i class="iconfont icon-server empty-icon"></i>
      <div class="empty-title">{{ $t('monitor.noNodesTitle') }}</div>
      <div class="empty-desc">{{ $t('monitor.noNodesDesc') }}</div>
    </div>

    <div v-else class="monitor-body">
      <aside class="node-sidebar">
        <div class="sidebar-header">
          <span>{{ $t('monitor.nodes') }}</span>
          <span class="node-count">{{ nodes.length }}</span>
        </div>
        <div class="node-list">
          <div
            v-for="node in nodes"
            :key="node.nodeId"
            :class="['node-card', { active: node.nodeId === selectedNodeId }]"
            @click="selectNode(node.nodeId)"
          >
            <div class="node-card-top">
              <span :class="['status-dot', `is-${node.status}`]"></span>
              <span class="node-name" :title="node.hostname">{{ node.hostname }}</span>
              <el-icon
                v-if="node.encrypted"
                :class="[node.decryptState === 'decrypted' ? 'el-icon-unlock' : 'el-icon-lock', 'lock-icon']"
              >
                <el-icon-unlock v-if="node.decryptState === 'decrypted'" />
                <el-icon-lock v-else />
              </el-icon>
              <span class="node-platform">{{ platformLabel(node.platform) }}</span>
            </div>
            <div v-if="node.decryptState === 'locked' || node.decryptState === 'failed'" class="node-locked-hint">
              {{ decryptBadgeLabel(node.decryptState) }}
            </div>
            <div v-else class="node-card-metrics">
              <div class="mini-metric">
                <span>CPU {{ formatPercent(node.cpuPercent) }}</span>
                <div class="mini-bar">
                  <div
                    class="mini-fill"
                    :style="{
                      width: `${node.cpuPercent !== null ? node.cpuPercent : 0}%`,
                      background: thresholdColor(
                        node.cpuPercent,
                        config.thresholds.cpuWarn,
                        config.thresholds.cpuDanger,
                      ),
                    }"
                  ></div>
                </div>
              </div>
              <div class="mini-metric">
                <span>MEM {{ formatPercent(node.memPercent) }}</span>
                <div class="mini-bar">
                  <div
                    class="mini-fill"
                    :style="{
                      width: `${node.memPercent !== null ? node.memPercent : 0}%`,
                      background: thresholdColor(
                        node.memPercent,
                        config.thresholds.memWarn,
                        config.thresholds.memDanger,
                      ),
                    }"
                  ></div>
                </div>
              </div>
            </div>
            <div class="node-card-footer">
              <span>{{ nodeStatusLabel(node.status) }}</span>
              <span>{{ formatClock(node.lastSeenTs) }}</span>
            </div>
          </div>
        </div>
      </aside>

      <main v-if="selectedNode" class="node-detail">
        <div class="node-header">
          <div class="node-title-row">
            <span :class="['status-dot', `is-${selectedNode.status}`]"></span>
            <h2 class="node-hostname">{{ selectedNode.hostname }}</h2>
            <el-tag size="small" :type="nodeTagType(selectedNode.status)">
              {{ nodeStatusLabel(selectedNode.status) }}
            </el-tag>
            <el-tag size="small" :type="decryptTagType(selectedNode.decryptState)">
              {{ decryptBadgeLabel(selectedNode.decryptState) }}
            </el-tag>
            <el-button size="small" icon="el-icon-document" class="view-msgs-btn" @click="openMessagesDialog">
              {{ $t('monitor.viewMessages') }}
            </el-button>
          </div>
          <div class="node-meta">
            <span>ID: {{ selectedNode.nodeId }}</span>
            <span v-if="selectedNode.osVersion">{{ selectedNode.osVersion }}</span>
            <span v-if="selectedKernelVersion">{{ $t('monitor.kernel') }}: {{ selectedKernelVersion }}</span>
            <span v-if="selectedNode.arch">{{ selectedNode.arch }}</span>
            <span v-if="selectedCpuModel">{{ $t('monitor.cpuModel') }}: {{ selectedCpuModel }}</span>
            <span v-if="selectedNode.uptimeSec"
              >{{ $t('monitor.uptime') }}: {{ formatUptime(selectedNode.uptimeSec) }}</span
            >
            <span>{{ $t('monitor.lastSeen') }}: {{ formatClock(selectedNode.lastSeenTs) }}</span>
          </div>
        </div>

        <div
          v-if="selectedNode.decryptState === 'locked' || selectedNode.decryptState === 'failed'"
          class="panel-card locked-panel"
        >
          <div class="locked-title">
            <el-icon class="el-icon-lock"><el-icon-lock /></el-icon>
            <span>{{ $t('monitor.encryptedNodeLockedTitle') }}</span>
          </div>
          <p class="locked-desc">
            {{
              selectedNode.decryptState === 'failed'
                ? $t('monitor.encryptedNodeFailedDesc')
                : $t('monitor.encryptedNodeLockedDesc')
            }}
          </p>
          <div v-if="selectedNode.decryptError" class="locked-error">{{ selectedNode.decryptError }}</div>
          <div class="raw-wire-header">
            <span>{{ $t('monitor.rawWirePayload') }}</span>
            <el-button size="small" link @click="copyText(selectedNode.lastRawPayload || '')">
              {{ $t('monitor.copyPayload') }}
            </el-button>
          </div>
          <pre class="raw-wire-box">{{ selectedNode.lastRawPayload || '' }}</pre>
        </div>

        <template v-else>
          <div class="kpi-grid">
            <div class="kpi-card">
              <div class="kpi-label">{{ $t('monitor.cpuUsage') }}</div>
              <div
                class="kpi-value"
                :style="{
                  color: thresholdColor(
                    selectedNode.cpuPercent,
                    config.thresholds.cpuWarn,
                    config.thresholds.cpuDanger,
                  ),
                }"
              >
                {{ formatPercent(selectedNode.cpuPercent) }}
              </div>
              <div class="kpi-sub">{{ cpuSubText }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">{{ $t('monitor.memoryUsage') }}</div>
              <div
                class="kpi-value"
                :style="{
                  color: thresholdColor(
                    selectedNode.memPercent,
                    config.thresholds.memWarn,
                    config.thresholds.memDanger,
                  ),
                }"
              >
                {{ formatPercent(selectedNode.memPercent) }}
              </div>
              <div class="kpi-sub">
                {{ formatBytesSafe(selectedNode.memUsedBytes) }} / {{ formatBytesSafe(selectedNode.memTotalBytes) }}
                <span v-if="swapSubText"> · {{ swapSubText }}</span>
              </div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">{{ $t('monitor.diskMax') }}</div>
              <div
                class="kpi-value"
                :style="{
                  color: thresholdColor(
                    selectedNode.maxDiskPercent,
                    config.thresholds.diskWarn,
                    config.thresholds.diskDanger,
                  ),
                }"
              >
                {{ formatPercent(selectedNode.maxDiskPercent) }}
              </div>
              <div class="kpi-sub">{{ diskSubText }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">{{ $t('monitor.networkRate') }}</div>
              <div class="kpi-value net-value">
                <span>↓ {{ formatRate(selectedNode.rxBytesPerSec) }}</span>
                <span>↑ {{ formatRate(selectedNode.txBytesPerSec) }}</span>
              </div>
              <div class="kpi-sub">{{ networkSubText }}</div>
            </div>
          </div>

          <div v-if="hasSystemOverview" class="panel-card system-strip">
            <div class="panel-title">{{ $t('monitor.systemOverview') }}</div>
            <div class="overview-grid">
              <div v-if="selectedLoadText" class="overview-item">
                <span class="ov-label">{{ selectedLoadLabel }}</span>
                <span class="ov-value">{{ selectedLoadText }}</span>
              </div>
              <div v-if="selectedSwapText" class="overview-item">
                <span class="ov-label">{{ $t('monitor.swap') }}</span>
                <span class="ov-value">{{ selectedSwapText }}</span>
              </div>
              <div v-if="selectedProcessText" class="overview-item">
                <span class="ov-label">{{ $t('monitor.processes') }}</span>
                <span class="ov-value">{{ selectedProcessText }}</span>
              </div>
              <div v-if="selectedFdText" class="overview-item">
                <span class="ov-label">{{ $t('monitor.fileDescriptors') }}</span>
                <span class="ov-value">{{ selectedFdText }}</span>
              </div>
              <div v-if="selectedSocketText" class="overview-item">
                <span class="ov-label">{{ $t('monitor.tcpSockets') }}</span>
                <span class="ov-value">{{ selectedSocketText }}</span>
              </div>
            </div>
          </div>

          <div v-if="perCoreUsage.length > 0" class="panel-card">
            <div class="panel-title">{{ $t('monitor.perCoreCpu') }}</div>
            <div class="core-grid">
              <div v-for="(val, idx) in perCoreUsage" :key="idx" class="core-item">
                <div class="core-label">
                  <span>C{{ idx }}</span>
                  <span>{{ formatPercent(val) }}</span>
                </div>
                <div class="core-bar">
                  <div
                    class="core-fill"
                    :style="{
                      width: `${val}%`,
                      background: thresholdColor(val, config.thresholds.cpuWarn, config.thresholds.cpuDanger),
                    }"
                  ></div>
                </div>
              </div>
            </div>
          </div>

          <div class="charts-grid">
            <div class="panel-card">
              <div class="panel-title">{{ $t('monitor.cpuMemTrend') }}</div>
              <MonitorTrendChart height="210px" unit="percent" :timestamps="historyTimestamps" :series="cpuMemSeries" />
            </div>
            <div class="panel-card">
              <div class="panel-title">{{ $t('monitor.networkTrend') }}</div>
              <MonitorTrendChart
                height="210px"
                unit="bytesPerSec"
                :timestamps="historyTimestamps"
                :series="networkSeries"
              />
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-title">{{ $t('monitor.disks') }}</div>
            <el-table :data="selectedDisks" size="small" border>
              <el-table-column prop="mount" :label="$t('monitor.colMount')" min-width="140" show-overflow-tooltip />
              <el-table-column prop="fsType" :label="$t('monitor.colFsType')" width="84">
                <template #default="{ row }">{{ row.fsType || '—' }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colTotal')" width="96">
                <template #default="{ row }">{{ formatBytesSafe(row.totalBytes) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colUsed')" width="96">
                <template #default="{ row }">{{ formatBytesSafe(row.usedBytes) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colFree')" width="96">
                <template #default="{ row }">{{ formatBytesSafe(row.freeBytes) }}</template>
              </el-table-column>
              <el-table-column v-if="hasDiskInodes" :label="$t('monitor.colInodes')" width="110">
                <template #default="{ row }">{{ formatInodes(row) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colUsage')" min-width="150">
                <template #default="{ row }">
                  <el-progress
                    :percentage="row.usagePercent"
                    :stroke-width="10"
                    :color="thresholdColor(row.usagePercent, config.thresholds.diskWarn, config.thresholds.diskDanger)"
                  />
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div v-if="selectedDiskIo.length > 0" class="panel-card">
            <div class="panel-title">{{ $t('monitor.diskIo') }}</div>
            <el-table :data="selectedDiskIo" size="small" border>
              <el-table-column prop="device" :label="$t('monitor.colDevice')" min-width="130" show-overflow-tooltip />
              <el-table-column :label="$t('monitor.colReadRate')" width="110">
                <template #default="{ row }">{{ formatOptionalRate(row.readBytesPerSec) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colWriteRate')" width="110">
                <template #default="{ row }">{{ formatOptionalRate(row.writeBytesPerSec) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colThroughput')" width="115">
                <template #default="{ row }">{{ formatOptionalRate(row.totalBytesPerSec) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colIops')" width="100">
                <template #default="{ row }">{{ formatOptionalNumber(row.iops) }}</template>
              </el-table-column>
            </el-table>
          </div>

          <div class="panel-card">
            <div class="panel-title">{{ $t('monitor.networkInterfaces') }}</div>
            <el-table :data="selectedNetworks" size="small" border>
              <el-table-column prop="name" :label="$t('monitor.colInterface')" min-width="115" show-overflow-tooltip />
              <el-table-column prop="ip" label="IP" width="125">
                <template #default="{ row }">{{ row.ip || '—' }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colMac')" width="135" show-overflow-tooltip>
                <template #default="{ row }">{{ row.mac || '—' }}</template>
              </el-table-column>
              <el-table-column label="Rx / s" width="98">
                <template #default="{ row }">{{ formatRate(row.rxBytesPerSec) }}</template>
              </el-table-column>
              <el-table-column label="Tx / s" width="98">
                <template #default="{ row }">{{ formatRate(row.txBytesPerSec) }}</template>
              </el-table-column>
              <el-table-column v-if="hasNetPackets" :label="$t('monitor.colPackets')" width="125">
                <template #default="{ row }">{{ formatPackets(row) }}</template>
              </el-table-column>
              <el-table-column v-if="hasNetErrors" :label="$t('monitor.colErrors')" width="105">
                <template #default="{ row }">{{ formatErrors(row) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colTotalRx')" width="98">
                <template #default="{ row }">{{ formatBytesSafe(row.rxTotalBytes) }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colTotalTx')" width="98">
                <template #default="{ row }">{{ formatBytesSafe(row.txTotalBytes) }}</template>
              </el-table-column>
            </el-table>
          </div>
        </template>
      </main>
    </div>

    <el-dialog
      :title="$t('monitor.rawMessagesTitle')"
      v-model="messagesDialogVisible"
      width="760px"
      class="monitor-dialog"
      append-to-body
    >
      <div class="msg-dialog-toolbar">
        <div class="toggle-group">
          <span>{{ $t('monitor.showDecrypted') }}</span>
          <el-switch v-model="inspectDecrypted" />
        </div>
        <span class="msg-count">{{ nodeMessages.length }}</span>
      </div>
      <div v-if="nodeMessages.length === 0" class="msg-empty">{{ $t('monitor.noPayloadYet') }}</div>
      <div v-else class="msg-list">
        <div v-for="(msg, idx) in nodeMessages" :key="`${msg.ts}-${idx}`" class="msg-item">
          <div class="msg-item-header">
            <span class="msg-topic">{{ msg.topic }}</span>
            <el-tag size="small" :type="decryptTagType(msg.decryptState)">
              {{ decryptBadgeLabel(msg.decryptState) }}
            </el-tag>
            <span class="msg-time">{{ formatClock(msg.ts) }}</span>
            <el-button link size="small" @click="copyText(formatMessageBody(msg))">
              {{ $t('monitor.copyPayload') }}
            </el-button>
          </div>
          <div v-if="inspectDecrypted && msg.decryptError" class="locked-error">{{ msg.decryptError }}</div>
          <pre class="msg-body">{{ formatMessageBody(msg) }}</pre>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { ipcRenderer } from 'electron'
import { formatBytes } from '@/utils/formatter'
import { validateMonitorPassphrase } from '@/utils/monitorCrypto'
import {
  ConsumerConfig,
  ConsumerRuntimeState,
  MonitorDiskIoMetric,
  MonitorDiskMetric,
  MonitorNetworkMetric,
  MonitorPlatform,
  MonitorStatePayload,
  MonitorUpdateEvent,
  NodeDecryptState,
  NodeHistoryPoint,
  NodeOnlineState,
  NodeRawMessage,
  NodeSnapshot,
  getDefaultConsumerConfig,
} from '@/utils/monitorProtocol'
import MonitorConnectionSelect from './MonitorConnectionSelect.vue'
import MonitorTrendChart, { MonitorTrendSeries } from './MonitorTrendChart.vue'

export default defineComponent({
  name: 'MonitorDashboard',
  components: {
    MonitorConnectionSelect,
    MonitorTrendChart,
  },
  data() {
    return {
      config: getDefaultConsumerConfig() as ConsumerConfig,
      runtime: {
        status: 'stopped',
        receivedCount: 0,
        ignoredCount: 0,
        lastMessageAt: null,
        lastError: null,
        subscribedTopics: [],
      } as ConsumerRuntimeState,
      nodes: [] as NodeSnapshot[],
      selectedNodeId: '',
      history: [] as NodeHistoryPoint[],
      actionLoading: false,
      decryptPopoverVisible: false,
      messagesDialogVisible: false,
      inspectDecrypted: false,
      nodeMessages: [] as NodeRawMessage[],
    }
  },
  computed: {
    decryptKeyError(): string {
      if (!this.config.decryptEnabled) return ''
      return validateMonitorPassphrase(this.config.decryptKey) ? (this.$t('monitor.decryptKeyRequired') as string) : ''
    },
    isActive(): boolean {
      return this.runtime.status === 'running' || this.runtime.status === 'connecting'
    },
    runTagType(): string {
      if (this.runtime.status === 'running') return 'success'
      if (this.runtime.status === 'connecting') return 'warning'
      if (this.runtime.status === 'error') return 'danger'
      return 'info'
    },
    runStatusLabel(): string {
      switch (this.runtime.status) {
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
    selectedNode(): NodeSnapshot | null {
      if (!this.nodes.length) return null
      return this.nodes.find((n) => n.nodeId === this.selectedNodeId) ?? this.nodes[0]
    },
    selectedKernelVersion(): string {
      return this.selectedNode?.latestMetrics?.kernelVersion ?? ''
    },
    selectedCpuModel(): string {
      return this.selectedNode?.latestMetrics?.cpu?.model ?? ''
    },
    selectedCpuCores(): number {
      return this.selectedNode?.latestMetrics?.cpu?.cores ?? 0
    },
    cpuSubText(): string {
      const cpu = this.selectedNode?.latestMetrics?.cpu
      const parts = [this.$t('monitor.cores', { count: this.selectedCpuCores }) as string]
      if (cpu?.userPercent !== undefined && cpu?.systemPercent !== undefined) {
        parts.push(`user ${cpu.userPercent.toFixed(1)}% · sys ${cpu.systemPercent.toFixed(1)}%`)
      }
      return parts.join(' · ')
    },
    swapSubText(): string {
      const mem = this.selectedNode?.latestMetrics?.memory
      if (!mem?.swapTotalBytes) return ''
      return `Swap ${(mem.swapUsagePercent ?? 0).toFixed(1)}%`
    },
    selectedDisks(): MonitorDiskMetric[] {
      return this.selectedNode?.latestMetrics?.disks ?? []
    },
    selectedDiskIo(): MonitorDiskIoMetric[] {
      return this.selectedNode?.latestMetrics?.diskIo ?? []
    },
    hasDiskInodes(): boolean {
      return this.selectedDisks.some((d) => d.inodesTotal !== undefined && d.inodesTotal > 0)
    },
    diskSubText(): string {
      const base = `${this.selectedDisks.length} ${this.$t('monitor.metricDisks')}`
      if (!this.selectedDiskIo.length) return base
      const totalIo = this.selectedDiskIo.reduce((sum, item) => sum + (item.totalBytesPerSec ?? 0), 0)
      return `${base} · I/O ${this.formatRate(totalIo)}`
    },
    selectedNetworks(): MonitorNetworkMetric[] {
      return this.selectedNode?.latestMetrics?.network ?? []
    },
    hasNetPackets(): boolean {
      return this.selectedNetworks.some((n) => n.rxPacketsPerSec !== undefined || n.txPacketsPerSec !== undefined)
    },
    hasNetErrors(): boolean {
      return this.selectedNetworks.some((n) => n.rxErrorsTotal !== undefined || n.txErrorsTotal !== undefined)
    },
    networkSubText(): string {
      const base = `${this.selectedNetworks.length} ${this.$t('monitor.metricNetwork')}`
      const sockets = this.selectedNode?.latestMetrics?.sockets
      if (!sockets) return base
      return `${base} · TCP Est ${sockets.tcpEstablished}`
    },
    perCoreUsage(): number[] {
      return this.selectedNode?.latestMetrics?.cpu?.perCoreUsagePercent ?? []
    },
    selectedLoadLabel(): string {
      const load = this.selectedNode?.latestMetrics?.load
      if (!load) return ''
      return load.processorQueueLength !== undefined && load.load1 === 0 && load.load5 === 0 && load.load15 === 0
        ? (this.$t('monitor.processorQueue') as string)
        : (this.$t('monitor.loadAvg') as string)
    },
    selectedLoadText(): string {
      const load = this.selectedNode?.latestMetrics?.load
      if (!load) return ''
      if (load.processorQueueLength !== undefined && load.load1 === 0 && load.load5 === 0 && load.load15 === 0) {
        return String(load.processorQueueLength)
      }
      return `${load.load1} / ${load.load5} / ${load.load15}`
    },
    selectedSwapText(): string {
      const mem = this.selectedNode?.latestMetrics?.memory
      if (!mem?.swapTotalBytes) return ''
      return `${formatBytes(mem.swapUsedBytes ?? 0)} / ${formatBytes(mem.swapTotalBytes)} (${(
        mem.swapUsagePercent ?? 0
      ).toFixed(1)}%)`
    },
    selectedProcessText(): string {
      const procs = this.selectedNode?.latestMetrics?.processes
      if (!procs) return ''
      const parts = [String(procs.total)]
      if (procs.running !== undefined) parts.push(`R:${procs.running}`)
      if (procs.blocked !== undefined) parts.push(`B:${procs.blocked}`)
      if (procs.threads !== undefined) parts.push(`${this.$t('monitor.threads')}:${procs.threads}`)
      return parts.join(' · ')
    },
    selectedFdText(): string {
      const fd = this.selectedNode?.latestMetrics?.fileDescriptors
      if (!fd) return ''
      return `${fd.allocated} / ${fd.maximum} (${fd.usagePercent.toFixed(1)}%)`
    },
    selectedSocketText(): string {
      const s = this.selectedNode?.latestMetrics?.sockets
      if (!s) return ''
      return `EST:${s.tcpEstablished} · LSN:${s.tcpListen} · TW:${s.tcpTimeWait} · CW:${s.tcpCloseWait}`
    },
    hasSystemOverview(): boolean {
      return Boolean(
        this.selectedLoadText ||
          this.selectedSwapText ||
          this.selectedProcessText ||
          this.selectedFdText ||
          this.selectedSocketText,
      )
    },
    historyTimestamps(): number[] {
      return this.history.map((point) => point.ts)
    },
    cpuMemSeries(): MonitorTrendSeries[] {
      return [
        {
          name: this.$t('monitor.cpuSeries') as string,
          color: '#34c388',
          data: this.history.map((point) => point.cpuPercent),
        },
        {
          name: this.$t('monitor.memSeries') as string,
          color: '#4d77ff',
          data: this.history.map((point) => point.memPercent),
        },
      ]
    },
    networkSeries(): MonitorTrendSeries[] {
      return [
        {
          name: this.$t('monitor.rxSeries') as string,
          color: '#01bfec',
          data: this.history.map((point) => point.rxBytesPerSec),
        },
        {
          name: this.$t('monitor.txSeries') as string,
          color: '#f59e0b',
          data: this.history.map((point) => point.txBytesPerSec),
        },
      ]
    },
  },
  mounted() {
    this.loadState()
    ipcRenderer.on('monitor:update', this.onMonitorUpdate)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
  },
  beforeUnmount() {
    ipcRenderer.removeListener('monitor:update', this.onMonitorUpdate)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
  },
  methods: {
    thresholdColor(value: number | null, warn: number, danger: number): string {
      if (value === null || !Number.isFinite(value)) return 'var(--color-text-default)'
      if (value >= danger) return 'var(--color-minor-red)'
      if (value >= warn) return 'var(--monitor-warn, #e6a23c)'
      return 'var(--color-main-green)'
    },
    formatPercent(value: number | null): string {
      return value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(1)}%`
    },
    formatBytesSafe(bytes: number | null): string {
      return bytes === null || !Number.isFinite(bytes) ? '—' : formatBytes(bytes)
    },
    formatRate(bytesPerSec: number): string {
      return `${formatBytes(bytesPerSec)}/s`
    },
    formatOptionalRate(bytesPerSec?: number): string {
      return bytesPerSec === undefined || !Number.isFinite(bytesPerSec) ? '—' : `${formatBytes(bytesPerSec)}/s`
    },
    formatOptionalNumber(value?: number): string {
      return value === undefined || !Number.isFinite(value) ? '—' : String(value)
    },
    formatInodes(row: MonitorDiskMetric): string {
      if (row.inodesUsagePercent !== undefined) return `${row.inodesUsagePercent.toFixed(1)}%`
      return '—'
    },
    formatPackets(row: MonitorNetworkMetric): string {
      const rx = row.rxPacketsPerSec !== undefined ? row.rxPacketsPerSec : '—'
      const tx = row.txPacketsPerSec !== undefined ? row.txPacketsPerSec : '—'
      return `${rx} / ${tx}`
    },
    formatErrors(row: MonitorNetworkMetric): string {
      const rx = row.rxErrorsTotal !== undefined ? row.rxErrorsTotal : 0
      const tx = row.txErrorsTotal !== undefined ? row.txErrorsTotal : 0
      return `${rx} / ${tx}`
    },
    formatClock(ts: number): string {
      if (!ts) return '—'
      const d = new Date(ts)
      const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    },
    formatUptime(sec: number): string {
      if (!Number.isFinite(sec) || sec <= 0) return '—'
      const days = Math.floor(sec / 86400)
      const hours = Math.floor((sec % 86400) / 3600)
      const minutes = Math.floor((sec % 3600) / 60)
      if (days > 0) return `${days}d ${hours}h ${minutes}m`
      if (hours > 0) return `${hours}h ${minutes}m`
      return `${minutes}m`
    },
    platformLabel(platform: MonitorPlatform): string {
      if (platform === 'darwin') return 'macOS'
      if (platform === 'win32') return 'Win'
      if (platform === 'linux') return 'Linux'
      return 'OS'
    },
    nodeStatusLabel(status: NodeOnlineState): string {
      if (status === 'online') return this.$t('monitor.statusOnline') as string
      if (status === 'stale') return this.$t('monitor.statusStale') as string
      return this.$t('monitor.statusOffline') as string
    },
    nodeTagType(status: NodeOnlineState): string {
      if (status === 'online') return 'success'
      if (status === 'stale') return 'warning'
      return 'info'
    },
    decryptTagType(state?: NodeDecryptState): string {
      if (state === 'decrypted') return 'success'
      if (state === 'locked') return 'warning'
      if (state === 'failed') return 'danger'
      return 'info'
    },
    decryptBadgeLabel(state?: NodeDecryptState): string {
      if (state === 'decrypted') return this.$t('monitor.decryptedBadge') as string
      if (state === 'locked') return this.$t('monitor.lockedBadge') as string
      if (state === 'failed') return this.$t('monitor.decryptFailedBadge') as string
      return this.$t('monitor.plaintextBadge') as string
    },
    formatMessageBody(msg: NodeRawMessage): string {
      if (this.inspectDecrypted && msg.decryptedPayload) {
        try {
          return JSON.stringify(JSON.parse(msg.decryptedPayload), null, 2)
        } catch {
          return msg.decryptedPayload
        }
      }
      return msg.rawPayload
    },
    async copyText(text: string) {
      if (!text) return
      try {
        await navigator.clipboard.writeText(text)
        this.$message.success(this.$t('common.copySuccess') as string)
      } catch {
        this.$message.error(this.$t('common.copyFailed') as string)
      }
    },
    async loadState() {
      try {
        const state: MonitorStatePayload = await ipcRenderer.invoke('monitor:getState')
        this.config = {
          ...getDefaultConsumerConfig(),
          ...state.consumerConfig,
        }
        this.runtime = state.consumerRuntime
        this.nodes = state.nodes
        if (this.nodes.length > 0 && !this.nodes.some((n) => n.nodeId === this.selectedNodeId)) {
          this.selectedNodeId = this.nodes[0].nodeId
        }
        await this.loadHistory()
        if (this.messagesDialogVisible) {
          await this.loadMessages()
        }
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
    async loadHistory() {
      const node = this.selectedNode
      if (!node || node.decryptState === 'locked' || node.decryptState === 'failed') {
        this.history = []
        return
      }
      try {
        this.history = await ipcRenderer.invoke('monitor:getNodeHistory', node.nodeId, this.config.windowMinutes)
      } catch {
        this.history = []
      }
    },
    async loadMessages() {
      const node = this.selectedNode
      if (!node) {
        this.nodeMessages = []
        return
      }
      try {
        this.nodeMessages = await ipcRenderer.invoke('monitor:getNodeMessages', node.nodeId)
      } catch {
        this.nodeMessages = []
      }
    },
    async openMessagesDialog() {
      this.inspectDecrypted = Boolean(this.config.decryptEnabled)
      this.messagesDialogVisible = true
      await this.loadMessages()
    },
    async selectNode(nodeId: string) {
      this.selectedNodeId = nodeId
      await this.loadHistory()
      if (this.messagesDialogVisible) {
        await this.loadMessages()
      }
    },
    async saveDecryptConfig() {
      if (this.config.decryptEnabled && validateMonitorPassphrase(this.config.decryptKey)) {
        this.$message.warning(this.$t('monitor.decryptKeyRequired') as string)
        return
      }
      try {
        this.config = await ipcRenderer.invoke('monitor:saveConsumerConfig', {
          decryptEnabled: this.config.decryptEnabled,
          decryptKey: this.config.decryptKey,
        })
        this.decryptPopoverVisible = false
        this.$message.success(this.$t('common.saveSuccess') as string)
        await this.loadState()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
    async handleWindowChange() {
      try {
        this.config = await ipcRenderer.invoke('monitor:saveConsumerConfig', {
          windowMinutes: this.config.windowMinutes,
        })
      } catch {
        // Ignore save failures and still reload history.
      }
      await this.loadHistory()
    },
    async handleStart() {
      if (!this.config.connectionId) {
        this.$message.warning(this.$t('monitor.selectConnectionFirst') as string)
        return
      }
      this.actionLoading = true
      try {
        this.runtime = await ipcRenderer.invoke('monitor:startConsumer', this.config)
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.actionLoading = false
      }
    },
    async handleStop() {
      this.actionLoading = true
      try {
        this.runtime = await ipcRenderer.invoke('monitor:stopConsumer')
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.actionLoading = false
      }
    },
    async handleClearCommand(command: 'offline' | 'all') {
      try {
        this.nodes = await ipcRenderer.invoke('monitor:clearNodes', command === 'offline')
        if (!this.nodes.some((n) => n.nodeId === this.selectedNodeId)) {
          this.selectedNodeId = this.nodes[0]?.nodeId ?? ''
        }
        await this.loadHistory()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
    onMonitorUpdate(_event: unknown, payload: MonitorUpdateEvent) {
      if (payload.consumerRuntime) {
        this.runtime = payload.consumerRuntime
      }
      if (payload.nodes) {
        this.nodes = payload.nodes
        if (this.nodes.length > 0 && !this.nodes.some((n) => n.nodeId === this.selectedNodeId)) {
          this.selectedNodeId = this.nodes[0].nodeId
        }
        this.loadHistory()
        if (this.messagesDialogVisible) {
          this.loadMessages()
        }
      }
    },
    onVisibilityChange() {
      if (!document.hidden) {
        this.loadState()
      }
    },
  },
})
</script>

<style lang="scss" scoped>
.monitor-dashboard {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  .monitor-toolbar {
    padding: 10px 14px;
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    background: var(--color-bg-normal);
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 12px;
    flex-shrink: 0;
    .toolbar-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px 16px;
      &--secondary {
        padding-top: 10px;
        border-top: 1px solid var(--color-border-default);
      }
    }
    .toolbar-group,
    .toolbar-status,
    .toolbar-tools {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px 14px;
    }
    .toolbar-group {
      flex: 1;
      min-width: 0;
    }
    .toolbar-actions,
    .toolbar-tools {
      margin-left: auto;
      flex-shrink: 0;
    }
    .toolbar-field {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
      &--grow {
        flex: 1;
        min-width: 220px;
      }
    }
    .field-label {
      font-size: 12px;
      color: var(--color-text-light);
      white-space: nowrap;
    }
    .prefix-input {
      flex: 1;
      width: auto;
      min-width: 160px;
    }
    .window-select {
      width: 96px;
    }
    .el-divider--vertical {
      margin: 0 2px;
      height: 16px;
    }
    .received-stats {
      font-size: 12px;
      color: var(--color-text-light);
    }
  }
  .monitor-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--color-text-light);
    .empty-icon {
      font-size: 40px;
      opacity: 0.5;
    }
    .empty-title {
      font-size: 15px;
      color: var(--color-text-title);
      font-weight: 500;
    }
    .empty-desc {
      font-size: 13px;
    }
  }
  .monitor-body {
    flex: 1;
    display: flex;
    gap: 12px;
    min-height: 0;
  }
  .node-sidebar {
    width: 240px;
    flex-shrink: 0;
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    background: var(--color-bg-normal);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    .sidebar-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-bottom: 1px solid var(--color-border-default);
      font-size: 13px;
      font-weight: 500;
      color: var(--color-text-title);
      .node-count {
        font-size: 12px;
        color: var(--color-text-light);
      }
    }
    .node-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .node-card {
      padding: 10px;
      border: 1px solid var(--color-border-default);
      border-radius: 6px;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
      &:hover {
        background: var(--color-bg-item);
      }
      &.active {
        border-color: var(--color-main-green);
        background: var(--color-bg-item);
      }
      .node-card-top {
        display: flex;
        align-items: center;
        gap: 6px;
        .node-name {
          flex: 1;
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-size: 13px;
          font-weight: 500;
          color: var(--color-text-title);
        }
        .lock-icon {
          font-size: 12px;
          color: var(--monitor-warn, #e6a23c);
          flex-shrink: 0;
        }
        .node-platform {
          font-size: 11px;
          color: var(--color-text-light);
          flex-shrink: 0;
        }
      }
      .node-locked-hint {
        margin-top: 8px;
        font-size: 12px;
        color: var(--monitor-warn, #e6a23c);
      }
      .node-card-metrics {
        margin-top: 8px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        .mini-metric {
          font-size: 11px;
          color: var(--color-text-default);
          .mini-bar {
            height: 4px;
            background: var(--color-border-default);
            border-radius: 2px;
            margin-top: 2px;
            overflow: hidden;
          }
          .mini-fill {
            height: 100%;
            border-radius: 2px;
          }
        }
      }
      .node-card-footer {
        margin-top: 6px;
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        color: var(--color-text-light);
      }
    }
  }
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    &.is-online {
      background: var(--color-main-green);
    }
    &.is-stale {
      background: var(--monitor-warn, #e6a23c);
    }
    &.is-offline {
      background: #a2a9b0;
    }
  }
  .node-detail {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-right: 4px;
    .node-header {
      padding: 12px 14px;
      border: 1px solid var(--color-border-default);
      border-radius: 8px;
      background: var(--color-bg-normal);
      .node-title-row {
        display: flex;
        align-items: center;
        gap: 8px;
        .node-hostname {
          margin: 0;
          font-size: 16px;
          color: var(--color-text-title);
        }
        .view-msgs-btn {
          margin-left: auto;
        }
      }
      .node-meta {
        margin-top: 6px;
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        font-size: 12px;
        color: var(--color-text-light);
      }
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      .kpi-card {
        padding: 12px 14px;
        border: 1px solid var(--color-border-default);
        border-radius: 8px;
        background: var(--color-bg-normal);
        .kpi-label {
          font-size: 12px;
          color: var(--color-text-light);
        }
        .kpi-value {
          margin-top: 6px;
          font-size: 22px;
          font-weight: 600;
          &.net-value {
            display: flex;
            flex-direction: column;
            font-size: 14px;
            gap: 2px;
            color: var(--color-text-title);
          }
        }
        .kpi-sub {
          margin-top: 4px;
          font-size: 11px;
          color: var(--color-text-light);
        }
      }
    }
    .system-strip .overview-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 10px;
      .overview-item {
        display: flex;
        flex-direction: column;
        gap: 2px;
        .ov-label {
          font-size: 11px;
          color: var(--color-text-light);
        }
        .ov-value {
          font-size: 13px;
          font-weight: 500;
          color: var(--color-text-title);
        }
      }
    }
    .core-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(105px, 1fr));
      gap: 8px;
      .core-item {
        padding: 6px 8px;
        border: 1px solid var(--color-border-default);
        border-radius: 6px;
        .core-label {
          display: flex;
          justify-content: space-between;
          font-size: 11px;
          color: var(--color-text-default);
        }
        .core-bar {
          margin-top: 4px;
          height: 5px;
          border-radius: 3px;
          background: var(--color-border-default);
          overflow: hidden;
        }
        .core-fill {
          height: 100%;
          border-radius: 3px;
        }
      }
    }
    .charts-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    .panel-card {
      padding: 12px 14px;
      border: 1px solid var(--color-border-default);
      border-radius: 8px;
      background: var(--color-bg-normal);
      .panel-title {
        font-size: 13px;
        font-weight: 500;
        color: var(--color-text-title);
        margin-bottom: 10px;
      }
    }
    .locked-panel {
      .locked-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 14px;
        font-weight: 600;
        color: var(--monitor-warn, #e6a23c);
      }
      .locked-desc {
        font-size: 13px;
        color: var(--color-text-default);
        margin: 8px 0;
      }
      .raw-wire-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 12px;
        color: var(--color-text-light);
      }
      .raw-wire-box {
        margin: 6px 0 0;
        padding: 10px;
        max-height: 240px;
        overflow: auto;
        border-radius: 6px;
        border: 1px solid var(--color-border-default);
        background: var(--color-bg-primary);
        color: var(--color-text-default);
        font-size: 11px;
        white-space: pre-wrap;
        word-break: break-all;
      }
    }
  }
}
.locked-error {
  font-size: 12px;
  color: var(--color-minor-red);
  margin: 4px 0 8px;
}
.decrypt-popover {
  .decrypt-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
    margin-bottom: 10px;
  }
  .decrypt-key-block {
    margin-bottom: 8px;
    .decrypt-label {
      font-size: 12px;
      color: var(--color-text-light);
      margin-bottom: 4px;
      .required-mark {
        color: var(--color-minor-red);
        margin-right: 2px;
      }
    }
    .field-error {
      font-size: 12px;
      color: var(--color-minor-red);
      line-height: 1.4;
      margin-top: 4px;
    }
  }
  .decrypt-hint {
    font-size: 12px;
    color: var(--color-text-light);
    line-height: 1.4;
    margin-bottom: 10px;
  }
  .save-decrypt-btn {
    width: 100%;
  }
}
.msg-dialog-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  .toggle-group {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .msg-count {
    font-size: 12px;
    color: var(--color-text-light);
  }
}
.msg-empty {
  text-align: center;
  padding: 24px 0;
  color: var(--color-text-light);
}
.msg-list {
  max-height: 460px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  .msg-item {
    border: 1px solid var(--color-border-default);
    border-radius: 6px;
    padding: 8px 10px;
    .msg-item-header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
      .msg-topic {
        font-size: 12px;
        font-weight: 500;
        color: var(--color-text-title);
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .msg-time {
        font-size: 11px;
        color: var(--color-text-light);
      }
    }
    .msg-body {
      margin: 0;
      max-height: 180px;
      overflow: auto;
      padding: 8px;
      border-radius: 4px;
      background: var(--color-bg-primary);
      color: var(--color-text-default);
      font-size: 11px;
      white-space: pre-wrap;
      word-break: break-all;
    }
  }
}
</style>

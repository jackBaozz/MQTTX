<template>
  <div class="monitor-dashboard">
    <div class="monitor-toolbar">
      <div class="toolbar-row toolbar-row--primary">
        <div class="toolbar-group">
          <span class="sources-title">{{ $t('monitor.monitorSources') }}</span>
          <el-tag size="small" type="info" effect="plain">{{ sources.length }}</el-tag>
          <el-tag size="small" :type="runTagType">{{ runStatusLabel }}</el-tag>
          <span class="received-stats">
            {{ $t('monitor.sourcesRunningSummary', { active: activeSourceCount, total: sources.length }) }}
          </span>
          <span v-if="isActive || runtime.receivedCount > 0" class="received-stats">
            · {{ $t('monitor.receivedStats', { received: runtime.receivedCount, ignored: runtime.ignoredCount }) }}
          </span>
        </div>
        <div class="toolbar-actions">
          <el-button size="small" icon="el-icon-setting" @click="globalTopicManagerVisible = true">
            {{ $t('monitor.manageTopics') }}
          </el-button>
          <el-button size="small" icon="el-icon-plus" class="add-source-btn" @click="openSourceEditor()">
            {{ $t('monitor.addSource') }}
          </el-button>
        </div>
      </div>

      <div v-if="sources.length > 0" class="sources-grid-wrap">
        <div class="sources-grid">
          <div
            v-for="src in sources"
            :key="src.id"
            :class="[
              'source-card',
              `is-${sourceRuntimeOf(src.id).status}`,
              { 'is-filter-active': sourceFilterId === src.id },
            ]"
            @click="toggleSourceFilter(src.id)"
          >
            <div class="source-card-head">
              <span :class="['status-dot', `is-${sourceDotStatus(sourceRuntimeOf(src.id).status)}`]"></span>
              <el-tag size="small" :type="sourceTagType(sourceRuntimeOf(src.id).status)" class="source-status-tag">
                {{ sourceRunStatusLabel(sourceRuntimeOf(src.id).status) }}
              </el-tag>
            </div>

            <div class="source-card-title" :title="formatConnectionLabel(src.connectionId)">
              {{ formatConnectionLabel(src.connectionId) }}
            </div>

            <div class="source-card-topics" :title="(src.subscribeTopics || []).join('\n')">
              <el-tag
                v-for="topic in (src.subscribeTopics || []).slice(0, 4)"
                :key="topic"
                size="small"
                effect="plain"
                class="source-topic-tag"
              >
                {{ topic }}
              </el-tag>
              <span v-if="(src.subscribeTopics || []).length > 4" class="topic-more-count">
                {{ $t('monitor.topicTagsOverflow', { count: (src.subscribeTopics || []).length - 4 }) }}
              </span>
            </div>

            <div class="source-card-stats">
              <div>
                {{
                  $t('monitor.receivedStats', {
                    received: sourceRuntimeOf(src.id).receivedCount,
                    ignored: sourceRuntimeOf(src.id).ignoredCount,
                  })
                }}
              </div>
              <div
                v-if="sourceRuntimeOf(src.id).lastError"
                class="source-err-text"
                :title="sourceRuntimeOf(src.id).lastError || ''"
              >
                {{ sourceRuntimeOf(src.id).lastError }}
              </div>
            </div>

            <div class="source-card-actions" @click.stop>
              <div class="source-switch-wrap" :title="$t('monitor.sourceEnabled')">
                <el-switch
                  :model-value="isSourceRunning(src.id)"
                  size="small"
                  :loading="Boolean(sourceToggleLoading[src.id])"
                  @change="(val: string | number | boolean) => handleToggleSourceEnabled(src, Boolean(val))"
                />
              </div>
              <div class="source-btn-group">
                <el-button link size="small" @click="openSourceEditor(src)">{{ $t('common.edit') }}</el-button>
                <el-button link size="small" class="danger-btn" @click="handleDeleteSource(src)">
                  {{ $t('common.delete') }}
                </el-button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="sources-empty-hint">
        <span>{{ $t('monitor.manualSourceEmptyTip') }}</span>
      </div>
    </div>

    <div v-if="filteredNodes.length === 0" class="monitor-empty">
      <i class="iconfont icon-server empty-icon"></i>
      <div class="empty-title">{{ emptyStateTitle }}</div>
      <div class="empty-desc">{{ emptyStateDesc }}</div>
    </div>

    <div v-else class="monitor-body">
      <aside class="node-sidebar">
        <div class="sidebar-header">
          <span>{{ $t('monitor.nodes') }}</span>
          <span class="node-count">{{ filteredNodes.length }}</span>
        </div>
        <div class="node-list">
          <div
            v-for="node in filteredNodes"
            :key="nodeKeyOf(node)"
            :class="['node-card', { active: nodeKeyOf(node) === selectedNodeKey }]"
            @click="selectNode(node)"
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
            <div v-if="nodePrimaryIp(node)" class="node-card-ip">
              <span class="node-ip-text" :title="nodePrimaryIp(node)">{{ nodePrimaryIp(node) }}</span>
              <el-tooltip v-if="nodeIpsOf(node).length > 1" placement="top" :content="nodeIpsOf(node).join(' · ')">
                <span class="node-ip-more">+{{ nodeIpsOf(node).length - 1 }}</span>
              </el-tooltip>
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
              <div v-if="node.maxGpuPercent !== null && node.maxGpuPercent !== undefined" class="mini-metric">
                <span>
                  GPU<template v-if="(node.gpuCount || 0) > 1"> ×{{ node.gpuCount }}</template>
                  {{ formatPercent(node.maxGpuPercent) }}
                </span>
                <div class="mini-bar">
                  <div
                    class="mini-fill"
                    :style="{
                      width: `${node.maxGpuPercent}%`,
                      background: thresholdColor(node.maxGpuPercent, 75, 90),
                    }"
                  ></div>
                </div>
              </div>
            </div>
            <div
              v-if="node.sourceId"
              class="node-card-source"
              :title="node.sourceLabel || formatConnectionLabel(sourceConnectionOf(node.sourceId))"
            >
              {{ formatSourceShortLabel(node) }}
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
            <el-tag v-if="selectedNode.sourceId" size="small" type="info" effect="plain">
              {{ formatSourceLabel(selectedNode.sourceId, selectedNode.sourceLabel) }}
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
          <div v-if="selectedNodeIpItems.length > 0" class="node-ip-row">
            <span class="node-ip-label">IP</span>
            <el-tooltip
              v-for="item in selectedNodeIpItems"
              :key="item.ip"
              placement="top"
              :content="item.tooltip || $t('monitor.clickToCopy')"
            >
              <span class="node-ip-chip" @click="copyText(item.ip)">
                <span v-if="item.nic" class="ip-chip-nic">{{ item.nic }}</span>
                <span class="ip-chip-addr">{{ item.ip }}</span>
              </span>
            </el-tooltip>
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
          <div v-if="sourceOfSelectedNode" class="locked-actions">
            <el-button type="primary" size="small" icon="el-icon-key" @click="openSourceEditor(sourceOfSelectedNode)">
              {{
                $t('monitor.configureDecryptForSource', {
                  source: formatConnectionLabel(sourceOfSelectedNode.connectionId),
                })
              }}
            </el-button>
          </div>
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
          <div :class="['kpi-grid', { 'has-gpu': selectedGpus.length > 0 }]">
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
            <div v-if="selectedGpus.length > 0" class="kpi-card">
              <div class="kpi-label">{{ $t('monitor.gpuMax') }}</div>
              <div
                class="kpi-value"
                :style="{
                  color:
                    selectedMaxGpuPercent !== null
                      ? thresholdColor(selectedMaxGpuPercent, 75, 90)
                      : 'var(--color-text-title)',
                }"
              >
                {{
                  selectedMaxGpuPercent !== null ? formatPercent(selectedMaxGpuPercent) : `${selectedGpus.length} GPU`
                }}
              </div>
              <div class="kpi-sub">{{ gpuSubText }}</div>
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
              <div v-if="selectedPortText" class="overview-item">
                <span class="ov-label">{{ $t('monitor.activePorts') }}</span>
                <span class="ov-value">{{ selectedPortText }}</span>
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

          <div v-if="selectedGpus.length > 0" class="panel-card">
            <div class="panel-title">{{ $t('monitor.gpus') }} ({{ selectedGpus.length }})</div>
            <el-table :data="selectedGpus" size="small" border>
              <el-table-column :label="$t('monitor.colGpuIndex')" width="52" align="center">
                <template #default="{ row }">{{ row.index }}</template>
              </el-table-column>
              <el-table-column :label="$t('monitor.colGpuModel')" min-width="180">
                <template #default="{ row }">
                  <el-tooltip placement="top" :content="formatGpuTooltip(row)">
                    <span class="gpu-model-cell">{{ row.name }}</span>
                  </el-tooltip>
                </template>
              </el-table-column>
              <el-table-column v-if="hasGpuUsage" :label="$t('monitor.colGpuUtil')" min-width="140">
                <template #default="{ row }">
                  <el-progress
                    v-if="row.usagePercent !== undefined"
                    :percentage="row.usagePercent"
                    :stroke-width="10"
                    :color="thresholdColor(row.usagePercent, 75, 90)"
                  />
                  <span v-else>—</span>
                </template>
              </el-table-column>
              <el-table-column v-if="hasGpuMemory" :label="$t('monitor.colGpuVram')" min-width="165">
                <template #default="{ row }">
                  <div v-if="formatGpuVram(row)" class="gpu-vram-cell">
                    <span class="gpu-vram-text">{{ formatGpuVram(row) }}</span>
                    <div v-if="row.memoryUsagePercent !== undefined" class="gpu-vram-bar">
                      <div
                        class="gpu-vram-fill"
                        :style="{
                          width: `${row.memoryUsagePercent}%`,
                          background: thresholdColor(row.memoryUsagePercent, 75, 90),
                        }"
                      ></div>
                    </div>
                  </div>
                  <span v-else>—</span>
                </template>
              </el-table-column>
              <el-table-column v-if="hasGpuTemp" :label="$t('monitor.colGpuTemp')" width="78" align="center">
                <template #default="{ row }">
                  <span
                    v-if="row.temperatureC !== undefined"
                    :style="{ color: thresholdColor(row.temperatureC, 75, 85) }"
                  >
                    {{ row.temperatureC.toFixed(0) }}°C
                  </span>
                  <span v-else>—</span>
                </template>
              </el-table-column>
              <el-table-column v-if="hasGpuPower" :label="$t('monitor.colGpuPower')" width="115" align="center">
                <template #default="{ row }">{{ formatGpuPower(row) }}</template>
              </el-table-column>
              <el-table-column v-if="hasGpuFan" :label="$t('monitor.colGpuFan')" width="76" align="center">
                <template #default="{ row }">
                  {{ row.fanSpeedPercent !== undefined ? `${row.fanSpeedPercent.toFixed(0)}%` : '—' }}
                </template>
              </el-table-column>
              <el-table-column v-if="hasGpuClock" :label="$t('monitor.colGpuClock')" width="125" align="center">
                <template #default="{ row }">{{ formatGpuClocks(row) }}</template>
              </el-table-column>
            </el-table>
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
              <el-table-column prop="name" :label="$t('monitor.colInterface')" min-width="140">
                <template #default="{ row }">
                  <el-tooltip v-if="formatInterfaceTooltip(row)" placement="top" :content="formatInterfaceTooltip(row)">
                    <span class="nic-name-cell">
                      <span
                        v-if="row.operStatus === 'up' || row.operStatus === 'down'"
                        :class="['nic-status-dot', `is-${row.operStatus}`]"
                      ></span>
                      <span class="nic-name-text">{{ row.name }}</span>
                    </span>
                  </el-tooltip>
                  <span v-else class="nic-name-cell">
                    <span
                      v-if="row.operStatus === 'up' || row.operStatus === 'down'"
                      :class="['nic-status-dot', `is-${row.operStatus}`]"
                    ></span>
                    <span class="nic-name-text">{{ row.name }}</span>
                  </span>
                </template>
              </el-table-column>
              <el-table-column prop="ip" label="IP" min-width="175">
                <template #default="{ row }">
                  <el-tooltip
                    v-if="formatInterfaceIpLines(row).length > 0 && formatInterfaceIpTooltip(row)"
                    placement="top"
                    :content="formatInterfaceIpTooltip(row)"
                  >
                    <div class="nic-ip-stack">
                      <span
                        v-for="line in formatInterfaceIpLines(row)"
                        :key="line.label"
                        :class="['nic-ip-line', { 'is-v6': line.isV6 }]"
                        @click.stop="copyText(line.copyValue)"
                      >
                        {{ line.label }}
                      </span>
                    </div>
                  </el-tooltip>
                  <div v-else-if="formatInterfaceIpLines(row).length > 0" class="nic-ip-stack">
                    <span
                      v-for="line in formatInterfaceIpLines(row)"
                      :key="line.label"
                      :class="['nic-ip-line', { 'is-v6': line.isV6 }]"
                      @click.stop="copyText(line.copyValue)"
                    >
                      {{ line.label }}
                    </span>
                  </div>
                  <span v-else>—</span>
                </template>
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

          <MonitorPortsPanel v-if="hasSelectedPortInfo" :ports="selectedPorts" />
        </template>
      </main>
    </div>

    <MonitorMessageTimeline
      v-if="hasActiveSources"
      :messages="filteredWindowMessages"
      :window-minutes="config.windowMinutes"
      :now-ts="timelineNowTs"
      @update:window-minutes="handleTimelineWindowSelect"
      @select-bucket="openBucketDetailDialog"
    />

    <el-dialog
      v-model="messagesDialogVisible"
      :title="$t('monitor.rawMessagesTitle')"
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
    <el-dialog
      v-model="timelineDetailVisible"
      :title="$t('monitor.timelineDetailTitle')"
      width="820px"
      class="monitor-dialog timeline-detail-dialog"
      append-to-body
    >
      <div v-if="selectedBucket" class="timeline-detail-toolbar">
        <div class="detail-meta">
          <span class="detail-range">
            {{ formatClock(selectedBucket.startTs) }} – {{ formatClock(selectedBucket.endTs) }}
          </span>
          <el-tag size="small" type="info">{{ selectedBucket.totalCount }}</el-tag>
        </div>
        <div class="detail-actions">
          <div v-if="bucketHasEncrypted" class="toggle-group">
            <span>{{ $t('monitor.showDecrypted') }}</span>
            <el-switch v-model="timelineInspectDecrypted" size="small" />
          </div>
          <el-button size="small" icon="el-icon-arrow-left" :disabled="!canGoPrevBucket" @click="navigateBucket(-1)">
            {{ $t('monitor.timelinePrevBucket') }}
          </el-button>
          <el-button size="small" :disabled="!canGoNextBucket" @click="navigateBucket(1)">
            {{ $t('monitor.timelineNextBucket') }}
            <el-icon class="el-icon-arrow-right el-icon--right"><el-icon-arrow-right /></el-icon>
          </el-button>
        </div>
      </div>

      <div v-if="bucketTopics.length > 1" class="detail-topic-filters">
        <button
          type="button"
          :class="['topic-filter-chip', { active: !timelineTopicFilter }]"
          @click="timelineTopicFilter = ''"
        >
          {{ $t('monitor.allTopicsFilter') }}
          <span class="chip-count">{{ selectedBucket ? selectedBucket.messages.length : 0 }}</span>
        </button>
        <button
          v-for="topic in bucketTopics"
          :key="topic"
          type="button"
          :class="['topic-filter-chip', { active: timelineTopicFilter === topic }]"
          :title="topic"
          @click="timelineTopicFilter = topic"
        >
          <span class="chip-label">{{ topic }}</span>
        </button>
      </div>

      <div v-if="!selectedBucket || filteredBucketMessages.length === 0" class="msg-empty">
        {{ $t('monitor.timelineEmpty') }}
      </div>
      <div v-else class="msg-list timeline-msg-list">
        <div v-for="msg in filteredBucketMessages" :key="msg.id" class="msg-item">
          <div class="msg-item-header">
            <el-tag size="small" effect="plain" class="msg-node-tag">{{ msg.hostname || msg.nodeId }}</el-tag>
            <el-tooltip placement="top" :content="$t('monitor.clickToCopy')">
              <span class="msg-topic msg-topic--copy" @click="copyText(msg.topic)">{{ msg.topic }}</span>
            </el-tooltip>
            <el-tag size="small" :type="msg.kind === 'metrics' ? 'success' : 'primary'">
              {{ msg.kind === 'metrics' ? $t('monitor.logKindMetrics') : $t('monitor.logKindStatus') }}
            </el-tag>
            <el-tag size="small" :type="decryptTagType(msg.decryptState)">
              {{ decryptBadgeLabel(msg.decryptState) }}
            </el-tag>
            <span class="msg-size">{{ formatBytesSafe(msg.sizeBytes) }}</span>
            <span class="msg-time">{{ formatClock(msg.ts) }}</span>
            <el-button link size="small" @click="copyText(formatTimelineMessageBody(msg))">
              {{ $t('monitor.copyPayload') }}
            </el-button>
          </div>
          <div v-if="timelineInspectDecrypted && msg.decryptError" class="locked-error">{{ msg.decryptError }}</div>
          <pre class="msg-body">{{ formatTimelineMessageBody(msg) }}</pre>
        </div>
      </div>
    </el-dialog>
    <MonitorSourceDialog
      v-model:visible="sourceDialogVisible"
      :source="editingSource"
      :producers="producers"
      :connection-map="connectionMap"
      :global-custom-topics="globalCustomTopics"
      @saved="handleSourceSaved"
      @custom-topics-updated="handleCustomTopicsUpdated"
    />
    <MonitorTopicManagerDialog
      v-model:visible="globalTopicManagerVisible"
      :custom-topics="globalCustomTopics"
      :selection-enabled="false"
      @change="handleGlobalTopicsChange"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { clipboard, ipcRenderer } from 'electron'
import useServices from '@/database/useServices'
import { formatBytes } from '@/utils/formatter'
import {
  ConsumerConfig,
  ConsumerRuntimeState,
  ConsumerSourceConfig,
  ConsumerSourceRuntimeState,
  MonitorDiskIoMetric,
  MonitorDiskMetric,
  MonitorGpuMetric,
  MonitorNetworkMetric,
  MonitorPlatform,
  MonitorPortMetric,
  MonitorStatePayload,
  MonitorTimelineMessage,
  MonitorUpdateEvent,
  MonitorWindowMinutes,
  NodeDecryptState,
  NodeHistoryPoint,
  NodeOnlineState,
  NodeRawMessage,
  NodeSnapshot,
  ProducerRuntimeState,
  ProducerTaskConfig,
  countActivePorts,
  extractHostIpsFromMetrics,
  getDefaultConsumerConfig,
  isLinkLocalIpv6,
  makeNodeKey,
  mergeNodeHistoryPoints,
} from '@/utils/monitorProtocol'
import type { TimelineBucket } from '@/utils/monitorTimeline'
import MonitorMessageTimeline from './MonitorMessageTimeline.vue'
import MonitorTrendChart, { MonitorTrendSeries } from './MonitorTrendChart.vue'
import MonitorSourceDialog from './MonitorSourceDialog.vue'
import MonitorTopicManagerDialog from './MonitorTopicManagerDialog.vue'
import MonitorPortsPanel from './MonitorPortsPanel.vue'

export default defineComponent({
  name: 'MonitorDashboard',
  components: {
    MonitorMessageTimeline,
    MonitorTrendChart,
    MonitorSourceDialog,
    MonitorTopicManagerDialog,
    MonitorPortsPanel,
  },
  data() {
    return {
      config: getDefaultConsumerConfig() as ConsumerConfig,
      sources: [] as ConsumerSourceConfig[],
      sourcesRuntime: {} as Record<string, ConsumerSourceRuntimeState>,
      runtime: {
        status: 'stopped',
        receivedCount: 0,
        ignoredCount: 0,
        lastMessageAt: null,
        lastError: null,
        subscribedTopics: [],
      } as ConsumerRuntimeState,
      nodes: [] as NodeSnapshot[],
      producers: [] as ProducerTaskConfig[],
      producerRuntimes: {} as Record<string, ProducerRuntimeState>,
      connectionMap: {} as Record<string, ConnectionModel>,
      sourceFilterId: '',
      selectedNodeKey: '',
      detailRevision: 0,
      history: [] as NodeHistoryPoint[],
      windowMessages: [] as MonitorTimelineMessage[],
      timelineNowTs: Date.now(),
      windowRefreshTimer: null as ReturnType<typeof setInterval> | null,
      windowMessagesReloadTimer: null as ReturnType<typeof setTimeout> | null,
      isViewActive: false,
      subscribed: false,
      sourceToggleLoading: {} as Record<string, boolean>,
      sourceDialogVisible: false,
      editingSource: null as ConsumerSourceConfig | null,
      globalTopicManagerVisible: false,
      messagesDialogVisible: false,
      inspectDecrypted: false,
      nodeMessages: [] as NodeRawMessage[],
      timelineDetailVisible: false,
      timelineInspectDecrypted: true,
      timelineTopicFilter: '',
      selectedBucket: null as TimelineBucket | null,
      timelineBuckets: [] as TimelineBucket[],
    }
  },
  computed: {
    isActive(): boolean {
      return this.runtime.status === 'running' || this.runtime.status === 'connecting'
    },
    globalCustomTopics(): string[] {
      return Array.from(new Set(this.config.customTopics || []))
    },
    activeSourceCount(): number {
      return this.sources.filter((s) => {
        const st = this.sourceRuntimeOf(s.id).status
        return st === 'running' || st === 'connecting'
      }).length
    },
    runTagType(): string {
      if (this.runtime.status === 'running') return 'success'
      if (this.runtime.status === 'connecting') return 'warning'
      if (this.runtime.status === 'error') return 'danger'
      return 'info'
    },
    runStatusLabel(): string {
      return this.sourceRunStatusLabel(this.runtime.status)
    },
    hasActiveSources(): boolean {
      return this.sources.some((s) => this.isSourceRunning(s.id))
    },
    filteredNodes(): NodeSnapshot[] {
      const activeNodes = this.nodes.filter((n) =>
        n.sourceId ? this.isSourceRunning(n.sourceId) : this.hasActiveSources,
      )
      if (!this.sourceFilterId) return activeNodes
      return activeNodes.filter((n) => n.sourceId === this.sourceFilterId)
    },
    filteredWindowMessages(): MonitorTimelineMessage[] {
      const activeMsgs = this.windowMessages.filter((m) =>
        m.sourceId ? this.isSourceRunning(m.sourceId) : this.hasActiveSources,
      )
      if (!this.sourceFilterId) return activeMsgs
      return activeMsgs.filter((m) => m.sourceId === this.sourceFilterId)
    },
    emptyStateTitle(): string {
      if (this.sources.length > 0 && !this.hasActiveSources) {
        return this.$t('monitor.monitorPausedTitle') as string
      }
      return this.$t('monitor.noNodesTitle') as string
    },
    emptyStateDesc(): string {
      if (this.sources.length > 0 && !this.hasActiveSources) {
        return this.$t('monitor.monitorPausedDesc') as string
      }
      return this.$t('monitor.manualSourceEmptyTip') as string
    },
    selectedNode(): NodeSnapshot | null {
      const list = this.filteredNodes
      if (!list.length) return null
      return list.find((n) => this.nodeKeyOf(n) === this.selectedNodeKey) ?? list[0]
    },
    sourceOfSelectedNode(): ConsumerSourceConfig | null {
      const sid = this.selectedNode?.sourceId
      if (!sid) return null
      return this.sources.find((s) => s.id === sid) ?? null
    },
    selectedKernelVersion(): string {
      return this.selectedNode?.latestMetrics?.kernelVersion ?? ''
    },
    selectedNodeIps(): string[] {
      return this.selectedNode ? this.nodeIpsOf(this.selectedNode) : []
    },
    selectedNodeIp(): string {
      return this.selectedNodeIps[0] ?? ''
    },
    selectedNodeIpItems(): Array<{ ip: string; nic?: string; tooltip: string }> {
      const ips = this.selectedNodeIps
      if (ips.length === 0) return []
      return ips.map((ip) => {
        const nic = this.selectedNetworks.find(
          (n) =>
            n.ip === ip ||
            n.ipv6 === ip ||
            (Array.isArray(n.ipv4s) && n.ipv4s.includes(ip)) ||
            (Array.isArray(n.ipv6s) && n.ipv6s.includes(ip)),
        )
        if (!nic) {
          return { ip, tooltip: this.$t('monitor.clickToCopy') as string }
        }
        const parts: string[] = [nic.name]
        const matchingCidr = Array.isArray(nic.cidrs)
          ? nic.cidrs.find((c) => c === ip || c.startsWith(`${ip}/`))
          : undefined
        if (matchingCidr) parts.push(matchingCidr)
        else if (nic.netmask && ip.includes('.')) parts.push(`Mask: ${nic.netmask}`)
        if (nic.mac) parts.push(`MAC: ${nic.mac}`)
        if (nic.speedMbps && nic.speedMbps > 0) parts.push(`${nic.speedMbps} Mbps`)
        return {
          ip,
          nic: nic.name,
          tooltip: parts.join(' · '),
        }
      })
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
    selectedGpus(): MonitorGpuMetric[] {
      return this.selectedNode?.latestMetrics?.gpus ?? []
    },
    selectedMaxGpuPercent(): number | null {
      const usages = this.selectedGpus
        .map((g) => g.usagePercent)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      return usages.length > 0 ? Math.max(...usages) : null
    },
    hasGpuUsage(): boolean {
      return this.selectedGpus.some((g) => g.usagePercent !== undefined)
    },
    hasGpuMemory(): boolean {
      return this.selectedGpus.some((g) => g.memoryTotalBytes !== undefined || g.memoryUsedBytes !== undefined)
    },
    hasGpuTemp(): boolean {
      return this.selectedGpus.some((g) => g.temperatureC !== undefined)
    },
    hasGpuPower(): boolean {
      return this.selectedGpus.some((g) => g.powerDrawW !== undefined || g.powerLimitW !== undefined)
    },
    hasGpuFan(): boolean {
      return this.selectedGpus.some((g) => g.fanSpeedPercent !== undefined)
    },
    hasGpuClock(): boolean {
      return this.selectedGpus.some((g) => g.clockGraphicsMhz !== undefined || g.clockMemoryMhz !== undefined)
    },
    gpuSubText(): string {
      const gpus = this.selectedGpus
      const parts = [`${gpus.length} ${this.$t('monitor.metricGpus')}`]
      const totalVram = gpus.reduce((sum, g) => sum + (g.memoryTotalBytes ?? 0), 0)
      const usedVram = gpus.reduce((sum, g) => sum + (g.memoryUsedBytes ?? 0), 0)
      if (totalVram > 0 && gpus.some((g) => g.memoryUsedBytes !== undefined)) {
        parts.push(`${formatBytes(usedVram)} / ${formatBytes(totalVram)}`)
      } else if (usedVram > 0) {
        parts.push(formatBytes(usedVram))
      } else if (totalVram > 0) {
        parts.push(formatBytes(totalVram))
      }
      const temps = gpus
        .map((g) => g.temperatureC)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      if (temps.length > 0) {
        parts.push(`${Math.max(...temps).toFixed(0)}°C`)
      }
      return parts.join(' · ')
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
      const parts = [`${this.selectedNetworks.length} ${this.$t('monitor.colInterface')}`]
      if (this.selectedNodeIps.length > 0) {
        parts.push(`${this.selectedNodeIps.length} IP`)
      }
      const sockets = this.selectedNode?.latestMetrics?.sockets
      if (sockets) {
        parts.push(`TCP Est ${sockets.tcpEstablished}`)
      }
      return parts.join(' · ')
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
    selectedPorts(): MonitorPortMetric[] {
      return this.selectedNode?.latestMetrics?.ports ?? []
    },
    hasSelectedPortInfo(): boolean {
      return Array.isArray(this.selectedNode?.latestMetrics?.ports)
    },
    selectedPortText(): string {
      if (!this.hasSelectedPortInfo) return ''
      const summary = countActivePorts(this.selectedPorts)
      return `${summary.total} (TCP:${summary.tcp} · UDP:${summary.udp})`
    },
    hasSystemOverview(): boolean {
      return Boolean(
        this.selectedLoadText ||
        this.selectedSwapText ||
        this.selectedProcessText ||
        this.selectedFdText ||
        this.selectedSocketText ||
        this.selectedPortText,
      )
    },
    historyTimestamps(): number[] {
      return this.history.map((point) => point.ts)
    },
    cpuMemSeries(): MonitorTrendSeries[] {
      const series: MonitorTrendSeries[] = [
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
      if (this.history.some((point) => point.maxGpuPercent !== null && point.maxGpuPercent !== undefined)) {
        series.push({
          name: this.$t('monitor.gpuSeries') as string,
          color: '#8b5cf6',
          data: this.history.map((point) => point.maxGpuPercent ?? null),
        })
      }
      return series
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
    bucketTopics(): string[] {
      if (!this.selectedBucket) return []
      return Array.from(new Set(this.selectedBucket.messages.map((m) => m.topic))).sort()
    },
    filteredBucketMessages(): MonitorTimelineMessage[] {
      if (!this.selectedBucket) return []
      if (!this.timelineTopicFilter) return this.selectedBucket.messages
      return this.selectedBucket.messages.filter((m) => m.topic === this.timelineTopicFilter)
    },
    bucketHasEncrypted(): boolean {
      return Boolean(this.selectedBucket?.messages.some((m) => m.encrypted))
    },
    selectedBucketIndex(): number {
      if (!this.selectedBucket) return -1
      return this.timelineBuckets.findIndex((b) => b.startTs === this.selectedBucket?.startTs)
    },
    canGoPrevBucket(): boolean {
      return this.selectedBucketIndex > 0
    },
    canGoNextBucket(): boolean {
      return this.selectedBucketIndex >= 0 && this.selectedBucketIndex < this.timelineBuckets.length - 1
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
    nodeKeyOf(node: NodeSnapshot): string {
      return node.key || makeNodeKey(node.sourceId, node.nodeId)
    },
    isSourceRunning(sourceId: string): boolean {
      const st = this.sourceRuntimeOf(sourceId).status
      return st === 'running' || st === 'connecting'
    },
    sourceRuntimeOf(sourceId: string): ConsumerSourceRuntimeState {
      return (
        this.sourcesRuntime[sourceId] || {
          sourceId,
          connectionId: '',
          enabled: true,
          status: 'stopped',
          receivedCount: 0,
          ignoredCount: 0,
          lastMessageAt: null,
          lastError: null,
          subscribedTopics: [],
        }
      )
    },
    sourceDotStatus(status: string): string {
      if (status === 'running') return 'online'
      if (status === 'connecting') return 'stale'
      return 'offline'
    },
    sourceTagType(status: string): string {
      if (status === 'running') return 'success'
      if (status === 'connecting') return 'warning'
      if (status === 'error') return 'danger'
      return 'info'
    },
    sourceRunStatusLabel(status: string): string {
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
    sourceConnectionOf(sourceId?: string): string {
      if (!sourceId) return ''
      const src = this.sources.find((s) => s.id === sourceId)
      return src ? src.connectionId : ''
    },
    formatSourceLabel(sourceId?: string, fallbackLabel?: string): string {
      if (!sourceId) return fallbackLabel || ''
      const src = this.sources.find((s) => s.id === sourceId)
      const connLabel = src ? this.formatConnectionLabel(src.connectionId) : ''
      return fallbackLabel && !connLabel ? fallbackLabel : connLabel || fallbackLabel || sourceId
    },
    formatSourceShortLabel(node: NodeSnapshot): string {
      if (node.sourceLabel) return node.sourceLabel
      return this.formatSourceLabel(node.sourceId, node.sourceLabel)
    },
    formatConnectionLabel(connectionId: string): string {
      if (!connectionId) return '—'
      const conn = this.connectionMap[connectionId]
      if (!conn) return connectionId
      if (conn.name && conn.host) return `${conn.name}@${conn.host}`
      return conn.name || conn.host || connectionId
    },
    toggleSourceFilter(sourceId: string) {
      this.sourceFilterId = this.sourceFilterId === sourceId ? '' : sourceId
      const nextList = this.filteredNodes
      if (nextList.length && !nextList.some((n) => this.nodeKeyOf(n) === this.selectedNodeKey)) {
        this.selectNode(nextList[0])
      } else {
        this.loadHistory()
      }
    },
    openSourceEditor(source?: ConsumerSourceConfig) {
      this.editingSource = source ? JSON.parse(JSON.stringify(source)) : null
      this.sourceDialogVisible = true
    },
    async handleSourceSaved() {
      await this.loadState()
    },
    async handleGlobalTopicsChange(payload: { customTopics: string[] }) {
      const nextCustom = Array.from(new Set(payload.customTopics || []))
      try {
        await ipcRenderer.invoke('monitor:saveConsumerConfig', { customTopics: nextCustom })
        this.config.customTopics = [...nextCustom]
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
        // Trigger prop reference update so dialog re-syncs its local list from persisted state.
        await this.loadState()
        this.config.customTopics = [...(this.config.customTopics || [])]
      }
    },
    handleCustomTopicsUpdated(nextCustom: string[] | null) {
      if (nextCustom) {
        this.config.customTopics = [...nextCustom]
      } else {
        this.config.customTopics = [...(this.config.customTopics || [])]
      }
    },

    async handleToggleSourceEnabled(source: ConsumerSourceConfig, enabled: boolean) {
      this.sourceToggleLoading = { ...this.sourceToggleLoading, [source.id]: true }
      try {
        if (enabled) {
          await ipcRenderer.invoke('monitor:startConsumerSources', [source.id])
        } else {
          await ipcRenderer.invoke('monitor:stopConsumerSources', [source.id])
        }
        await this.loadState()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.sourceToggleLoading = { ...this.sourceToggleLoading, [source.id]: false }
      }
    },
    async handleDeleteSource(source: ConsumerSourceConfig) {
      const label = this.formatConnectionLabel(source.connectionId)
      try {
        await this.$confirm(
          this.$t('monitor.deleteSourceConfirm', { label }) as string,
          this.$t('common.warning') as string,
          { type: 'warning' },
        )
        await ipcRenderer.invoke('monitor:deleteConsumerSource', source.id)
        if (this.sourceFilterId === source.id) this.sourceFilterId = ''
        this.$message.success(this.$t('common.deleteSuccess') as string)
        await this.loadState()
      } catch (err) {
        if (err === 'cancel' || err === 'close') return
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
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
    nodeIpsOf(node: NodeSnapshot): string[] {
      const explicit = extractHostIpsFromMetrics({
        ip: node.ip,
        ips: [
          ...(node.ips ?? []),
          ...(node.latestMetrics?.ip ? [node.latestMetrics.ip] : []),
          ...(node.latestMetrics?.ips ?? []),
        ],
        network: node.latestMetrics?.network,
      })
      return explicit.ips ?? []
    },
    nodePrimaryIp(node: NodeSnapshot): string {
      return this.nodeIpsOf(node)[0] ?? ''
    },
    formatInterfaceTooltip(row: MonitorNetworkMetric): string {
      const parts: string[] = []
      if (row.description && row.description !== row.name) parts.push(row.description)
      if (row.operStatus && row.operStatus !== 'unknown') parts.push(row.operStatus.toUpperCase())
      if (row.speedMbps && row.speedMbps > 0) parts.push(`${row.speedMbps} Mbps`)
      return parts.join(' · ')
    },
    formatGpuTooltip(row: MonitorGpuMetric): string {
      const parts: string[] = [row.name]
      if (row.vendor) parts.push(row.vendor)
      if (row.pciBusId) parts.push(`PCI: ${row.pciBusId}`)
      if (row.driverVersion) parts.push(`Driver: ${row.driverVersion}`)
      if (row.uuid) parts.push(`UUID: ${row.uuid}`)
      return parts.join(' · ')
    },
    formatGpuVram(row: MonitorGpuMetric): string {
      if (row.memoryUsedBytes !== undefined && row.memoryTotalBytes !== undefined && row.memoryTotalBytes > 0) {
        return `${formatBytes(row.memoryUsedBytes)} / ${formatBytes(row.memoryTotalBytes)}`
      }
      if (row.memoryUsedBytes !== undefined) {
        return formatBytes(row.memoryUsedBytes)
      }
      if (row.memoryTotalBytes !== undefined && row.memoryTotalBytes > 0) {
        return formatBytes(row.memoryTotalBytes)
      }
      return ''
    },
    formatGpuPower(row: MonitorGpuMetric): string {
      if (row.powerDrawW !== undefined && row.powerLimitW !== undefined) {
        return `${row.powerDrawW.toFixed(1)} / ${row.powerLimitW.toFixed(0)}W`
      }
      if (row.powerDrawW !== undefined) {
        return `${row.powerDrawW.toFixed(1)}W`
      }
      if (row.powerLimitW !== undefined) {
        return `/ ${row.powerLimitW.toFixed(0)}W`
      }
      return '—'
    },
    formatGpuClocks(row: MonitorGpuMetric): string {
      if (row.clockGraphicsMhz !== undefined && row.clockMemoryMhz !== undefined) {
        return `${row.clockGraphicsMhz} / ${row.clockMemoryMhz} MHz`
      }
      if (row.clockGraphicsMhz !== undefined) {
        return `${row.clockGraphicsMhz} MHz`
      }
      if (row.clockMemoryMhz !== undefined) {
        return `${row.clockMemoryMhz} MHz`
      }
      return '—'
    },
    formatInterfaceIpLines(row: MonitorNetworkMetric): Array<{ label: string; copyValue: string; isV6: boolean }> {
      const cidrs = Array.isArray(row.cidrs) ? row.cidrs : []
      const findCidr = (ip: string): string | undefined => {
        const match = cidrs.find((c) => c === ip || c.startsWith(`${ip}/`))
        if (match) return match
        if (row.cidr && (row.cidr === ip || row.cidr.startsWith(`${ip}/`))) return row.cidr
        return undefined
      }
      const v4s: string[] = []
      const seenV4 = new Set<string>()
      for (const ip of [...(row.ipv4s ?? []), ...(row.ip ? [row.ip] : [])]) {
        const val = typeof ip === 'string' ? ip.trim() : ''
        if (val && !seenV4.has(val)) {
          seenV4.add(val)
          v4s.push(val)
        }
      }
      const v6All: string[] = []
      const seenV6 = new Set<string>()
      for (const ip of [...(row.ipv6s ?? []), ...(row.ipv6 ? [row.ipv6] : [])]) {
        const val = typeof ip === 'string' ? ip.trim() : ''
        if (val && !seenV6.has(val)) {
          seenV6.add(val)
          v6All.push(val)
        }
      }
      const v6Global = v6All.filter((ip) => !isLinkLocalIpv6(ip) && ip !== '::1')
      const lines: Array<{ label: string; copyValue: string; isV6: boolean }> = v4s.map((ip) => ({
        label: findCidr(ip) || ip,
        copyValue: ip,
        isV6: false,
      }))
      const v6ToShow = v6Global.length > 0 ? v6Global : lines.length === 0 ? v6All : []
      for (const ip of v6ToShow) {
        lines.push({ label: findCidr(ip) || ip, copyValue: ip, isV6: true })
      }
      return lines
    },
    formatInterfaceIpTooltip(row: MonitorNetworkMetric): string {
      const parts: string[] = []
      if (row.ipv4s && row.ipv4s.length > 0) parts.push(`IPv4: ${row.ipv4s.join(', ')}`)
      else if (row.ip) parts.push(`IPv4: ${row.ip}`)
      if (row.netmask) parts.push(`Mask: ${row.netmask}`)
      if (row.cidrs && row.cidrs.length > 0) parts.push(`CIDR: ${row.cidrs.join(', ')}`)
      else if (row.cidr && row.cidr !== row.ip) parts.push(`CIDR: ${row.cidr}`)
      if (row.ipv6s && row.ipv6s.length > 0) parts.push(`IPv6: ${row.ipv6s.join(', ')}`)
      else if (row.ipv6) parts.push(`IPv6: ${row.ipv6}`)
      if (parts.length <= 1 && !row.ipv6 && !row.netmask) return ''
      return parts.join(' · ')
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
    formatTimelineMessageBody(msg: MonitorTimelineMessage): string {
      const source = this.timelineInspectDecrypted && msg.decryptedPayload ? msg.decryptedPayload : msg.rawPayload
      try {
        return JSON.stringify(JSON.parse(source), null, 2)
      } catch {
        return source
      }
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
    async loadState() {
      try {
        const { connectionService } = useServices()
        const [state, connections] = await Promise.all([
          ipcRenderer.invoke('monitor:getState') as Promise<MonitorStatePayload>,
          connectionService.getAll().catch(() => [] as ConnectionModel[]),
        ])
        const connMap: Record<string, ConnectionModel> = {}
        for (const conn of connections || []) {
          if (conn.id) connMap[conn.id] = conn
        }
        this.connectionMap = connMap
        this.producers = state.producers || []
        this.producerRuntimes = state.producerRuntimes || {}
        this.sources = state.consumerSources || []
        this.sourcesRuntime = state.consumerSourcesRuntime || {}
        this.runtime = state.consumerRuntime || this.runtime
        this.config = {
          ...getDefaultConsumerConfig(),
          ...state.consumerConfig,
        }
        this.replaceNodes(state.nodes || [])
        if (this.sourceFilterId && !this.sources.some((s) => s.id === this.sourceFilterId)) {
          this.sourceFilterId = ''
        }
        const list = this.filteredNodes
        if (!list.some((n) => this.nodeKeyOf(n) === this.selectedNodeKey)) {
          this.selectedNodeKey = list[0] ? this.nodeKeyOf(list[0]) : ''
        }
        await Promise.all([this.loadHistory(), this.loadWindowMessages()])
        if (this.messagesDialogVisible) await this.loadMessages()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
    replaceNodes(nodes: NodeSnapshot[]) {
      // An open timeline dialog keeps its own bucket objects, separate from the live list.
      const next = new Map(nodes.map((node) => [this.nodeKeyOf(node), node]))
      const invalidate = this.nodes.some((old) => {
        const node = next.get(this.nodeKeyOf(old))
        return (
          !node ||
          (node.decryptState !== old.decryptState && (node.decryptState === 'locked' || node.decryptState === 'failed'))
        )
      })
      if (invalidate) {
        this.detailRevision++
        this.history = []
        this.nodeMessages = []
        this.windowMessages = []
        this.timelineBuckets = []
        this.selectedBucket = null
        this.timelineDetailVisible = false
      }
      this.nodes = nodes
    },
    async loadWindowMessages() {
      const revision = this.detailRevision
      try {
        const messages = await ipcRenderer.invoke('monitor:getWindowMessages', this.config.windowMinutes)
        if (revision !== this.detailRevision) return
        this.windowMessages = messages
        this.timelineNowTs = Date.now()
      } catch {
        this.windowMessages = []
      }
    },
    openBucketDetailDialog(bucket: TimelineBucket, nonEmptyBuckets: TimelineBucket[]) {
      this.selectedBucket = bucket
      this.timelineBuckets = nonEmptyBuckets
      this.timelineTopicFilter = ''
      this.timelineInspectDecrypted = true
      this.timelineDetailVisible = true
    },
    navigateBucket(delta: -1 | 1) {
      const nextIdx = this.selectedBucketIndex + delta
      if (nextIdx >= 0 && nextIdx < this.timelineBuckets.length) {
        this.selectedBucket = this.timelineBuckets[nextIdx]
        if (this.timelineTopicFilter && !this.bucketTopics.includes(this.timelineTopicFilter)) {
          this.timelineTopicFilter = ''
        }
      }
    },
    async loadHistory() {
      const node = this.selectedNode
      if (!node || node.decryptState === 'locked' || node.decryptState === 'failed') {
        this.history = []
        return
      }
      try {
        const revision = this.detailRevision
        const history = await ipcRenderer.invoke(
          'monitor:getNodeHistory',
          node.nodeId,
          this.config.windowMinutes,
          node.sourceId || '',
          this.nodeKeyOf(node),
        )
        if (
          revision === this.detailRevision &&
          this.selectedNode &&
          this.nodeKeyOf(this.selectedNode) === this.nodeKeyOf(node)
        )
          this.history = history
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
        const revision = this.detailRevision
        const messages = await ipcRenderer.invoke(
          'monitor:getNodeMessages',
          node.nodeId,
          node.sourceId || '',
          this.nodeKeyOf(node),
        )
        if (
          revision === this.detailRevision &&
          this.selectedNode &&
          this.nodeKeyOf(this.selectedNode) === this.nodeKeyOf(node)
        )
          this.nodeMessages = messages
      } catch {
        this.nodeMessages = []
      }
    },
    async openMessagesDialog() {
      this.inspectDecrypted = true
      this.messagesDialogVisible = true
      await this.loadMessages()
    },
    async selectNode(node: NodeSnapshot) {
      this.selectedNodeKey = this.nodeKeyOf(node)
      await this.loadHistory()
      if (this.messagesDialogVisible) await this.loadMessages()
    },
    async handleTimelineWindowSelect(windowMinutes: MonitorWindowMinutes) {
      if (this.config.windowMinutes === windowMinutes) return
      this.config.windowMinutes = windowMinutes
      await this.handleWindowChange()
    },
    async handleWindowChange() {
      try {
        await ipcRenderer.invoke('monitor:saveConsumerConfig', { windowMinutes: this.config.windowMinutes })
      } catch {
        // Still reload.
      }
      await Promise.all([this.loadHistory(), this.loadWindowMessages()])
    },
    activateMonitor() {
      if (this.isViewActive) return
      this.isViewActive = true
      if (!this.subscribed) {
        ipcRenderer.send('monitor:subscribe')
        this.subscribed = true
      }
      ipcRenderer.on('monitor:update', this.onMonitorUpdate)
      document.addEventListener('visibilitychange', this.onVisibilityChange)
      this.loadState()
      this.windowRefreshTimer = setInterval(() => {
        if (!document.hidden && this.isViewActive && (this.isActive || this.activeSourceCount > 0)) {
          this.loadWindowMessages()
        }
      }, 3000)
    },
    deactivateMonitor() {
      if (!this.isViewActive && !this.subscribed && !this.windowRefreshTimer && !this.windowMessagesReloadTimer) return
      this.isViewActive = false
      if (this.windowRefreshTimer) {
        clearInterval(this.windowRefreshTimer)
        this.windowRefreshTimer = null
      }
      if (this.windowMessagesReloadTimer) {
        clearTimeout(this.windowMessagesReloadTimer)
        this.windowMessagesReloadTimer = null
      }
      ipcRenderer.removeListener('monitor:update', this.onMonitorUpdate)
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
      if (this.subscribed) {
        ipcRenderer.send('monitor:unsubscribe')
        this.subscribed = false
      }
    },
    scheduleWindowMessagesReload() {
      if (document.hidden || !this.isViewActive || this.windowMessagesReloadTimer) return
      this.windowMessagesReloadTimer = setTimeout(() => {
        this.windowMessagesReloadTimer = null
        if (!document.hidden && this.isViewActive) {
          this.loadWindowMessages()
        }
      }, 1000)
    },
    onMonitorUpdate(_event: unknown, payload: MonitorUpdateEvent) {
      if (payload.consumerRuntime) this.runtime = payload.consumerRuntime
      if (payload.consumerSourcesRuntime) this.sourcesRuntime = payload.consumerSourcesRuntime
      if (payload.consumerSources) {
        this.sources = payload.consumerSources
        if (this.sourceFilterId && !this.sources.some((s) => s.id === this.sourceFilterId)) {
          this.sourceFilterId = ''
        }
      }
      if (payload.producerRuntimes) {
        this.producerRuntimes = payload.producerRuntimes
      }
      if (payload.nodes) {
        const prevSelectedKey = this.selectedNodeKey
        this.replaceNodes(payload.nodes)
        const list = this.filteredNodes
        if (!list.some((n) => this.nodeKeyOf(n) === this.selectedNodeKey)) {
          this.selectedNodeKey = list[0] ? this.nodeKeyOf(list[0]) : ''
        }
        if (payload.historyReset || this.selectedNodeKey !== prevSelectedKey) {
          this.loadHistory()
        } else if (
          payload.historyDeltas &&
          this.selectedNode &&
          this.selectedNode.decryptState !== 'locked' &&
          this.selectedNode.decryptState !== 'failed'
        ) {
          const delta = payload.historyDeltas[this.nodeKeyOf(this.selectedNode)]
          if (delta && delta.length > 0) {
            this.history = mergeNodeHistoryPoints(this.history, delta, this.config.windowMinutes)
          }
        }
        this.scheduleWindowMessagesReload()
        if (this.messagesDialogVisible) this.loadMessages()
      } else if (payload.historyReset) {
        this.loadHistory()
        this.scheduleWindowMessagesReload()
      }
    },
    onVisibilityChange() {
      if (!document.hidden && this.isViewActive) this.loadState()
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
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  padding-right: 2px;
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
    }
    .toolbar-group {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px 14px;
      flex: 1;
      min-width: 0;
    }
    .toolbar-actions {
      display: inline-flex;
      align-items: center;
      justify-content: flex-end;
      flex-wrap: nowrap;
      gap: 12px;
      margin-left: auto;
      flex-shrink: 0;
    }
    .received-stats {
      font-size: 12px;
      color: var(--color-text-light);
    }
  }

  .sources-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-title);
  }
  .sources-grid-wrap {
    max-height: 310px;
    overflow-y: auto;
    padding: 2px;
  }
  .sources-grid {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 12px;
  }
  .source-card {
    width: 170px;
    flex: 0 0 170px;
    aspect-ratio: 5 / 7;
    box-sizing: border-box;
    border: 1px solid var(--color-border-default);
    border-radius: 10px;
    padding: 12px 12px 10px;
    background: var(--color-bg-primary);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: hidden;
    transition:
      border-color 0.15s ease,
      background-color 0.15s ease;
    &:hover {
      border-color: var(--color-main-green);
      background: var(--color-bg-item);
    }
    &.is-filter-active {
      border-color: var(--color-main-green);
      box-shadow: 0 0 0 1px var(--color-main-green) inset;
      background: var(--color-bg-item);
    }
    &.is-error {
      border-color: var(--monitor-danger-border);
    }
    .source-card-head {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      .source-status-tag {
        margin-left: auto;
      }
    }
    .source-card-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--color-text-title);
      line-height: 1.4;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
      min-height: 2.8em;
    }
    .source-card-topics {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 5px;
      flex: 1;
      min-height: 0;
      overflow: hidden;
      .source-topic-tag {
        max-width: 100%;
        :deep(.el-tag__content) {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          display: block;
        }
      }
      .topic-more-count {
        font-size: 11px;
        color: var(--color-text-light);
      }
    }
    .source-card-stats {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 11px;
      line-height: 1.4;
      color: var(--color-text-light);
      .source-err-text {
        color: var(--color-minor-red);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
    .source-card-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding-top: 8px;
      border-top: 1px solid var(--color-border-default);
      .source-switch-wrap {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
      }
      .source-btn-group {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        .el-button + .el-button {
          margin-left: 2px;
        }
        .el-button {
          padding: 4px 2px;
        }
      }
    }
  }
  .sources-empty-hint {
    font-size: 12px;
    line-height: 1.5;
    color: var(--color-text-light);
    background: var(--color-bg-primary);
    border: 1px dashed var(--color-border-default);
    border-radius: 6px;
    padding: 10px 12px;
  }
  .node-card-source {
    margin-top: 6px;
    font-size: 11px;
    color: var(--color-text-light);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .monitor-empty {
    flex: none;
    min-height: 260px;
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
    flex: none;
    display: flex;
    align-items: stretch;
    gap: 12px;
    height: 560px;
    min-height: 480px;
    margin-bottom: 4px;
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
      transition:
        background 0.15s ease,
        border-color 0.15s ease;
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
      .node-card-ip {
        margin-top: 4px;
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: var(--color-text-light);
        .node-ip-text {
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .node-ip-more {
          flex-shrink: 0;
          padding: 0 5px;
          line-height: 16px;
          border-radius: 4px;
          background: var(--color-bg-tags);
          border: 1px solid var(--color-border-default);
          color: var(--color-text-default);
          font-size: 10px;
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
      .node-ip-row {
        margin-top: 8px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        .node-ip-label {
          font-size: 11px;
          font-weight: 500;
          color: var(--color-text-light);
          margin-right: 2px;
        }
        .node-ip-chip {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 1px 7px;
          border-radius: 4px;
          background: var(--color-bg-tags);
          border: 1px solid var(--color-border-default);
          font-size: 11px;
          line-height: 18px;
          cursor: pointer;
          transition: border-color 0.15s ease;
          &:hover {
            border-color: var(--color-main-green);
          }
          .ip-chip-nic {
            color: var(--color-text-light);
          }
          .ip-chip-addr {
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            color: var(--color-text-default);
          }
        }
      }
    }
    .nic-name-cell {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      .nic-status-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex-shrink: 0;
        &.is-up {
          background: var(--color-main-green);
        }
        &.is-down {
          background: #a2a9b0;
        }
      }
      .nic-name-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
    .nic-ip-stack {
      display: flex;
      flex-direction: column;
      gap: 2px;
      .nic-ip-line {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        line-height: 1.35;
        color: var(--color-text-default);
        cursor: pointer;
        word-break: break-all;
        &:hover {
          color: var(--color-main-green);
        }
        &.is-v6 {
          font-size: 11px;
          color: var(--color-text-light);
        }
      }
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      &.has-gpu {
        grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      }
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
    .gpu-model-cell {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
      color: var(--color-text-default);
    }
    .gpu-vram-cell {
      display: flex;
      flex-direction: column;
      gap: 3px;
      .gpu-vram-text {
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: var(--color-text-default);
      }
      .gpu-vram-bar {
        height: 4px;
        border-radius: 2px;
        background: var(--color-border-default);
        overflow: hidden;
      }
      .gpu-vram-fill {
        height: 100%;
        border-radius: 2px;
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
      .locked-actions {
        margin: 4px 0 12px;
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
.timeline-detail-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 12px;
  .detail-meta,
  .detail-actions {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .detail-range {
    font-size: 13px;
    font-weight: 600;
    color: var(--color-text-title);
    font-family: monospace;
  }
  .toggle-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--color-text-default);
    margin-right: 4px;
  }
}
.detail-topic-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
  .topic-filter-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--color-border-default);
    background: var(--color-bg-primary);
    color: var(--color-text-default);
    font-size: 11.5px;
    line-height: 1.3;
    cursor: pointer;
    transition:
      border-color 0.15s ease,
      background 0.15s ease,
      color 0.15s ease;
    .chip-label {
      max-width: 300px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: monospace;
    }
    .chip-count {
      font-size: 10.5px;
      color: var(--color-text-light);
    }
    &:hover {
      border-color: var(--color-main-green);
      color: var(--color-main-green);
    }
    &.active {
      border-color: var(--color-main-green);
      background: var(--color-light-green);
      color: var(--color-main-green);
      font-weight: 500;
      .chip-count {
        color: var(--color-main-green);
      }
    }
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
        &--copy {
          cursor: pointer;
          &:hover {
            color: var(--color-main-green);
          }
        }
      }
      .msg-node-tag {
        flex-shrink: 0;
      }
      .msg-size {
        font-size: 11px;
        color: var(--color-text-light);
        flex-shrink: 0;
      }
      .msg-time {
        font-size: 11px;
        color: var(--color-text-light);
        flex-shrink: 0;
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

<style lang="scss">
.monitor-topic-popper {
  .el-select-dropdown__item {
    color: var(--color-text-default);
    &.hover,
    &:hover {
      background-color: var(--color-bg-item);
    }
    &.selected {
      color: var(--color-main-green);
    }
  }
  .topic-option-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    min-width: 0;
  }
  .topic-option-value {
    font-family: monospace;
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .topic-option-meta {
    font-size: 11px;
    color: var(--color-text-light);
    white-space: nowrap;
    flex-shrink: 0;
  }
}
</style>

<template>
  <div class="monitor-board">
    <div class="board-toolbar">
      <div class="toolbar-left">
        <el-select
          v-model="sourceFilterId"
          size="small"
          class="filter-select"
          :placeholder="$t('monitor.boardAllSources')"
        >
          <el-option value="" :label="$t('monitor.boardAllSources')" />
          <el-option
            v-for="src in sources"
            :key="src.id"
            :value="src.id"
            :label="formatSourceLabel(src.id, src.label)"
          />
        </el-select>

        <el-select
          v-model="platformFilter"
          size="small"
          class="filter-select filter-select--sm"
          :placeholder="$t('monitor.boardAllPlatforms')"
        >
          <el-option value="" :label="$t('monitor.boardAllPlatforms')" />
          <el-option value="win32" label="Windows" />
          <el-option value="linux" label="Linux" />
          <el-option value="darwin" label="macOS" />
        </el-select>

        <el-select
          v-if="filteredNodes.length > 0"
          v-model="selectedNodeKey"
          size="small"
          filterable
          class="filter-select filter-select--host"
          :placeholder="$t('monitor.boardSelectHost')"
        >
          <el-option
            v-for="node in filteredNodes"
            :key="nodeKeyOf(node)"
            :value="nodeKeyOf(node)"
            :label="formatHostOptionLabel(node)"
          />
        </el-select>

        <el-select
          v-model="windowMinutes"
          size="small"
          class="filter-select filter-select--sm"
          @change="handleWindowChange"
        >
          <el-option :value="0" :label="$t('monitor.windowRealtime')" />
          <el-option :value="1" label="1m" />
          <el-option :value="5" label="5m" />
          <el-option :value="15" label="15m" />
          <el-option :value="60" label="1h" />
        </el-select>
      </div>

      <div class="toolbar-right">
        <div v-if="filteredNodes.length > 0" class="status-pills">
          <span class="status-pill is-online">{{
            $t('monitor.boardOnlineCount', { count: statusCounts.online })
          }}</span>
          <span v-if="statusCounts.stale > 0" class="status-pill is-stale">{{
            $t('monitor.boardStaleCount', { count: statusCounts.stale })
          }}</span>
          <span v-if="statusCounts.offline > 0" class="status-pill is-offline">{{
            $t('monitor.boardOfflineCount', { count: statusCounts.offline })
          }}</span>
        </div>

        <el-button
          v-if="sources.length > 0 && !hasActiveSources"
          type="primary"
          size="small"
          icon="el-icon-video-play"
          :loading="startingSources"
          @click="handleStartAllSources"
        >
          {{ $t('monitor.boardStartMonitoring') }}
        </el-button>

        <el-button size="small" icon="el-icon-setting" @click="goToDashboard">
          {{ $t('monitor.boardManageSources') }}
        </el-button>
      </div>
    </div>

    <div v-if="filteredNodes.length === 0" class="board-empty">
      <i class="iconfont icon-server empty-icon"></i>
      <div class="empty-title">{{ emptyStateTitle }}</div>
      <div class="empty-desc">{{ emptyStateDesc }}</div>
      <div class="empty-actions">
        <el-button
          v-if="sources.length > 0 && !hasActiveSources"
          type="primary"
          size="small"
          icon="el-icon-video-play"
          :loading="startingSources"
          @click="handleStartAllSources"
        >
          {{ $t('monitor.boardStartMonitoring') }}
        </el-button>
        <el-button size="small" @click="goToDashboard">
          {{ $t('monitor.boardGoToDashboard') }}
        </el-button>
      </div>
    </div>

    <div v-else class="board-content">
      <!-- Row 1: Resource Overview -->
      <section class="board-section">
        <div
          :class="['section-bar', { 'is-expanded': overviewExpanded }]"
          @click="overviewExpanded = !overviewExpanded"
        >
          <div class="section-bar-left">
            <el-icon :class="['section-caret', { 'is-expanded': overviewExpanded }]"><el-icon-arrow-right /></el-icon>
            <span class="section-title">{{ $t('monitor.boardSectionOverview') }}</span>
            <span v-if="selectedNode" class="section-badge">
              {{ $t('monitor.boardCurrentHost') }}: {{ selectedNode.hostname }}
              <template v-if="nodePrimaryIp(selectedNode)"> · {{ nodePrimaryIp(selectedNode) }}</template>
            </span>
          </div>
          <span class="section-hint">{{ $t('monitor.boardClickRowHint') }}</span>
        </div>

        <div v-show="overviewExpanded" class="section-body">
          <div class="panel-card host-table-card">
            <div class="panel-header">
              <span class="panel-title">{{ $t('monitor.boardHostTableTitle') }} ({{ filteredNodes.length }})</span>
            </div>
            <el-table
              ref="hostTable"
              :data="filteredNodes"
              size="small"
              border
              highlight-current-row
              :row-key="nodeKeyOf"
              :row-class-name="hostRowClassName"
              class="host-overview-table"
              @row-click="handleRowClick"
            >
              <el-table-column :label="$t('monitor.colStatus')" width="78" align="center" fixed="left">
                <template #default="{ row }">
                  <el-tag size="small" :type="nodeTagType(row.status)">
                    {{ nodeStatusLabel(row.status) }}
                  </el-tag>
                </template>
              </el-table-column>

              <el-table-column
                prop="hostname"
                :label="$t('monitor.boardColHost')"
                min-width="175"
                sortable
                fixed="left"
              >
                <template #default="{ row }">
                  <div class="host-name-cell">
                    <span :class="['status-dot', `is-${row.status}`]"></span>
                    <span class="host-name-text" :title="row.hostname">{{ row.hostname }}</span>
                    <span class="host-os-pill">{{ platformShortLabel(row.platform) }}</span>
                  </div>
                </template>
              </el-table-column>

              <el-table-column :label="$t('monitor.boardColIp')" min-width="155">
                <template #default="{ row }">
                  <div v-if="nodePrimaryIp(row)" class="host-ip-cell">
                    <span class="host-ip-link" @click.stop="handleIpClick(row)">{{ nodePrimaryIp(row) }}</span>
                    <el-tooltip v-if="nodeIpsOf(row).length > 1" placement="top" :content="nodeIpsOf(row).join(' · ')">
                      <span class="host-ip-more">+{{ nodeIpsOf(row).length - 1 }}</span>
                    </el-tooltip>
                  </div>
                  <span v-else class="cell-muted">—</span>
                </template>
              </el-table-column>

              <el-table-column :label="$t('monitor.boardColOs')" min-width="185">
                <template #default="{ row }">
                  <el-tooltip v-if="row.osVersion" placement="top" :content="formatOsTooltip(row)">
                    <span class="ellipsis-cell">{{ row.osVersion }}</span>
                  </el-tooltip>
                  <span v-else class="cell-muted">—</span>
                </template>
              </el-table-column>

              <el-table-column
                prop="uptimeSec"
                :label="$t('monitor.boardColUptime')"
                width="108"
                sortable
                align="right"
              >
                <template #default="{ row }">
                  <span class="mono-cell">{{ formatUptimeShort(row.uptimeSec) }}</span>
                </template>
              </el-table-column>

              <el-table-column
                :label="$t('monitor.boardColCores')"
                width="100"
                align="center"
                sortable
                :sort-method="sortByCores"
              >
                <template #default="{ row }">
                  <span class="mono-cell">{{ cpuCoresOf(row) || '—' }}</span>
                </template>
              </el-table-column>

              <el-table-column :label="$t('monitor.boardColCpuFreq')" width="98" align="center">
                <template #default="{ row }">
                  <span class="mono-cell">{{ formatCpuFreq(row) }}</span>
                </template>
              </el-table-column>

              <el-table-column
                prop="cpuPercent"
                :label="$t('monitor.boardColCpuUsage')"
                width="116"
                sortable
                align="center"
              >
                <template #default="{ row }">
                  <span
                    :class="[
                      'heat-cell',
                      heatLevelClass(row.cpuPercent, config.thresholds.cpuWarn, config.thresholds.cpuDanger),
                    ]"
                  >
                    {{ formatPercent(row.cpuPercent) }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column
                prop="memTotalBytes"
                :label="$t('monitor.boardColTotalMem')"
                width="98"
                sortable
                align="right"
              >
                <template #default="{ row }">
                  <span class="mono-cell">{{ formatBytesSafe(row.memTotalBytes) }}</span>
                </template>
              </el-table-column>

              <el-table-column
                prop="memPercent"
                :label="$t('monitor.boardColMemUsage')"
                width="116"
                sortable
                align="center"
              >
                <template #default="{ row }">
                  <span
                    :class="[
                      'heat-cell',
                      heatLevelClass(row.memPercent, config.thresholds.memWarn, config.thresholds.memDanger),
                    ]"
                  >
                    {{ formatPercent(row.memPercent) }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column
                :label="$t('monitor.boardColSysDisk')"
                width="120"
                align="center"
                sortable
                :sort-method="sortBySysDisk"
              >
                <template #default="{ row }">
                  <span
                    v-if="sysDiskOf(row)"
                    :class="[
                      'heat-cell',
                      heatLevelClass(
                        sysDiskOf(row)?.usagePercent ?? null,
                        config.thresholds.diskWarn,
                        config.thresholds.diskDanger,
                      ),
                    ]"
                  >
                    {{ sysDiskOf(row)?.mount }} {{ formatPercent(sysDiskOf(row)?.usagePercent ?? null) }}
                  </span>
                  <span v-else class="cell-muted">—</span>
                </template>
              </el-table-column>

              <el-table-column
                prop="maxDiskPercent"
                :label="$t('monitor.boardColMaxDisk')"
                width="116"
                sortable
                align="center"
              >
                <template #default="{ row }">
                  <el-tooltip v-if="peakDiskMountOf(row)" placement="top" :content="peakDiskMountOf(row)">
                    <span
                      :class="[
                        'heat-cell',
                        heatLevelClass(row.maxDiskPercent, config.thresholds.diskWarn, config.thresholds.diskDanger),
                      ]"
                    >
                      {{ formatPercent(row.maxDiskPercent) }}
                    </span>
                  </el-tooltip>
                  <span v-else class="cell-muted">—</span>
                </template>
              </el-table-column>

              <el-table-column
                v-if="anyNodeHasGpu"
                :label="$t('monitor.boardColGpu')"
                width="116"
                align="center"
                sortable
                :sort-method="sortByGpu"
              >
                <template #default="{ row }">
                  <span
                    v-if="(row.gpuCount || 0) > 0"
                    :class="['heat-cell', heatLevelClass(row.maxGpuPercent ?? null, 75, 90)]"
                  >
                    <template v-if="row.maxGpuPercent !== null && row.maxGpuPercent !== undefined">
                      <template v-if="(row.gpuCount || 0) > 1">{{ row.gpuCount }}× </template>
                      {{ formatPercent(row.maxGpuPercent) }}
                    </template>
                    <template v-else>{{ row.gpuCount }} GPU</template>
                  </span>
                  <span v-else class="cell-muted">—</span>
                </template>
              </el-table-column>

              <el-table-column
                :label="$t('monitor.boardColProcesses')"
                width="92"
                align="right"
                sortable
                :sort-method="sortByProcesses"
              >
                <template #default="{ row }">
                  <span class="mono-cell">{{ processCountOf(row) ?? '—' }}</span>
                </template>
              </el-table-column>

              <el-table-column
                :label="$t('monitor.boardColPorts')"
                width="96"
                align="right"
                sortable
                :sort-method="sortByPorts"
              >
                <template #default="{ row }">
                  <el-tooltip v-if="hasPortInfo(row)" placement="top" :content="formatPortTooltip(row)">
                    <span class="host-port-link mono-cell" @click.stop="handlePortsClick(row)">
                      {{ portCountOf(row) }}
                    </span>
                  </el-tooltip>
                  <span v-else class="cell-muted">—</span>
                </template>
              </el-table-column>

              <el-table-column :label="$t('monitor.boardColNetwork')" width="136" align="right">
                <template #default="{ row }">
                  <div class="net-stack-cell">
                    <span>↓ {{ formatRate(row.rxBytesPerSec) }}</span>
                    <span>↑ {{ formatRate(row.txBytesPerSec) }}</span>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="multi-trends-grid">
            <div class="panel-card compact-card">
              <div class="panel-title">{{ $t('monitor.boardChartAllCpu') }}</div>
              <MonitorBoardChart height="162px" unit="percent" compact :series="allHostCpuSeries" />
            </div>
            <div class="panel-card compact-card">
              <div class="panel-title">{{ $t('monitor.boardChartAllMem') }}</div>
              <MonitorBoardChart height="162px" unit="percent" compact :series="allHostMemSeries" />
            </div>
            <div class="panel-card compact-card">
              <div class="panel-title">{{ $t('monitor.boardChartAllNet') }}</div>
              <MonitorBoardChart height="162px" unit="bytesPerSec" compact :series="allHostNetSeries" />
            </div>
            <div class="panel-card compact-card">
              <div class="panel-title">{{ $t('monitor.boardChartAllDiskIo') }}</div>
              <MonitorBoardChart height="162px" unit="bytesPerSec" compact :series="allHostDiskIoSeries" />
            </div>
            <div class="panel-card compact-card">
              <div class="panel-title">{{ $t('monitor.boardChartAllIops') }}</div>
              <MonitorBoardChart height="162px" unit="iops" compact :series="allHostIopsSeries" />
            </div>
          </div>
        </div>
      </section>

      <!-- Row 2: Selected Host Detail Dashboard -->
      <section v-if="selectedNode" class="board-section">
        <div :class="['section-bar', { 'is-expanded': detailExpanded }]" @click="detailExpanded = !detailExpanded">
          <div class="section-bar-left">
            <el-icon :class="['section-caret', { 'is-expanded': detailExpanded }]"><el-icon-arrow-right /></el-icon>
            <span class="section-title">
              {{ $t('monitor.boardSectionDetail') }} · {{ selectedNode.hostname }}
              <template v-if="nodePrimaryIp(selectedNode)">（{{ nodePrimaryIp(selectedNode) }}）</template>
            </span>
            <el-tag size="small" :type="nodeTagType(selectedNode.status)">
              {{ nodeStatusLabel(selectedNode.status) }}
            </el-tag>
            <el-tag size="small" effect="plain" type="info">{{ platformFullLabel(selectedNode.platform) }}</el-tag>
          </div>
          <span class="section-hint">{{ $t('monitor.lastSeen') }}: {{ formatClock(selectedNode.lastSeenTs) }}</span>
        </div>

        <div v-show="detailExpanded" class="section-body">
          <div class="detail-meta-strip">
            <span v-if="selectedNode.osVersion" class="meta-item">{{ selectedNode.osVersion }}</span>
            <span v-if="selectedNode.latestMetrics?.kernelVersion" class="meta-item"
              >{{ $t('monitor.kernel') }}: {{ selectedNode.latestMetrics.kernelVersion }}</span
            >
            <span v-if="selectedNode.arch" class="meta-item">{{ selectedNode.arch }}</span>
            <span v-if="selectedNode.latestMetrics?.cpu?.model" class="meta-item">{{
              selectedNode.latestMetrics.cpu.model
            }}</span>
            <span
              v-for="ip in selectedNodeIps"
              :key="ip"
              class="meta-ip-chip"
              :title="String($t('monitor.clickToCopy'))"
              @click="copyText(ip)"
            >
              {{ ip }}
            </span>
          </div>

          <div
            v-if="selectedNode.decryptState === 'locked' || selectedNode.decryptState === 'failed'"
            class="panel-card locked-panel"
          >
            <div class="locked-title">{{ $t('monitor.encryptedNodeLockedTitle') }}</div>
            <p class="locked-desc">
              {{
                selectedNode.decryptState === 'failed'
                  ? $t('monitor.encryptedNodeFailedDesc')
                  : $t('monitor.encryptedNodeLockedDesc')
              }}
            </p>
            <el-button type="primary" size="small" icon="el-icon-key" @click="goToDashboard">
              {{ $t('monitor.boardManageSources') }}
            </el-button>
          </div>

          <template v-else>
            <!-- Grafana 10467 Top Detail Grid: Stats+Gauges | Partitions BarGauge | Processes+TCP -->
            <div class="detail-top-grid">
              <div class="panel-card stats-gauges-card">
                <div class="stat-trio">
                  <div class="stat-box">
                    <span class="stat-label">{{ $t('monitor.boardStatUptime') }}</span>
                    <span class="stat-value">{{ formatUptimeShort(selectedNode.uptimeSec) }}</span>
                  </div>
                  <div class="stat-box">
                    <span class="stat-label">{{ $t('monitor.boardStatCpuCores') }}</span>
                    <span class="stat-value">{{ cpuCoresOf(selectedNode) || '—' }}</span>
                    <span v-if="formatCpuFreq(selectedNode) !== '—'" class="stat-sub">{{
                      formatCpuFreq(selectedNode)
                    }}</span>
                  </div>
                  <div class="stat-box">
                    <span class="stat-label">{{ $t('monitor.boardStatTotalMem') }}</span>
                    <span class="stat-value">{{ formatBytesSafe(selectedNode.memTotalBytes) }}</span>
                    <span v-if="swapSubText" class="stat-sub">{{ swapSubText }}</span>
                  </div>
                </div>
                <div :class="['gauge-row', { 'has-gpu': selectedGpus.length > 0 }]">
                  <MonitorBoardGauge
                    :title="$t('monitor.cpuUsage')"
                    :subtitle="cpuGaugeSubtitle"
                    :value="selectedNode.cpuPercent"
                    :warn="config.thresholds.cpuWarn"
                    :danger="config.thresholds.cpuDanger"
                  />
                  <MonitorBoardGauge
                    :title="$t('monitor.memoryUsage')"
                    :subtitle="memGaugeSubtitle"
                    :value="selectedNode.memPercent"
                    :warn="config.thresholds.memWarn"
                    :danger="config.thresholds.memDanger"
                  />
                  <MonitorBoardGauge
                    v-if="selectedGpus.length > 0"
                    :title="$t('monitor.gpuMax')"
                    :subtitle="`${selectedGpus.length} GPU`"
                    :value="selectedMaxGpuPercent"
                    :warn="75"
                    :danger="90"
                  />
                </div>
              </div>

              <div class="panel-card">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardPartitionUsage') }}</span>
                  <span class="panel-sub">{{ selectedDisks.length }}</span>
                </div>
                <div v-if="selectedDisks.length === 0" class="panel-empty-inline">{{ $t('common.noData') }}</div>
                <div v-else class="bar-gauge-list">
                  <div v-for="disk in selectedDisks" :key="disk.mount" class="bar-gauge-item">
                    <div class="bar-gauge-meta">
                      <span class="bar-mount" :title="disk.mount">
                        {{ disk.mount }}
                        <em v-if="disk.fsType" class="bar-fs">{{ disk.fsType }}</em>
                      </span>
                      <span class="bar-bytes">
                        {{ formatBytesSafe(disk.usedBytes) }} / {{ formatBytesSafe(disk.totalBytes) }}
                      </span>
                      <span
                        :class="[
                          'heat-cell bar-pct',
                          heatLevelClass(disk.usagePercent, config.thresholds.diskWarn, config.thresholds.diskDanger),
                        ]"
                      >
                        {{ formatPercent(disk.usagePercent) }}
                      </span>
                    </div>
                    <div class="bar-track">
                      <div
                        class="bar-fill"
                        :style="{
                          width: `${disk.usagePercent}%`,
                          background: thresholdColor(
                            disk.usagePercent,
                            config.thresholds.diskWarn,
                            config.thresholds.diskDanger,
                          ),
                        }"
                      ></div>
                    </div>
                  </div>
                </div>
              </div>

              <div class="panel-card">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardProcessTcp') }}</span>
                </div>
                <div class="mini-stat-grid">
                  <div class="mini-stat-chip">
                    <span class="ms-label">{{ $t('monitor.boardProcSeries') }}</span>
                    <span class="ms-val">{{ selectedProcesses?.total ?? '—' }}</span>
                  </div>
                  <div class="mini-stat-chip">
                    <span class="ms-label">{{ $t('monitor.boardThreadSeries') }}</span>
                    <span class="ms-val">{{ selectedProcesses?.threads ?? '—' }}</span>
                  </div>
                  <div class="mini-stat-chip">
                    <span class="ms-label">TCP EST</span>
                    <span class="ms-val">{{ selectedSockets?.tcpEstablished ?? '—' }}</span>
                  </div>
                  <div class="mini-stat-chip">
                    <span class="ms-label">TCP LSN</span>
                    <span class="ms-val">{{ selectedSockets?.tcpListen ?? '—' }}</span>
                  </div>
                  <div class="mini-stat-chip">
                    <span class="ms-label">TCP TW</span>
                    <span class="ms-val">{{ selectedSockets?.tcpTimeWait ?? '—' }}</span>
                  </div>
                  <div class="mini-stat-chip">
                    <span class="ms-label">{{ queueOrLoadLabel }}</span>
                    <span class="ms-val">{{ queueOrLoadValue }}</span>
                  </div>
                </div>
                <MonitorBoardChart height="150px" unit="count" compact :series="processTcpSeries" />
              </div>
            </div>

            <!-- Detail Time-Series Matrix -->
            <div class="detail-charts-grid">
              <div class="panel-card">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardChartCpuDetail') }}</span>
                  <span v-if="selectedNode.latestMetrics?.cpu?.model" class="panel-sub ellipsis-sub">
                    {{ selectedNode.latestMetrics.cpu.model }}
                  </span>
                </div>
                <MonitorBoardChart height="205px" unit="percent" :series="cpuDetailSeries" />
                <div v-if="perCoreUsage.length > 0" class="per-core-strip">
                  <div v-for="(val, idx) in perCoreUsage" :key="idx" class="core-mini">
                    <span class="core-mini-lbl">C{{ idx }}</span>
                    <div class="core-mini-track">
                      <div
                        class="core-mini-fill"
                        :style="{
                          width: `${val}%`,
                          background: thresholdColor(val, config.thresholds.cpuWarn, config.thresholds.cpuDanger),
                        }"
                      ></div>
                    </div>
                    <span class="core-mini-val">{{ val.toFixed(0) }}%</span>
                  </div>
                </div>
              </div>

              <div class="panel-card">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardChartMemDetail') }}</span>
                  <span class="panel-sub">{{ memGaugeSubtitle }}</span>
                </div>
                <MonitorBoardChart height="205px" unit="bytes" :series="memDetailSeries" />
              </div>

              <div class="panel-card">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardChartNetDetail') }}</span>
                  <span class="panel-sub">
                    ↓ {{ formatRate(selectedNode.rxBytesPerSec) }} · ↑ {{ formatRate(selectedNode.txBytesPerSec) }}
                  </span>
                </div>
                <MonitorBoardChart height="190px" unit="bytesPerSec" :series="netDetailSeries" />
                <el-table
                  v-if="selectedNetworks.length > 0"
                  :data="selectedNetworks"
                  size="small"
                  border
                  class="sub-table"
                >
                  <el-table-column :label="$t('monitor.colInterface')" min-width="125">
                    <template #default="{ row }">
                      <span class="nic-name-cell">
                        <span
                          v-if="row.operStatus === 'up' || row.operStatus === 'down'"
                          :class="['status-dot', row.operStatus === 'up' ? 'is-online' : 'is-offline']"
                        ></span>
                        <span class="ellipsis-cell" :title="row.description || row.name">{{ row.name }}</span>
                      </span>
                    </template>
                  </el-table-column>
                  <el-table-column label="IP" min-width="130">
                    <template #default="{ row }">
                      <span class="mono-cell ellipsis-cell" :title="(row.ipv4s || [row.ip]).filter(Boolean).join(', ')">
                        {{ row.ip || row.ipv6 || '—' }}
                      </span>
                    </template>
                  </el-table-column>
                  <el-table-column label="Rx / s" width="88" align="right">
                    <template #default="{ row }">
                      <span class="mono-cell">{{ formatRate(row.rxBytesPerSec) }}</span>
                    </template>
                  </el-table-column>
                  <el-table-column label="Tx / s" width="88" align="right">
                    <template #default="{ row }">
                      <span class="mono-cell">{{ formatRate(row.txBytesPerSec) }}</span>
                    </template>
                  </el-table-column>
                  <el-table-column :label="$t('monitor.colErrors')" width="78" align="center">
                    <template #default="{ row }">
                      <span class="mono-cell">{{ (row.rxErrorsTotal ?? 0) + (row.txErrorsTotal ?? 0) }}</span>
                    </template>
                  </el-table-column>
                </el-table>
              </div>

              <div class="panel-card">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardChartDiskRw') }}</span>
                  <span class="panel-sub">{{ selectedDiskIoSummaryText }}</span>
                </div>
                <MonitorBoardChart height="190px" unit="bytesPerSec" :series="diskRwSeries" />
                <div v-if="selectedDiskIo.length > 0" class="disk-io-pills">
                  <div v-for="io in selectedDiskIo" :key="io.device" class="io-pill">
                    <span class="io-dev">{{ io.device }}</span>
                    <span class="io-val">
                      <template v-if="io.readBytesPerSec !== undefined || io.writeBytesPerSec !== undefined">
                        R {{ formatRate(io.readBytesPerSec ?? 0) }} · W {{ formatRate(io.writeBytesPerSec ?? 0) }}
                      </template>
                      <template v-else>{{ formatRate(io.totalBytesPerSec ?? 0) }}</template>
                      <template v-if="io.iops !== undefined"> · {{ io.iops }} IOPS</template>
                    </span>
                  </div>
                </div>
              </div>

              <div class="panel-card chart-wide">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardChartDiskIops') }}</span>
                  <span class="panel-sub">{{ queueOrLoadLabel }}: {{ queueOrLoadValue }}</span>
                </div>
                <MonitorBoardChart height="180px" unit="iops" :series="diskIopsSeries" />
              </div>

              <div v-if="hasSelectedPortInfo" ref="portsPanelWrap" class="chart-wide">
                <MonitorPortsPanel :ports="selectedPorts" />
              </div>

              <div v-if="selectedGpus.length > 0" class="panel-card chart-wide">
                <div class="panel-header">
                  <span class="panel-title">{{ $t('monitor.boardChartGpuDetail') }} ({{ selectedGpus.length }})</span>
                </div>
                <MonitorBoardChart
                  v-if="hasSelectedGpuHistory"
                  height="170px"
                  unit="percent"
                  :series="gpuDetailSeries"
                />
                <el-table :data="selectedGpus" size="small" border class="sub-table">
                  <el-table-column :label="$t('monitor.colGpuIndex')" width="52" align="center">
                    <template #default="{ row }">{{ row.index }}</template>
                  </el-table-column>
                  <el-table-column :label="$t('monitor.colGpuModel')" min-width="180">
                    <template #default="{ row }">
                      <el-tooltip placement="top" :content="formatGpuTooltip(row)">
                        <span class="ellipsis-cell">{{ row.name }}</span>
                      </el-tooltip>
                    </template>
                  </el-table-column>
                  <el-table-column v-if="hasGpuUsage" :label="$t('monitor.colGpuUtil')" min-width="135">
                    <template #default="{ row }">
                      <el-progress
                        v-if="row.usagePercent !== undefined"
                        :percentage="row.usagePercent"
                        :stroke-width="9"
                        :color="thresholdColor(row.usagePercent, 75, 90)"
                      />
                      <span v-else class="cell-muted">—</span>
                    </template>
                  </el-table-column>
                  <el-table-column v-if="hasGpuMemory" :label="$t('monitor.colGpuVram')" min-width="160">
                    <template #default="{ row }">
                      <div v-if="formatGpuVram(row)" class="gpu-vram-cell">
                        <span class="mono-cell">{{ formatGpuVram(row) }}</span>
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
                      <span v-else class="cell-muted">—</span>
                    </template>
                  </el-table-column>
                  <el-table-column v-if="hasGpuTemp" :label="$t('monitor.colGpuTemp')" width="74" align="center">
                    <template #default="{ row }">
                      <span
                        v-if="row.temperatureC !== undefined"
                        :style="{ color: thresholdColor(row.temperatureC, 75, 85) }"
                      >
                        {{ row.temperatureC.toFixed(0) }}°C
                      </span>
                      <span v-else class="cell-muted">—</span>
                    </template>
                  </el-table-column>
                  <el-table-column v-if="hasGpuPower" :label="$t('monitor.colGpuPower')" width="112" align="center">
                    <template #default="{ row }">{{ formatGpuPower(row) }}</template>
                  </el-table-column>
                  <el-table-column v-if="hasGpuFan" :label="$t('monitor.colGpuFan')" width="72" align="center">
                    <template #default="{ row }">
                      {{ row.fanSpeedPercent !== undefined ? `${row.fanSpeedPercent.toFixed(0)}%` : '—' }}
                    </template>
                  </el-table-column>
                  <el-table-column v-if="hasGpuClock" :label="$t('monitor.colGpuClock')" width="122" align="center">
                    <template #default="{ row }">{{ formatGpuClocks(row) }}</template>
                  </el-table-column>
                </el-table>
              </div>
            </div>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { clipboard, ipcRenderer } from 'electron'
import useServices from '@/database/useServices'
import { formatBytes } from '@/utils/formatter'
import {
  ConsumerConfig,
  ConsumerSourceConfig,
  ConsumerSourceRuntimeState,
  MonitorDiskIoMetric,
  MonitorDiskMetric,
  MonitorGpuMetric,
  MonitorNetworkMetric,
  MonitorPlatform,
  MonitorPortMetric,
  MonitorProcessMetric,
  MonitorSocketMetric,
  MonitorStatePayload,
  MonitorUpdateEvent,
  MonitorWindowMinutes,
  NodeHistoryPoint,
  NodeOnlineState,
  NodeSnapshot,
  countActivePorts,
  extractHostIpsFromMetrics,
  getDefaultConsumerConfig,
  makeNodeKey,
  mergeNodeHistoryPoints,
  pickSystemDisk,
} from '@/utils/monitorProtocol'
import MonitorBoardChart, { BoardChartSeries } from './MonitorBoardChart.vue'
import MonitorBoardGauge from './MonitorBoardGauge.vue'
import MonitorPortsPanel from './MonitorPortsPanel.vue'

const HOST_PALETTE = [
  '#34c388',
  '#4d77ff',
  '#f59e0b',
  '#01bfec',
  '#a855f7',
  '#ef4444',
  '#14b8a6',
  '#ec4899',
  '#84cc16',
  '#f97316',
]

export default defineComponent({
  name: 'MonitorBoard',
  components: {
    MonitorBoardChart,
    MonitorBoardGauge,
    MonitorPortsPanel,
  },
  data() {
    return {
      config: getDefaultConsumerConfig() as ConsumerConfig,
      sources: [] as ConsumerSourceConfig[],
      sourcesRuntime: {} as Record<string, ConsumerSourceRuntimeState>,
      connectionMap: {} as Record<string, ConnectionModel>,
      nodes: [] as NodeSnapshot[],
      allHistories: {} as Record<string, NodeHistoryPoint[]>,
      sourceFilterId: '',
      platformFilter: '' as '' | MonitorPlatform,
      windowMinutes: 1 as MonitorWindowMinutes,
      selectedNodeKey: '',
      overviewExpanded: true,
      detailExpanded: true,
      startingSources: false,
      isViewActive: false,
      subscribed: false,
    }
  },
  computed: {
    hasActiveSources(): boolean {
      return this.sources.some((s) => this.isSourceRunning(s.id))
    },
    filteredNodes(): NodeSnapshot[] {
      return this.nodes.filter((n) => {
        const sourceRunning = n.sourceId ? this.isSourceRunning(n.sourceId) : this.hasActiveSources
        if (!sourceRunning) return false
        if (this.sourceFilterId && n.sourceId !== this.sourceFilterId) return false
        if (this.platformFilter && n.platform !== this.platformFilter) return false
        return true
      })
    },
    statusCounts(): { online: number; stale: number; offline: number } {
      const counts = { online: 0, stale: 0, offline: 0 }
      for (const node of this.filteredNodes) {
        counts[node.status] += 1
      }
      return counts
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
      if (list.length === 0) return null
      return list.find((n) => this.nodeKeyOf(n) === this.selectedNodeKey) ?? list[0]
    },
    selectedHistory(): NodeHistoryPoint[] {
      if (
        !this.selectedNode ||
        this.selectedNode.decryptState === 'locked' ||
        this.selectedNode.decryptState === 'failed'
      )
        return []
      return this.allHistories[this.nodeKeyOf(this.selectedNode)] ?? []
    },
    selectedNodeIps(): string[] {
      return this.selectedNode ? this.nodeIpsOf(this.selectedNode) : []
    },
    anyNodeHasGpu(): boolean {
      return this.filteredNodes.some((n) => (n.gpuCount || 0) > 0)
    },
    selectedDisks(): MonitorDiskMetric[] {
      return this.selectedNode?.latestMetrics?.disks ?? []
    },
    selectedDiskIo(): MonitorDiskIoMetric[] {
      return this.selectedNode?.latestMetrics?.diskIo ?? []
    },
    selectedNetworks(): MonitorNetworkMetric[] {
      return this.selectedNode?.latestMetrics?.network ?? []
    },
    selectedGpus(): MonitorGpuMetric[] {
      return this.selectedNode?.latestMetrics?.gpus ?? []
    },
    selectedProcesses(): MonitorProcessMetric | undefined {
      return this.selectedNode?.latestMetrics?.processes
    },
    selectedSockets(): MonitorSocketMetric | undefined {
      return this.selectedNode?.latestMetrics?.sockets
    },
    selectedPorts(): MonitorPortMetric[] {
      return this.selectedNode?.latestMetrics?.ports ?? []
    },
    hasSelectedPortInfo(): boolean {
      return Array.isArray(this.selectedNode?.latestMetrics?.ports)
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
    perCoreUsage(): number[] {
      return this.selectedNode?.latestMetrics?.cpu?.perCoreUsagePercent ?? []
    },
    swapSubText(): string {
      const mem = this.selectedNode?.latestMetrics?.memory
      if (!mem?.swapTotalBytes) return ''
      return `Swap ${(mem.swapUsagePercent ?? 0).toFixed(1)}%`
    },
    cpuGaugeSubtitle(): string {
      const cpu = this.selectedNode?.latestMetrics?.cpu
      if (!cpu) return ''
      if (cpu.userPercent !== undefined && cpu.systemPercent !== undefined) {
        return `U ${cpu.userPercent.toFixed(0)}% · S ${cpu.systemPercent.toFixed(0)}%`
      }
      return this.$t('monitor.cores', { count: cpu.cores }) as string
    },
    memGaugeSubtitle(): string {
      if (!this.selectedNode) return ''
      return `${this.formatBytesSafe(this.selectedNode.memUsedBytes)} / ${this.formatBytesSafe(this.selectedNode.memTotalBytes)}`
    },
    queueOrLoadLabel(): string {
      const load = this.selectedNode?.latestMetrics?.load
      if (load?.processorQueueLength !== undefined && load.load1 === 0 && load.load5 === 0 && load.load15 === 0) {
        return this.$t('monitor.processorQueue') as string
      }
      return this.$t('monitor.loadAvg') as string
    },
    queueOrLoadValue(): string {
      const load = this.selectedNode?.latestMetrics?.load
      if (!load) return '—'
      if (load.processorQueueLength !== undefined && load.load1 === 0 && load.load5 === 0 && load.load15 === 0) {
        return String(load.processorQueueLength)
      }
      return `${load.load1}/${load.load5}/${load.load15}`
    },
    selectedDiskIoSummaryText(): string {
      if (this.selectedDiskIo.length === 0) return ''
      const total = this.selectedDiskIo.reduce((sum, item) => sum + (item.totalBytesPerSec ?? 0), 0)
      return this.formatRate(total)
    },
    allHostCpuSeries(): BoardChartSeries[] {
      return this.buildMultiHostSeries((p) => p.cpuPercent)
    },
    allHostMemSeries(): BoardChartSeries[] {
      return this.buildMultiHostSeries((p) => p.memPercent)
    },
    allHostNetSeries(): BoardChartSeries[] {
      return this.buildMultiHostSeries((p) => p.rxBytesPerSec + p.txBytesPerSec)
    },
    allHostDiskIoSeries(): BoardChartSeries[] {
      return this.buildMultiHostSeries((p) => p.diskTotalBytesPerSec ?? null)
    },
    allHostIopsSeries(): BoardChartSeries[] {
      return this.buildMultiHostSeries((p) => p.diskIops ?? null)
    },
    processTcpSeries(): BoardChartSeries[] {
      const hist = this.selectedHistory
      const series: BoardChartSeries[] = []
      if (hist.some((p) => p.processCount !== null && p.processCount !== undefined)) {
        series.push({
          name: this.$t('monitor.boardProcSeries') as string,
          color: '#34c388',
          data: hist.map((p) => [p.ts, p.processCount ?? null]),
        })
      }
      if (hist.some((p) => p.tcpEstablished !== null && p.tcpEstablished !== undefined)) {
        series.push({
          name: this.$t('monitor.boardTcpEstSeries') as string,
          color: '#4d77ff',
          data: hist.map((p) => [p.ts, p.tcpEstablished ?? null]),
        })
      }
      return series
    },
    cpuDetailSeries(): BoardChartSeries[] {
      const hist = this.selectedHistory
      const series: BoardChartSeries[] = [
        {
          name: this.$t('monitor.cpuSeries') as string,
          color: '#34c388',
          area: true,
          data: hist.map((p) => [p.ts, p.cpuPercent]),
        },
      ]
      if (hist.some((p) => p.cpuUserPercent !== null && p.cpuUserPercent !== undefined)) {
        series.push({
          name: this.$t('monitor.boardUserSeries') as string,
          color: '#4d77ff',
          data: hist.map((p) => [p.ts, p.cpuUserPercent ?? null]),
        })
      }
      if (hist.some((p) => p.cpuSystemPercent !== null && p.cpuSystemPercent !== undefined)) {
        series.push({
          name: this.$t('monitor.boardSysSeries') as string,
          color: '#f59e0b',
          data: hist.map((p) => [p.ts, p.cpuSystemPercent ?? null]),
        })
      }
      return series
    },
    memDetailSeries(): BoardChartSeries[] {
      const hist = this.selectedHistory
      const totalMem = this.selectedNode?.memTotalBytes ?? null
      const series: BoardChartSeries[] = [
        {
          name: this.$t('monitor.boardUsedMemSeries') as string,
          color: '#4d77ff',
          area: true,
          data: hist.map((p) => [p.ts, p.memUsedBytes]),
        },
      ]
      if (hist.some((p) => p.memAvailableBytes !== null && p.memAvailableBytes !== undefined)) {
        series.push({
          name: this.$t('monitor.boardAvailMemSeries') as string,
          color: '#34c388',
          data: hist.map((p) => [p.ts, p.memAvailableBytes ?? null]),
        })
      }
      if (hist.some((p) => p.swapUsedBytes !== null && p.swapUsedBytes !== undefined && p.swapUsedBytes > 0)) {
        series.push({
          name: this.$t('monitor.boardSwapSeries') as string,
          color: '#f59e0b',
          data: hist.map((p) => [p.ts, p.swapUsedBytes ?? null]),
        })
      }
      if (totalMem && totalMem > 0 && hist.length > 0) {
        series.push({
          name: this.$t('monitor.boardTotalMemSeries') as string,
          color: '#8b95a5',
          dashed: true,
          data: hist.map((p) => [p.ts, totalMem]),
        })
      }
      return series
    },
    netDetailSeries(): BoardChartSeries[] {
      const hist = this.selectedHistory
      return [
        {
          name: this.$t('monitor.rxSeries') as string,
          color: '#01bfec',
          area: true,
          data: hist.map((p) => [p.ts, p.rxBytesPerSec]),
        },
        {
          name: this.$t('monitor.txSeries') as string,
          color: '#f59e0b',
          area: true,
          data: hist.map((p) => [p.ts, p.txBytesPerSec]),
        },
      ]
    },
    diskRwSeries(): BoardChartSeries[] {
      const hist = this.selectedHistory
      const hasReadWrite = hist.some((p) => (p.diskReadBytesPerSec ?? 0) > 0 || (p.diskWriteBytesPerSec ?? 0) > 0)
      if (hasReadWrite) {
        return [
          {
            name: this.$t('monitor.boardReadSeries') as string,
            color: '#34c388',
            area: true,
            data: hist.map((p) => [p.ts, p.diskReadBytesPerSec ?? 0]),
          },
          {
            name: this.$t('monitor.boardWriteSeries') as string,
            color: '#f59e0b',
            area: true,
            data: hist.map((p) => [p.ts, p.diskWriteBytesPerSec ?? 0]),
          },
        ]
      }
      return [
        {
          name: this.$t('monitor.boardTotalIoSeries') as string,
          color: '#01bfec',
          area: true,
          data: hist.map((p) => [p.ts, p.diskTotalBytesPerSec ?? 0]),
        },
      ]
    },
    diskIopsSeries(): BoardChartSeries[] {
      const hist = this.selectedHistory
      return [
        {
          name: this.$t('monitor.boardIopsSeries') as string,
          color: '#a855f7',
          area: true,
          data: hist.map((p) => [p.ts, p.diskIops ?? 0]),
        },
      ]
    },
    hasSelectedGpuHistory(): boolean {
      return this.selectedHistory.some((p) => p.maxGpuPercent !== null && p.maxGpuPercent !== undefined)
    },
    gpuDetailSeries(): BoardChartSeries[] {
      return [
        {
          name: this.$t('monitor.gpuMax') as string,
          color: '#8b5cf6',
          area: true,
          data: this.selectedHistory.map((p) => [p.ts, p.maxGpuPercent ?? null]),
        },
      ]
    },
  },
  watch: {
    filteredNodes: {
      handler(next: NodeSnapshot[]) {
        if (next.length === 0) {
          this.selectedNodeKey = ''
          return
        }
        if (!next.some((n) => this.nodeKeyOf(n) === this.selectedNodeKey)) {
          this.selectedNodeKey = this.nodeKeyOf(next[0])
        }
      },
      immediate: true,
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
    nodeIpsOf(node: NodeSnapshot): string[] {
      const res = extractHostIpsFromMetrics({
        ip: node.ip,
        ips: [
          ...(node.ips ?? []),
          ...(node.latestMetrics?.ip ? [node.latestMetrics.ip] : []),
          ...(node.latestMetrics?.ips ?? []),
        ],
        network: node.latestMetrics?.network,
      })
      return res.ips ?? []
    },
    nodePrimaryIp(node: NodeSnapshot): string {
      return this.nodeIpsOf(node)[0] ?? ''
    },
    isSourceRunning(sourceId: string): boolean {
      const st = this.sourcesRuntime[sourceId]?.status
      return st === 'running' || st === 'connecting'
    },
    formatSourceLabel(sourceId: string, fallback?: string): string {
      const src = this.sources.find((s) => s.id === sourceId)
      const conn = src ? this.connectionMap[src.connectionId] : undefined
      if (conn?.name && conn?.host) return `${conn.name}@${conn.host}`
      return conn?.name || conn?.host || fallback || sourceId
    },
    formatHostOptionLabel(node: NodeSnapshot): string {
      const ip = this.nodePrimaryIp(node)
      return ip ? `${ip} · ${node.hostname}` : node.hostname
    },
    platformShortLabel(platform: MonitorPlatform): string {
      if (platform === 'win32') return 'Win'
      if (platform === 'darwin') return 'macOS'
      if (platform === 'linux') return 'Linux'
      return 'OS'
    },
    platformFullLabel(platform: MonitorPlatform): string {
      if (platform === 'win32') return 'Windows'
      if (platform === 'darwin') return 'macOS'
      if (platform === 'linux') return 'Linux'
      return 'Unknown'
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
    hostRowClassName({ row }: { row: NodeSnapshot }): string {
      return this.nodeKeyOf(row) === this.selectedNodeKey ? 'is-selected-host' : ''
    },
    cpuCoresOf(node: NodeSnapshot): number {
      return node.latestMetrics?.cpu?.cores ?? 0
    },
    sortByCores(a: NodeSnapshot, b: NodeSnapshot): number {
      return this.cpuCoresOf(a) - this.cpuCoresOf(b)
    },
    sortBySysDisk(a: NodeSnapshot, b: NodeSnapshot): number {
      return (this.sysDiskOf(a)?.usagePercent ?? -1) - (this.sysDiskOf(b)?.usagePercent ?? -1)
    },
    sortByGpu(a: NodeSnapshot, b: NodeSnapshot): number {
      return (a.maxGpuPercent ?? -1) - (b.maxGpuPercent ?? -1)
    },
    sortByProcesses(a: NodeSnapshot, b: NodeSnapshot): number {
      return (this.processCountOf(a) ?? -1) - (this.processCountOf(b) ?? -1)
    },
    hasPortInfo(node: NodeSnapshot): boolean {
      return Array.isArray(node.latestMetrics?.ports) || (node.portCount ?? 0) > 0
    },
    portCountOf(node: NodeSnapshot): number {
      if (Array.isArray(node.latestMetrics?.ports)) {
        return countActivePorts(node.latestMetrics.ports).total
      }
      return node.portCount ?? 0
    },
    formatPortTooltip(node: NodeSnapshot): string {
      const ports = node.latestMetrics?.ports
      if (!Array.isArray(ports)) return `${this.portCountOf(node)}`
      const summary = countActivePorts(ports)
      const base = `TCP: ${summary.tcp} · UDP: ${summary.udp}`
      return summary.entries !== summary.total
        ? `${base} · ${this.$t('monitor.portsEntriesCount', { count: summary.entries })}`
        : base
    },
    sortByPorts(a: NodeSnapshot, b: NodeSnapshot): number {
      return (this.hasPortInfo(a) ? this.portCountOf(a) : -1) - (this.hasPortInfo(b) ? this.portCountOf(b) : -1)
    },
    handlePortsClick(row: NodeSnapshot) {
      this.selectedNodeKey = this.nodeKeyOf(row)
      this.detailExpanded = true
      this.$nextTick(() => {
        const el = this.$refs.portsPanelWrap as HTMLElement | undefined
        el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
      })
    },
    processCountOf(node: NodeSnapshot): number | null {
      return node.latestMetrics?.processes?.total ?? null
    },
    sysDiskOf(node: NodeSnapshot): { mount: string; usagePercent: number } | null {
      return pickSystemDisk(node.latestMetrics?.disks, node.platform)
    },
    peakDiskMountOf(node: NodeSnapshot): string {
      const disks = node.latestMetrics?.disks
      if (!disks || disks.length === 0) return ''
      const peak = disks.reduce((best, cur) => (cur.usagePercent > best.usagePercent ? cur : best), disks[0])
      return `${peak.mount}: ${peak.usagePercent.toFixed(1)}%`
    },
    formatCpuFreq(node: NodeSnapshot): string {
      const mhz = node.latestMetrics?.cpu?.speedMhz
      if (!mhz || !Number.isFinite(mhz)) return '—'
      if (mhz >= 1000) return `${(mhz / 1000).toFixed(2)} GHz`
      return `${mhz} MHz`
    },
    formatOsTooltip(node: NodeSnapshot): string {
      const parts = [node.osVersion]
      if (node.latestMetrics?.kernelVersion) parts.push(`Kernel: ${node.latestMetrics.kernelVersion}`)
      if (node.arch) parts.push(node.arch)
      return parts.filter(Boolean).join(' · ')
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
    formatUptimeShort(sec: number): string {
      if (!Number.isFinite(sec) || sec <= 0) return '—'
      const days = Math.floor(sec / 86400)
      const hours = Math.floor((sec % 86400) / 3600)
      const minutes = Math.floor((sec % 3600) / 60)
      if (days > 0) return `${days}d ${hours}h`
      if (hours > 0) return `${hours}h ${minutes}m`
      return `${minutes}m`
    },
    formatClock(ts: number): string {
      if (!ts) return '—'
      const d = new Date(ts)
      const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    },
    thresholdColor(value: number | null, warn: number, danger: number): string {
      if (value === null || !Number.isFinite(value)) return 'var(--color-text-default)'
      if (value >= danger) return '#f56c6c'
      if (value >= warn) return '#e6a23c'
      return '#34c388'
    },
    heatLevelClass(value: number | null, warn: number, danger: number): string {
      if (value === null || !Number.isFinite(value)) return 'is-empty'
      if (value >= danger) return 'is-danger'
      if (value >= warn) return 'is-warn'
      return 'is-ok'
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
      if (row.memoryUsedBytes !== undefined) return formatBytes(row.memoryUsedBytes)
      if (row.memoryTotalBytes !== undefined && row.memoryTotalBytes > 0) return formatBytes(row.memoryTotalBytes)
      return ''
    },
    formatGpuPower(row: MonitorGpuMetric): string {
      if (row.powerDrawW !== undefined && row.powerLimitW !== undefined) {
        return `${row.powerDrawW.toFixed(1)} / ${row.powerLimitW.toFixed(0)}W`
      }
      if (row.powerDrawW !== undefined) return `${row.powerDrawW.toFixed(1)}W`
      if (row.powerLimitW !== undefined) return `/ ${row.powerLimitW.toFixed(0)}W`
      return '—'
    },
    formatGpuClocks(row: MonitorGpuMetric): string {
      if (row.clockGraphicsMhz !== undefined && row.clockMemoryMhz !== undefined) {
        return `${row.clockGraphicsMhz} / ${row.clockMemoryMhz} MHz`
      }
      if (row.clockGraphicsMhz !== undefined) return `${row.clockGraphicsMhz} MHz`
      if (row.clockMemoryMhz !== undefined) return `${row.clockMemoryMhz} MHz`
      return '—'
    },
    buildMultiHostSeries(getter: (point: NodeHistoryPoint) => number | null): BoardChartSeries[] {
      return this.filteredNodes
        .map((node, idx) => {
          const key = this.nodeKeyOf(node)
          const hist =
            node.decryptState === 'locked' || node.decryptState === 'failed' ? [] : (this.allHistories[key] ?? [])
          const name = this.nodePrimaryIp(node) || node.hostname
          return {
            name,
            color: HOST_PALETTE[idx % HOST_PALETTE.length],
            data: hist.map((point) => [point.ts, getter(point)] as [number, number | null]),
          }
        })
        .filter((s) => s.data.length > 0)
    },
    handleRowClick(row: NodeSnapshot) {
      this.selectedNodeKey = this.nodeKeyOf(row)
    },
    handleIpClick(row: NodeSnapshot) {
      this.selectedNodeKey = this.nodeKeyOf(row)
      const ip = this.nodePrimaryIp(row)
      if (ip) this.copyText(ip)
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
          // ignore
        }
      }
    },
    goToDashboard() {
      this.$router.push({ name: 'MonitorDashboard' }).catch(() => {})
    },
    async handleStartAllSources() {
      this.startingSources = true
      try {
        await ipcRenderer.invoke('monitor:startConsumerSources')
        await this.loadState()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.startingSources = false
      }
    },
    async handleWindowChange() {
      await ipcRenderer.invoke('monitor:saveConsumerConfig', { windowMinutes: this.windowMinutes }).catch(() => {})
      await this.loadAllHistories()
    },
    async loadState() {
      try {
        const { connectionService } = useServices()
        const [state, connections] = await Promise.all([
          ipcRenderer.invoke('monitor:getState') as Promise<MonitorStatePayload>,
          connectionService.getAll(),
        ])
        this.config = state.consumerConfig
        this.windowMinutes = state.consumerConfig.windowMinutes
        this.sources = state.consumerSources || []
        this.sourcesRuntime = state.consumerSourcesRuntime || {}
        this.nodes = state.nodes || []
        const map: Record<string, ConnectionModel> = {}
        for (const conn of connections || []) {
          if (conn.id) map[conn.id] = conn
        }
        this.connectionMap = map
        await this.loadAllHistories()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
    async loadAllHistories() {
      try {
        this.allHistories = (await ipcRenderer.invoke('monitor:getAllNodeHistories', this.windowMinutes)) as Record<
          string,
          NodeHistoryPoint[]
        >
      } catch {
        this.allHistories = {}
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
      document.addEventListener('visibilitychange', this.onVisibilityChange)
      this.loadState()
      this.$nextTick(() => {
        ;(this.$refs.hostTable as { doLayout?: () => void } | undefined)?.doLayout?.()
      })
    },
    deactivateMonitor() {
      if (!this.isViewActive && !this.subscribed) return
      this.isViewActive = false
      ipcRenderer.removeListener('monitor:update', this.onMonitorUpdate)
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
      if (this.subscribed) {
        ipcRenderer.send('monitor:unsubscribe')
        this.subscribed = false
      }
    },
    onVisibilityChange() {
      if (!document.hidden && this.isViewActive) {
        this.loadAllHistories()
      }
    },
    onMonitorUpdate(_event: unknown, payload: MonitorUpdateEvent) {
      if (payload.consumerSources) {
        this.sources = payload.consumerSources
      }
      if (payload.consumerSourcesRuntime) {
        this.sourcesRuntime = payload.consumerSourcesRuntime
      }
      if (payload.nodes) {
        this.nodes = payload.nodes
      }
      if (payload.historyReset) {
        this.loadAllHistories()
      } else if (payload.historyDeltas) {
        const next: Record<string, NodeHistoryPoint[]> = { ...this.allHistories }
        if (payload.nodes) {
          const activeKeys = new Set(this.nodes.map((n) => this.nodeKeyOf(n)))
          for (const existingKey of Object.keys(next)) {
            if (!activeKeys.has(existingKey)) delete next[existingKey]
          }
        }
        for (const [key, points] of Object.entries(payload.historyDeltas)) {
          if (points && points.length > 0) {
            next[key] = mergeNodeHistoryPoints(next[key] ?? [], points, this.windowMinutes)
          }
        }
        this.allHistories = next
      }
    },
  },
})
</script>

<style lang="scss" scoped>
.monitor-board {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.board-toolbar {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 12px;
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  background: var(--color-bg-normal);
  .toolbar-left,
  .toolbar-right {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .filter-select {
    width: 190px;
    &--sm {
      width: 112px;
    }
    &--host {
      width: 240px;
    }
  }
  .status-pills {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .status-pill {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 500;
    border: 1px solid transparent;
    &.is-online {
      color: #34c388;
      background: rgba(52, 195, 136, 0.12);
      border-color: rgba(52, 195, 136, 0.32);
    }
    &.is-stale {
      color: #e6a23c;
      background: rgba(230, 162, 60, 0.14);
      border-color: rgba(230, 162, 60, 0.36);
    }
    &.is-offline {
      color: var(--color-text-light);
      background: var(--color-bg-tags);
      border-color: var(--color-border-default);
    }
  }
}

.board-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 36px 20px;
  border: 1px dashed var(--color-border-default);
  border-radius: 8px;
  background: var(--color-bg-normal);
  text-align: center;
  .empty-icon {
    font-size: 38px;
    color: var(--color-text-light);
  }
  .empty-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--color-text-title);
  }
  .empty-desc {
    max-width: 520px;
    font-size: 12.5px;
    color: var(--color-text-light);
    line-height: 1.5;
  }
  .empty-actions {
    margin-top: 6px;
    display: flex;
    gap: 8px;
  }
}

.board-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-right: 4px;
  padding-bottom: 12px;
}

.board-section {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  background: var(--color-bg-primary);
  overflow: hidden;
  .section-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 14px;
    background: var(--color-bg-normal);
    box-shadow: inset 3px 0 0 var(--color-main-green);
    cursor: pointer;
    user-select: none;
    &.is-expanded {
      border-bottom: 1px solid var(--color-border-default);
    }
    &:hover {
      background: var(--color-bg-item);
      .section-caret {
        color: var(--color-main-green);
      }
    }
    .section-bar-left {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .section-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--color-text-title);
    }
    .section-badge {
      padding: 1px 8px;
      border-radius: 4px;
      font-size: 11.5px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      color: var(--color-main-green);
      background: rgba(52, 195, 136, 0.12);
    }
    .section-hint {
      font-size: 11.5px;
      color: var(--color-text-light);
    }
  }
  .section-caret {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    font-size: 16px;
    color: var(--color-text-default);
    flex-shrink: 0;
    transition:
      transform 0.18s ease,
      color 0.15s ease;
    &.is-expanded {
      transform: rotate(90deg);
    }
  }
  .section-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    min-width: 0;
  }
}

.panel-card {
  padding: 10px 12px;
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  background: var(--color-bg-normal);
  min-width: 0;
  &.compact-card {
    padding: 8px 10px;
  }
  .panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }
  .panel-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--color-text-title);
  }
  .panel-sub {
    font-size: 11px;
    color: var(--color-text-light);
    &.ellipsis-sub {
      max-width: 55%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }
  .panel-empty-inline {
    padding: 28px 0;
    text-align: center;
    font-size: 12px;
    color: var(--color-text-light);
  }
}

.host-table-card {
  padding: 10px 12px 12px;
}

.host-overview-table {
  width: 100%;
  :deep(tr) {
    cursor: pointer;
  }
  :deep(th.el-table-fixed-column--left) {
    background-color: var(--color-bg-primary) !important;
    z-index: 4;
  }
  :deep(td.el-table-fixed-column--left) {
    background-color: var(--color-bg-normal) !important;
    z-index: 2;
  }
  :deep(tr.is-selected-host > td),
  :deep(tr.is-selected-host > td.el-table__cell),
  :deep(tr.is-selected-host > td.el-table-fixed-column--left),
  :deep(tr.is-selected-host:hover > td),
  :deep(tr.is-selected-host:hover > td.el-table__cell),
  :deep(tr.is-selected-host:hover > td.el-table-fixed-column--left) {
    background-color: var(--monitor-table-selected) !important;
  }
  :deep(.el-scrollbar__bar.is-horizontal) {
    height: 6px;
    bottom: 2px;
  }
  :deep(.el-table__body-wrapper) {
    scrollbar-width: thin;
  }
  .host-name-cell {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    .host-name-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
      color: var(--color-text-title);
    }
    .host-os-pill {
      flex-shrink: 0;
      padding: 0 5px;
      border-radius: 3px;
      font-size: 10px;
      line-height: 16px;
      color: var(--color-text-light);
      border: 1px solid var(--color-border-default);
      background: var(--color-bg-tags);
    }
  }
  .host-ip-cell {
    display: flex;
    align-items: center;
    gap: 5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    .host-ip-link {
      color: var(--color-main-green);
      cursor: pointer;
      &:hover {
        text-decoration: underline;
      }
    }
    .host-ip-more {
      flex-shrink: 0;
      padding: 0 4px;
      border-radius: 3px;
      font-size: 10px;
      line-height: 15px;
      color: var(--color-text-default);
      background: var(--color-bg-tags);
      border: 1px solid var(--color-border-default);
    }
  }
  .host-port-link {
    color: var(--color-main-green);
    cursor: pointer;
    &:hover {
      text-decoration: underline;
    }
  }
  .net-stack-cell {
    display: flex;
    flex-direction: column;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11px;
    line-height: 1.25;
  }
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  &.is-online {
    background: #34c388;
  }
  &.is-stale {
    background: #e6a23c;
  }
  &.is-offline {
    background: #a2a9b0;
  }
}

.mono-cell {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
}

.ellipsis-cell {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-muted {
  color: var(--color-text-light);
}

.heat-cell {
  display: inline-block;
  min-width: 58px;
  padding: 2px 6px;
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
  &.is-ok {
    color: #34c388;
    background: rgba(52, 195, 136, 0.14);
  }
  &.is-warn {
    color: #e6a23c;
    background: rgba(230, 162, 60, 0.18);
  }
  &.is-danger {
    color: #f56c6c;
    background: rgba(245, 108, 108, 0.18);
  }
  &.is-empty {
    color: var(--color-text-light);
  }
}

.multi-trends-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(225px, 1fr));
  gap: 10px;
}

.detail-meta-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding: 6px 10px;
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  background: var(--color-bg-normal);
  font-size: 11.5px;
  color: var(--color-text-light);
  .meta-ip-chip {
    padding: 1px 7px;
    border-radius: 4px;
    border: 1px solid var(--color-border-default);
    background: var(--color-bg-tags);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    color: var(--color-main-green);
    cursor: pointer;
    &:hover {
      border-color: var(--color-main-green);
    }
  }
}

.detail-top-grid {
  display: grid;
  grid-template-columns: minmax(290px, 1.05fr) minmax(260px, 1fr) minmax(290px, 1.15fr);
  gap: 10px;
}

.stats-gauges-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  .stat-trio {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .stat-box {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 7px 9px;
    border: 1px solid var(--color-border-default);
    border-radius: 6px;
    background: var(--color-bg-primary);
    .stat-label {
      font-size: 11px;
      color: var(--color-text-light);
    }
    .stat-value {
      font-size: 15px;
      font-weight: 600;
      color: var(--color-text-title);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .stat-sub {
      font-size: 10.5px;
      color: var(--color-text-light);
    }
  }
  .gauge-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    &.has-gpu {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
}

.bar-gauge-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 224px;
  overflow-y: auto;
  .bar-gauge-item {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .bar-gauge-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    .bar-mount {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
      color: var(--color-text-title);
      .bar-fs {
        margin-left: 4px;
        font-style: normal;
        font-size: 10px;
        color: var(--color-text-light);
      }
    }
    .bar-bytes {
      flex-shrink: 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 10.5px;
      color: var(--color-text-light);
    }
    .bar-pct {
      min-width: 48px;
      padding: 1px 5px;
      font-size: 10.5px;
    }
  }
  .bar-track {
    height: 7px;
    border-radius: 4px;
    background: var(--color-border-default);
    overflow: hidden;
    .bar-fill {
      height: 100%;
      border-radius: 4px;
      transition: width 0.25s ease;
    }
  }
}

.mini-stat-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 8px;
  .mini-stat-chip {
    display: flex;
    flex-direction: column;
    padding: 4px 7px;
    border-radius: 5px;
    border: 1px solid var(--color-border-default);
    background: var(--color-bg-primary);
    .ms-label {
      font-size: 10px;
      color: var(--color-text-light);
    }
    .ms-val {
      font-size: 13px;
      font-weight: 600;
      color: var(--color-text-title);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
  }
}

.detail-charts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  .chart-wide {
    grid-column: 1 / -1;
  }
}

.per-core-strip {
  margin-top: 8px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 5px;
  .core-mini {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    color: var(--color-text-light);
    .core-mini-lbl {
      width: 22px;
      flex-shrink: 0;
    }
    .core-mini-track {
      flex: 1;
      height: 5px;
      border-radius: 3px;
      background: var(--color-border-default);
      overflow: hidden;
    }
    .core-mini-fill {
      height: 100%;
      border-radius: 3px;
    }
    .core-mini-val {
      width: 28px;
      text-align: right;
      flex-shrink: 0;
    }
  }
}

.sub-table {
  margin-top: 8px;
}

.nic-name-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}

.disk-io-pills {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  .io-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px;
    border-radius: 4px;
    border: 1px solid var(--color-border-default);
    background: var(--color-bg-primary);
    font-size: 11px;
    .io-dev {
      font-weight: 600;
      color: var(--color-text-title);
    }
    .io-val {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      color: var(--color-text-light);
    }
  }
}

.gpu-vram-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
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

.locked-panel {
  .locked-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--monitor-warn, #e6a23c);
  }
  .locked-desc {
    font-size: 12.5px;
    color: var(--color-text-default);
    margin: 8px 0 12px;
  }
}

@media (max-width: 1160px) {
  .detail-top-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 980px) {
  .detail-charts-grid {
    grid-template-columns: 1fr;
  }
}
</style>

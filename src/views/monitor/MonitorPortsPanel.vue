<template>
  <div class="panel-card ports-panel">
    <div class="ports-panel-header">
      <div class="ports-header-left">
        <span class="panel-title">{{ $t('monitor.portsPanelTitle') }}</span>
        <div class="ports-pills">
          <span class="ports-pill is-total">{{ $t('monitor.portsSummary', { total: summary.total }) }}</span>
          <span v-if="summary.entries !== summary.total" class="ports-pill">
            {{ $t('monitor.portsEntriesCount', { count: summary.entries }) }}
          </span>
          <span class="ports-pill is-tcp">TCP {{ summary.tcp }}</span>
          <span class="ports-pill is-udp">UDP {{ summary.udp }}</span>
          <span v-if="ports.length >= maxCollectedPorts" class="ports-pill is-cap">
            {{ $t('monitor.portsTruncatedHint', { max: maxCollectedPorts }) }}
          </span>
        </div>
      </div>

      <div class="ports-header-right">
        <el-radio-group v-model="protocolFilter" size="small" class="ports-proto-group">
          <el-radio-button value="all">{{ $t('monitor.portsFilterAll') }}</el-radio-button>
          <el-radio-button value="tcp">TCP</el-radio-button>
          <el-radio-button value="udp">UDP</el-radio-button>
        </el-radio-group>
        <el-input
          v-model.trim="keyword"
          size="small"
          clearable
          class="ports-search-input"
          :placeholder="$t('monitor.portsSearchPlaceholder')"
        />
      </div>
    </div>

    <el-table
      :data="filteredPorts"
      size="small"
      border
      :max-height="maxHeight"
      :empty-text="String(ports.length === 0 ? $t('common.noData') : $t('monitor.portsEmptyMatch'))"
      class="ports-table"
    >
      <el-table-column prop="port" :label="$t('monitor.colPort')" width="84" sortable align="right">
        <template #default="{ row }">
          <el-tooltip placement="top" :content="String($t('monitor.clickToCopy'))">
            <span class="port-num-cell" @click="copyText(String(row.port))">{{ row.port }}</span>
          </el-tooltip>
        </template>
      </el-table-column>

      <el-table-column prop="protocol" :label="$t('monitor.colProtocol')" width="74" align="center">
        <template #default="{ row }">
          <el-tag size="small" :type="row.protocol === 'tcp' ? 'success' : 'warning'">
            {{ row.protocol.toUpperCase() }}
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column prop="address" :label="$t('monitor.colListenAddr')" width="140" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="mono-cell">{{ row.address }}</span>
        </template>
      </el-table-column>

      <el-table-column prop="state" :label="$t('monitor.colPortState')" width="88" align="center">
        <template #default="{ row }">
          <span class="mono-cell cell-muted">{{ row.state || '—' }}</span>
        </template>
      </el-table-column>

      <el-table-column :label="$t('monitor.colPid')" width="82" sortable :sort-method="sortByPid" align="right">
        <template #default="{ row }">
          <span class="mono-cell">{{ row.pid !== undefined ? row.pid : '—' }}</span>
        </template>
      </el-table-column>

      <el-table-column
        prop="processName"
        :label="$t('monitor.colProcessName')"
        min-width="150"
        sortable
        :sort-method="sortByProcessName"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          <span v-if="row.processName" class="proc-name-cell">{{ row.processName }}</span>
          <span v-else class="cell-muted">—</span>
        </template>
      </el-table-column>

      <el-table-column prop="processPath" :label="$t('monitor.colProcessPath')" min-width="280">
        <template #default="{ row }">
          <el-tooltip
            v-if="row.processPath"
            placement="top"
            :show-after="200"
            :content="`${row.processPath} (${$t('monitor.clickToCopy')})`"
          >
            <span class="proc-path-cell mono-cell" @click="copyText(row.processPath)">
              {{ row.processPath }}
            </span>
          </el-tooltip>
          <span v-else class="cell-muted">—</span>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { clipboard } from 'electron'
import { MAX_COLLECTED_PORTS, MonitorPortMetric, countActivePorts } from '@/utils/monitorProtocol'

export default defineComponent({
  name: 'MonitorPortsPanel',
  props: {
    ports: {
      type: Array as PropType<MonitorPortMetric[]>,
      required: true,
    },
    maxHeight: {
      type: Number,
      default: 340,
    },
  },
  data() {
    return {
      protocolFilter: 'all' as 'all' | 'tcp' | 'udp',
      keyword: '',
      maxCollectedPorts: MAX_COLLECTED_PORTS,
    }
  },
  computed: {
    summary(): { total: number; tcp: number; udp: number; entries: number } {
      return countActivePorts(this.ports)
    },
    filteredPorts(): MonitorPortMetric[] {
      const kw = this.keyword.trim().toLowerCase()
      return this.ports.filter((item) => {
        if (this.protocolFilter !== 'all' && item.protocol !== this.protocolFilter) return false
        if (!kw) return true
        return (
          String(item.port).includes(kw) ||
          item.address.toLowerCase().includes(kw) ||
          (item.pid !== undefined && String(item.pid).includes(kw)) ||
          (item.processName ? item.processName.toLowerCase().includes(kw) : false) ||
          (item.processPath ? item.processPath.toLowerCase().includes(kw) : false)
        )
      })
    },
  },
  methods: {
    sortByPid(a: MonitorPortMetric, b: MonitorPortMetric): number {
      return (a.pid ?? -1) - (b.pid ?? -1)
    },
    sortByProcessName(a: MonitorPortMetric, b: MonitorPortMetric): number {
      const na = a.processName?.trim() || ''
      const nb = b.processName?.trim() || ''
      if (!na && !nb) return 0
      if (!na) return 1
      if (!nb) return -1
      return na.localeCompare(nb)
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
  },
})
</script>

<style lang="scss" scoped>
.ports-panel {
  padding: 10px 12px;
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  background: var(--color-bg-normal);
  min-width: 0;
}

.ports-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 8px;
}

.ports-header-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  .panel-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--color-text-title);
  }
}

.ports-pills {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ports-pill {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-tags);
  color: var(--color-text-light);
  &.is-total {
    color: var(--color-text-title);
    background: var(--color-bg-primary);
  }
  &.is-tcp {
    color: var(--color-main-green);
    border-color: rgba(52, 195, 136, 0.32);
    background: rgba(52, 195, 136, 0.12);
  }
  &.is-udp {
    color: var(--monitor-warn, #e6a23c);
    border-color: rgba(230, 162, 60, 0.36);
    background: rgba(230, 162, 60, 0.14);
  }
  &.is-cap {
    color: var(--monitor-warn, #e6a23c);
    border-color: rgba(230, 162, 60, 0.36);
    background: rgba(230, 162, 60, 0.1);
  }
}

.ports-header-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  .ports-proto-group {
    flex-shrink: 0;
    :deep(.el-radio-button) {
      margin-right: 0;
    }
    :deep(.el-radio-button__inner) {
      padding: 5px 10px;
      font-size: 11.5px;
    }
  }
  .ports-search-input {
    width: 220px;
  }
}

.ports-table {
  width: 100%;
}

.mono-cell {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
}

.cell-muted {
  color: var(--color-text-light);
}

.port-num-cell {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-main-green);
  cursor: pointer;
  &:hover {
    text-decoration: underline;
  }
}

.proc-name-cell {
  font-weight: 500;
  color: var(--color-text-title);
}

.proc-path-cell {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-default);
  cursor: pointer;
  &:hover {
    color: var(--color-main-green);
    text-decoration: underline;
  }
}
</style>

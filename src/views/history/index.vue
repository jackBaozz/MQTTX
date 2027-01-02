<template>
  <main class="history rightbar">
    <header class="titlebar">
      <h1>{{ h('title') }}</h1>
      <div class="actions">
        <el-button :disabled="exporting" @click="showStorage">{{ h('storage') }}</el-button>
        <el-dropdown trigger="click" :disabled="!total || busy || exporting" @command="download">
          <el-button :disabled="!total || busy || exporting" :loading="exporting">
            {{ $t('connections.exportData') }} {{ exporting ? progress + ' / ' + total : '' }}
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="csv">CSV</el-dropdown-item>
              <el-dropdown-item command="json">JSON</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>
    <form class="filters" @submit.prevent="search">
      <el-select v-model="draft.connectionId" clearable filterable :placeholder="h('any')">
        <el-option v-for="item in connections" :key="item.id" :label="item.name" :value="item.id">
          {{ item.name }} · {{ item.host }}:{{ item.port }}
        </el-option>
      </el-select>
      <el-input v-model="draft.topic" clearable placeholder="Topic" />
      <el-input v-model="draft.payload" clearable placeholder="Payload" />
      <el-select v-model="draft.out" clearable :placeholder="h('direction')">
        <el-option :label="$t('connections.received')" :value="0" />
        <el-option :label="$t('connections.published')" :value="1" />
      </el-select>
      <el-select v-model="draft.qos" clearable placeholder="QoS">
        <el-option v-for="n in [0, 1, 2]" :key="n" :label="'QoS ' + n" :value="n" />
      </el-select>
      <el-select v-model="draft.retain" clearable placeholder="Retain">
        <el-option v-for="n in [0, 1]" :key="n" :label="'Retain · ' + h(n ? 'yes' : 'no')" :value="n" />
      </el-select>
      <div class="times">
        <el-date-picker
          v-for="key in dateKeys"
          :key="key"
          v-model="draft[key]"
          type="datetime"
          :format="sqliteDateFormat"
          :value-format="sqliteDateFormat"
          :placeholder="h(key)"
          :default-time="key === 'end' ? endOfDay : undefined"
        />
        <div class="actions">
          <el-button :disabled="exporting" @click="reset">{{ $t('common.reset') }}</el-button>
          <el-button type="primary" native-type="submit" :loading="busy" :disabled="exporting">{{
            $t('connections.search')
          }}</el-button>
        </div>
      </div>
    </form>
    <section class="results">
      <el-table ref="table" v-loading="busy" :data="rows" height="100%" row-key="id" @row-click="openDetail">
        <el-table-column prop="createAt" :label="h('time')" width="202">
          <template #default="{ row }"
            ><el-button link @click.stop="openDetail(row)">{{ row.createAt }}</el-button></template
          >
        </el-table-column>
        <el-table-column :label="h('connection')" min-width="126" show-overflow-tooltip>
          <template #default="{ row }">{{ names.get(row.connectionId) || row.connectionId }}</template>
        </el-table-column>
        <el-table-column :label="h('direction')" width="104">
          <template #default="{ row }"
            ><span :class="{ sent: row.out }">{{ row.out ? '↑' : '↓' }} {{ direction(row) }}</span></template
          >
        </el-table-column>
        <el-table-column prop="topic" label="Topic" min-width="150" show-overflow-tooltip />
        <el-table-column prop="payload" label="Payload" min-width="185" show-overflow-tooltip />
        <el-table-column label="QoS" prop="qos" width="60" />
        <el-table-column label="Retain" width="76">
          <template #default="{ row }">{{ h(row.retain ? 'yes' : 'no') }}</template>
        </el-table-column>
      </el-table>
    </section>
    <footer>
      <el-button :disabled="busy || exporting" @click="refresh">{{ $t('common.refresh') }}</el-button>
      <el-pagination
        :current-page="page"
        :page-size="limit"
        :page-sizes="[20, 50, 100, 200]"
        :total="total"
        :pager-count="5"
        :disabled="busy || exporting"
        layout="total, sizes, prev, pager, next, jumper"
        @size-change="resize"
        @current-change="jump"
      />
    </footer>
    <el-dialog v-model="detailVisible" :title="h('detail')" width="72%">
      <template v-if="detail">
        <div class="summary">
          {{ names.get(detail.connectionId) }} · {{ detail.createAt }} · {{ direction(detail) }} · QoS
          {{ detail.qos }} · Retain {{ h(detail.retain ? 'yes' : 'no') }}
        </div>
        <h3>{{ detail.topic }}</h3>
        <pre>{{ detail.payload }}</pre>
        <details v-if="detail.meta">
          <summary>Meta</summary>
          <pre>{{ detail.meta }}</pre>
        </details>
      </template>
      <template #footer>
        <el-button @click="copyPayload">{{ $t('common.copy') }} Payload</el-button>
        <el-button type="primary" :disabled="!detail || !names.has(detail.connectionId)" @click="replay">{{
          h('replay')
        }}</el-button>
      </template>
    </el-dialog>
    <el-dialog v-model="storageVisible" :title="h('storage')" width="82%">
      <p>{{ h('note') }}</p>
      <el-table v-loading="statsBusy" :data="stats" max-height="420">
        <el-table-column prop="name" :label="h('connection')" min-width="175" show-overflow-tooltip>
          <template #default="{ row }">{{ row.name }} · {{ row.host }}:{{ row.port }}</template>
        </el-table-column>
        <el-table-column prop="count" :label="h('count')" width="110" />
        <el-table-column :label="h('size')" width="142"
          ><template #default="{ row }">{{ formatBytes(row.bytes) }}</template></el-table-column
        >
        <el-table-column :label="h('days')" width="165">
          <template #default="{ row }"
            ><el-input-number
              v-model="row.days"
              :min="0"
              :max="36500"
              :precision="0"
              controls-position="right"
              size="small"
          /></template>
        </el-table-column>
        <el-table-column width="106">
          <template #default="{ row }"
            ><el-button
              link
              type="primary"
              :disabled="saving || row.days == null || row.days === row.saved"
              @click="save(row)"
              >{{ $t('common.save') }}</el-button
            ></template
          >
        </el-table-column>
      </el-table>
    </el-dialog>
  </main>
</template>

<script setup lang="ts">
import {
  computed,
  getCurrentInstance,
  onActivated,
  onDeactivated,
  onMounted,
  onBeforeUnmount,
  ref,
  shallowRef,
} from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, ElPagination } from 'element-plus'
import { clipboard, ipcRenderer } from 'electron'
import { dialog, getCurrentWindow } from '@electron/remote'
import useServices from '@/database/useServices'
import type { HistoryFilter, HistoryConnection, HistoryRow, HistorySnapshot } from '@/database/messageHistory'
import { sqliteDateFormat } from '@/utils/time'
import { formatBytes } from '@/utils/formatter'
import { prepareHistoryDraft, takeHistoryDraft } from '@/utils/historyDraft'
import { exportHistory } from '@/utils/historyExport'

defineOptions({ name: 'MessageHistory' })

const vm = getCurrentInstance()!.proxy!
const h = (key: string, params: Record<string, string | number> = {}) =>
  String(vm.$t('connections.historyCenter.' + key, params))
const direction = (row: HistoryRow) => vm.$t(row.out ? 'connections.published' : 'connections.received')
const router = useRouter()
const { messageService: service } = useServices()
const draft = ref<HistoryFilter>({})
const dateKeys = ['start', 'end'] as const
const endOfDay = new Date(2000, 0, 1, 23, 59, 59, 999)
const connections = shallowRef<HistoryConnection[]>([])
const names = computed(() => new Map(connections.value.map((c) => [c.id, c.name])))
const rows = shallowRef<HistoryRow[]>([])
const table = ref<{ setScrollTop: (top: number) => void }>()
const limit = ref(50),
  page = ref(1),
  total = ref(0)
const busy = ref(false),
  exporting = ref(false),
  progress = ref(0)
const detail = shallowRef<HistoryRow>(),
  detailVisible = ref(false)
type StorageRow = HistoryConnection & { saved: number }
const stats = ref<StorageRow[]>([])
const storageVisible = ref(false),
  statsBusy = ref(false),
  saving = ref(false)
let applied: HistoryFilter = {}
let snapshot: HistorySnapshot | undefined
let generation = 0
let detailRequest = 0
const error = (e: unknown) => ElMessage.error(String(e))

async function load(filter: HistoryFilter, target: number, anchor?: HistorySnapshot, size = limit.value) {
  const request = ++generation
  busy.value = true
  try {
    const result = await service.historyPage(filter, { snapshot: anchor, offset: (target - 1) * size, limit: size })
    if (request !== generation) return
    if (result.expired) {
      ElMessage.warning(h('expired'))
      return
    }
    applied = filter
    snapshot = result.snapshot
    if (anchor == null) total.value = result.total
    rows.value = result.rows
    limit.value = size
    page.value = target
    table.value?.setScrollTop(0)
  } catch (e) {
    error(e)
  } finally {
    if (request === generation) busy.value = false
  }
}
function search() {
  if (exporting.value) return
  const filter = { ...draft.value }
  for (const key of ['out', 'retain', 'qos'] as const) {
    if (typeof filter[key] !== 'number') delete filter[key]
  }
  if (filter.start && filter.end && filter.start > filter.end) {
    ElMessage.warning(h('invalid'))
    return
  }
  void load(filter, 1)
}
function reset() {
  draft.value = {}
  search()
}
function jump(n: number) {
  if (!busy.value && n !== page.value) void load(applied, n, snapshot)
}
function resize(n: number) {
  void load(applied, 1, snapshot, n)
}
async function refresh() {
  try {
    connections.value = await service.historyConnections()
    await load(applied, 1)
  } catch (e) {
    error(e)
  }
}
async function openDetail(row: HistoryRow) {
  const request = ++detailRequest
  try {
    const data = await service.historyDetail(row.id)
    if (request !== detailRequest) return
    if (!data) {
      ElMessage.warning(h('missing'))
      return
    }
    detail.value = data
    detailVisible.value = true
  } catch (e) {
    error(e)
  }
}
function copyPayload() {
  if (detail.value) clipboard.writeText(detail.value.payload)
}
async function confirmAction(text: string) {
  return ElMessageBox.confirm(text, h('title'), { type: 'warning' }).then(
    () => true,
    () => false,
  )
}
async function replay() {
  const row = detail.value
  if (!row || !(await confirmAction(h('draft', { name: names.value.get(row.connectionId) ?? '' })))) return
  prepareHistoryDraft(row)
  try {
    const failure = await router.push({ name: 'ConnectionDetails', params: { id: row.connectionId } })
    if (failure) takeHistoryDraft(row.connectionId)
  } catch (e) {
    takeHistoryDraft(row.connectionId)
    error(e)
  }
}
async function showStorage() {
  storageVisible.value = true
  statsBusy.value = true
  stats.value = []
  try {
    const list = await service.historyConnections(true)
    stats.value = list.map((c) => ({ ...c, saved: c.days }))
  } catch (e) {
    error(e)
  } finally {
    statsBusy.value = false
  }
}
async function save(row: StorageRow) {
  const { days, id } = row
  const name = `${row.name} · ${row.host}:${row.port}`
  saving.value = true
  try {
    if (days && !(await confirmAction(h('warn', { name, days })))) return
    await service.setHistoryRetention(id, days)
    row.saved = days
  } catch (e) {
    error(e)
  } finally {
    saving.value = false
  }
}
let dirty = false
let isActive = true
let pendingPruneRefresh = false
function pruned() {
  if (!isActive) {
    pendingPruneRefresh = true
    return
  }
  if (exporting.value) {
    dirty = true
    return
  }
  void refresh()
  // Do not discard unsaved policy edits while a background cleanup finishes.
  if (storageVisible.value) {
    void service
      .historyConnections(true)
      .then((list) => {
        const fresh = new Map(list.map((item) => [item.id, item]))
        for (const row of stats.value) {
          const item = fresh.get(row.id)
          if (item) {
            row.count = item.count
            row.bytes = item.bytes
          }
        }
      })
      .catch(error)
  }
}
async function download(format: 'csv' | 'json') {
  if (exporting.value || busy.value || !total.value) return
  exporting.value = true
  progress.value = 0
  const filter = applied,
    anchor = snapshot
  try {
    const result = await dialog.showSaveDialog(getCurrentWindow(), {
      defaultPath: 'MQTTX-history.' + format,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    })
    if (result.canceled || !result.filePath) return
    const n = await exportHistory(
      result.filePath,
      format,
      names.value,
      async (before) => {
        const batch = await service.historyPage(filter, { snapshot: anchor, limit: 50, before, full: true })
        if (batch.expired) throw new Error(h('expired'))
        return batch.rows
      },
      (count) => {
        progress.value = count
      },
    )
    ElMessage.success(h('done', { n }))
  } catch (e) {
    error(e)
  } finally {
    exporting.value = false
    if (dirty) {
      dirty = false
      pruned()
    }
  }
}
onMounted(() => {
  ipcRenderer.on('history:pruned', pruned)
  void refresh()
})
onActivated(() => {
  isActive = true
  if (pendingPruneRefresh) {
    pendingPruneRefresh = false
    void refresh()
  } else {
    void service
      .historyConnections()
      .then((list) => {
        connections.value = list
      })
      .catch(() => undefined)
  }
})
onDeactivated(() => {
  isActive = false
})
onBeforeUnmount(() => {
  generation++
  detailRequest++
  ipcRenderer.removeListener('history:pruned', pruned)
})
</script>

<style scoped lang="scss">
.history {
  display: flex;
  flex-direction: column;
  padding: 0 20px 16px;
  box-sizing: border-box;
  overflow: auto;
  color: var(--color-text-default);
  header,
  footer,
  .actions,
  .times {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  header,
  footer {
    justify-content: space-between;
  }
  .actions,
  footer {
    -webkit-app-region: no-drag;
    flex-wrap: wrap;
  }
  .actions .el-button + .el-button {
    margin-left: 0;
  }
  .filters,
  .results {
    background: var(--color-bg-normal);
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
  }
  .filters {
    display: grid;
    grid-template-columns: 1.5fr 1fr 1.35fr 1fr 0.7fr 1fr;
    gap: 12px;
    padding: 14px;
  }
  .filters > * {
    min-width: 0;
  }
  .times {
    grid-column: 1/-1;
    flex-wrap: wrap;
  }
  .times :deep(.el-date-editor) {
    width: 245px;
    max-width: 100%;
  }
  .times .actions {
    margin-left: auto;
  }
  .results {
    flex: 1;
    min-height: 220px;
    overflow: hidden;
    margin: 14px 0;
  }
  .results :deep(.el-table__row) {
    cursor: pointer;
  }
  .sent {
    color: var(--color-main-green);
  }
  pre,
  h3,
  .summary {
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    user-select: text;
    margin: 12px 0;
  }
  pre {
    background: var(--color-bg-primary);
    padding: 14px;
    max-height: 40vh;
    overflow: auto;
    line-height: 1.6;
  }
  p {
    margin: 0 0 14px;
    line-height: 1.6;
  }
  @media (max-width: 1150px) {
    .filters {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
}
</style>

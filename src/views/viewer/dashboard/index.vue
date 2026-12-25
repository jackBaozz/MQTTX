<template>
  <div class="dashboards" :class="{ 'is-resizing': resizing }">
    <transition name="slide">
      <div v-show="showDashboardsList" class="dashboards-left-panel" :style="{ width: `${listWidth}px` }">
        <dashboards-list
          :dashboards="dashboards"
          :selected-id="selectedDashboardId"
          @toggle-list="showDashboardsList = $event"
          @dashboard-selected="onDashboardSelected"
          @create-dashboard="toCreateDashboard"
          @reordered="onDashboardsReordered"
          @edit-dashboard="onEditDashboardFromList"
          @delete-dashboard="onDeleteDashboardFromList"
        />
      </div>
    </transition>
    <div
      v-show="showDashboardsList"
      class="dashboards-list-resizer"
      :style="{ left: `${listOffset}px` }"
      @mousedown.prevent="startResize"
    ></div>

    <DashboardHeader
      ref="header"
      :show-dashboards-list="showDashboardsList"
      :list-offset="listOffset"
      :selected-dashboard-id="selectedDashboardId"
      :dashboards="dashboards"
      :selected-dashboard="selectedDashboard"
      :time-range-model="timeRangeModel"
      :time-range-type="timeRangeType"
      :duration="duration"
      :is-adding-widget="isAddingWidget"
      @toggle-list="showDashboardsList = $event"
      @dashboard-selected="onDashboardSelected"
      @add-visualization="toAddVisualization"
      @time-range-select="onTimeRangeSelect"
      @save-dashboard="saveDashboard"
      @cancel-add="cancelAdd"
    />

    <DashboardContent
      :loading-state="loadingState"
      :show-dashboards-list="showDashboardsList"
      :list-offset="listOffset"
      :selected-dashboard-id="selectedDashboardId"
      :dashboard-widgets="dashboardWidgets"
      :time-range="timeRange"
      :time-range-type="timeRangeType"
      :duration="duration"
      :is-empty="isEmpty"
      :is-adding-widget="isAddingWidget"
      :editing-widget="editingWidget"
      :selected-dashboard-has-widgets="selectedDashboardHasWidgets"
      @create-dashboard="toCreateDashboard"
      @add-visualization="toAddVisualization"
      @layout-changed="onLayoutChanged"
      @edit-widget="onEditWidget"
      @remove-widget="onRemoveWidget"
      @refresh-widgets="loadCurrentDashboardWidgets"
      @create-widget="createWidget"
      @cancel-add="cancelAdd"
    />

    <my-dialog
      v-model:visible="showCreateDialog"
      :title="$t('viewer.createDashboard')"
      width="420px"
      class="create-dashboard-dialog"
      :btn-disabled="!newDashboard.name.trim()"
      @open="focusNewDashboardName"
      @confirm="createDashboard"
      @keyup-enter="createDashboard"
      @close="newDashboard = { name: '', description: '' }"
    >
      <el-form label-position="top" size="small" :model="newDashboard" @submit.prevent>
        <el-form-item :label="$t('connections.name')" required>
          <el-input ref="newDashboardName" v-model="newDashboard.name" />
        </el-form-item>
        <el-form-item :label="$t('viewer.description')">
          <el-input v-model="newDashboard.description" type="textarea" :rows="3" resize="none" />
        </el-form-item>
      </el-form>
    </my-dialog>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import DashboardsList from './DashboardsList.vue'
import DashboardHeader from './DashboardHeader.vue'
import DashboardContent from './DashboardContent.vue'
import MyDialog from '@/components/MyDialog.vue'
import useServices from '@/database/useServices'
import time from '@/utils/time'
import { globalEventBus } from '@/utils/globalEventBus'
import { AGENT_DATA_CHANGED, AgentDataChangedPayload } from '@/utils/ai/agent/agentEvents'
import { trackDrag } from '@/utils/trackDrag'

// The list card sits this far from the edge of the dashboard area, which is
// also the gap between the card and the widgets.
const LIST_INSET = 12
const LIST_MIN_WIDTH = 160
const LIST_MAX_WIDTH = 400
const LIST_WIDTH_KEY = 'mqttx_dashboard_list_width'

const clampListWidth = (width: number) => Math.min(LIST_MAX_WIDTH, Math.max(LIST_MIN_WIDTH, width))

const readListWidth = (): number => {
  try {
    const width = Number(window.localStorage.getItem(LIST_WIDTH_KEY))
    return width ? clampListWidth(width) : 220
  } catch (e) {
    return 220
  }
}

export default defineComponent({
  name: 'Dashboards',
  components: {
    DashboardsList,
    DashboardHeader,
    DashboardContent,
    MyDialog,
  },
  data() {
    return {
      showDashboardsList: true,
      listWidth: readListWidth(),
      resizing: false,
      stopResizing: null as (() => void) | null,
      showCreateDialog: false,
      newDashboard: { name: '', description: '' },
      isAddingWidget: false,
      editingWidget: null as WidgetModel | null,
      // === CONSOLIDATED LOADING STATE ===
      loadingState: {
        widgets: false,
        initializing: false,
      },
      dashboards: [] as DashboardModel[],
      selectedDashboard: null as DashboardModel | null,
      selectedDashboardId: null as string | null,
      dashboardWidgets: [] as WidgetModel[],
      isSelectingDashboard: false,
      timeRange: [time.getDateBefore(24 * 60), time.getNowDate()] as [string, string],
      timeRangeType: 'live' as 'live' | 'static',
      duration: 24 * 60,
      layoutSaveTimer: null as number | null,
      pendingLayoutUpdates: [] as Array<{ id: string; x: number; y: number; w: number; h: number }>,
    }
  },
  computed: {
    listOffset(): number {
      return LIST_INSET + this.listWidth
    },
    isEmpty(): boolean {
      return this.dashboards.length === 0
    },
    selectedDashboardHasWidgets(): boolean {
      return this.dashboardWidgets.length > 0
    },
    timeRangeModel: {
      get(): [string, string] {
        if (!this.timeRange || this.timeRange.length !== 2 || !this.timeRange[0] || !this.timeRange[1]) {
          return [time.getDateBefore(24 * 60), time.getNowDate()]
        }
        return this.timeRange
      },
      set(val: [string, string] | null) {
        this.timeRange =
          val && val.length === 2 && val[0] && val[1]
            ? (val as [string, string])
            : [time.getDateBefore(24 * 60), time.getNowDate()]
      },
    },
  },
  async mounted() {
    await this.initializeComponent()
    globalEventBus.on(AGENT_DATA_CHANGED, this.onAgentDataChanged)
  },
  beforeUnmount() {
    globalEventBus.off(AGENT_DATA_CHANGED, this.onAgentDataChanged)
    this.stopResizing?.()
    if (this.layoutSaveTimer) {
      window.clearTimeout(this.layoutSaveTimer)
      this.layoutSaveTimer = null
    }
    this.pendingLayoutUpdates = []
  },
  methods: {
    startResize(event: MouseEvent): void {
      const startWidth = this.listWidth
      this.resizing = true
      this.stopResizing = trackDrag(
        event,
        (dx) => (this.listWidth = clampListWidth(startWidth + dx)),
        () => {
          this.resizing = false
          try {
            window.localStorage.setItem(LIST_WIDTH_KEY, String(this.listWidth))
          } catch (e) {
            this.$log?.error?.((e as Error).toString())
          }
        },
      )
    },
    /** The agent changed a dashboard or widget: reload the list and the current dashboard */
    async onAgentDataChanged({ domain }: AgentDataChangedPayload) {
      if (domain !== 'dashboards') return
      await this.refreshDashboards()
      await this.loadCurrentDashboardWidgets()
    },
    async initializeComponent(): Promise<void> {
      this.loadingState.initializing = true
      try {
        await this.loadDashboards()
        await this.setInitialDashboardSelection()
        await this.loadCurrentDashboardWidgets()
      } finally {
        this.loadingState.initializing = false
      }
    },
    handleError(error: Error, context: string): void {
      this.$log?.error?.(`[DASHBOARDS-${context}] ${error.toString()}`)
      this.$message.error(`${context} failed: ${error.message}`)
    },
    async loadDashboards(): Promise<void> {
      try {
        const { dashboardService } = useServices()
        this.dashboards = await dashboardService.getAll()
      } catch (error) {
        this.handleError(error as Error, 'Loading dashboards')
        this.dashboards = []
      }
    },
    async setInitialDashboardSelection(): Promise<void> {
      if (this.isEmpty) {
        this.clearDashboardSelection()
        return
      }

      const persistedId = this.getPersistedDashboardId()
      const dashboard = persistedId ? this.dashboards.find((d) => d.id === persistedId) : this.dashboards[0]

      if (dashboard) {
        this.setSelectedDashboard(dashboard, false) // Don't persist on initial load
      }
    },
    async loadCurrentDashboardWidgets(): Promise<void> {
      if (!this.selectedDashboardId) {
        this.dashboardWidgets = []
        return
      }

      this.loadingState.widgets = true
      try {
        const { widgetService } = useServices()
        this.dashboardWidgets = await widgetService.getAll(this.selectedDashboardId)
      } catch (error) {
        this.handleError(error as Error, 'Loading dashboard widgets')
        this.dashboardWidgets = []
      } finally {
        this.loadingState.widgets = false
      }
    },
    /** Reloads the dashboard list and keeps the current selection in sync. */
    async refreshDashboards(): Promise<void> {
      await this.loadDashboards()

      if (this.selectedDashboardId) {
        const found = this.dashboards.find((d) => d.id === this.selectedDashboardId)
        if (found) {
          this.selectedDashboard = found
        } else {
          this.clearDashboardSelection()
        }
      }
    },
    setSelectedDashboard(dashboard: DashboardModel, persist = true): void {
      this.selectedDashboard = dashboard
      this.selectedDashboardId = dashboard.id || null

      // Load time range settings from dashboard global settings
      this.loadTimeRangeSettings()

      if (persist && dashboard.id) {
        this.persistDashboardId(dashboard.id)
      }
    },
    clearDashboardSelection(): void {
      this.selectedDashboard = null
      this.selectedDashboardId = null
      this.dashboardWidgets = []
      this.clearPersistedDashboardId()
    },
    async selectDashboard(dashboard: DashboardModel): Promise<void> {
      if (this.isSelectingDashboard) return
      this.isSelectingDashboard = true

      try {
        this.setSelectedDashboard(dashboard)
        await this.loadCurrentDashboardWidgets()
      } finally {
        this.isSelectingDashboard = false
      }
    },
    getPersistedDashboardId(): string | null {
      try {
        return window.localStorage.getItem('mqttx_last_dashboard_id')
      } catch (e) {
        return null
      }
    },
    persistDashboardId(id: string): void {
      try {
        window.localStorage.setItem('mqttx_last_dashboard_id', id)
      } catch (e) {
        this.$log?.error?.((e as Error).toString())
      }
    },
    clearPersistedDashboardId(): void {
      try {
        window.localStorage.removeItem('mqttx_last_dashboard_id')
      } catch (e) {
        this.$log?.error?.((e as Error).toString())
      }
    },
    async onDashboardSelected(dashboard: DashboardModel): Promise<void> {
      await this.selectDashboard(dashboard)
    },
    async onDashboardsReordered(newOrderIds: string[]): Promise<void> {
      const idToDashboard = new Map(this.dashboards.map((d) => [d.id, d]))
      this.dashboards = newOrderIds.map((id) => idToDashboard.get(id)).filter(Boolean) as DashboardModel[]

      try {
        const { dashboardService } = useServices()
        const orderUpdates = newOrderIds
          .map((id, index) => (id ? { id, orderId: index + 1 } : null))
          .filter((update): update is { id: string; orderId: number } => update !== null)

        const success = await dashboardService.updateOrders(orderUpdates)
        if (!success) {
          this.$message.error(String(this.$t('viewer.failedToSaveDashboardOrder')))
          await this.refreshDashboards()
        }
      } catch (error) {
        this.$log?.error?.(`[DASHBOARDS-order] ${(error as Error).toString()}`)
        this.$message.error(String(this.$t('viewer.failedToSaveDashboardOrder')))
        await this.refreshDashboards()
      }
    },
    onEditDashboardFromList(dashboard: DashboardModel): void {
      this.setSelectedDashboard(dashboard)
      // The header holds the rename form; wait for it to receive the selection
      this.$nextTick(() => (this.$refs.header as any).toEditDashboard())
    },
    async onDeleteDashboardFromList(dashboard: DashboardModel): Promise<void> {
      if (!dashboard?.id) return

      try {
        await this.$confirm(String(this.$t('common.confirmDelete')), String(this.$t('common.confirm')), {
          type: 'warning',
        })
      } catch (e) {
        return
      }

      await this.deleteDashboard(dashboard.id)
    },
    async saveDashboard(dashboardData: Partial<DashboardModel>): Promise<void> {
      const { dashboardService } = useServices()
      const payload: Partial<DashboardModel> = {
        name: (dashboardData.name || '').trim(),
        description: (dashboardData.description || '').trim(),
      }

      if (!payload.name) {
        this.$message.warning(String(this.$t('common.inputRequired')))
        return
      }

      let result: DashboardModel | null | undefined = null
      if (dashboardData.id) {
        result = await dashboardService.update(dashboardData.id, payload)
      } else {
        result = await dashboardService.create(payload as DashboardModel)
      }

      if (result?.id) {
        this.$message.success(String(this.$t('common.saveSuccess') || 'Saved'))
        await this.refreshDashboards()
        await this.selectDashboard(result)
      } else {
        this.$message.error(String(this.$t('common.savefailed') || 'Save failed'))
      }
    },
    async deleteDashboard(id: string): Promise<void> {
      const { dashboardService } = useServices()
      const deleted = await dashboardService.delete(id)

      if (deleted) {
        this.$message.success(String(this.$t('common.deleteSuccess') || 'Deleted'))
        await this.refreshDashboards()

        if (this.isEmpty) {
          this.clearDashboardSelection()
        } else if (this.selectedDashboardId === id) {
          await this.selectDashboard(this.dashboards[0])
        }
      } else {
        this.$message.error(String(this.$t('common.deletefailed') || 'Delete failed'))
      }
    },
    async createWidget(widgetData: Partial<WidgetModel>): Promise<void> {
      if (!this.selectedDashboardId) {
        this.$message.error(String(this.$t('viewer.noDashboardSelected')))
        return
      }

      try {
        if (!widgetData.type) {
          throw new Error(String(this.$t('viewer.widgetTypeRequired')))
        }

        if (!widgetData.connectionId) {
          throw new Error(String(this.$t('viewer.connectionRequired')))
        }

        if (!widgetData.topicPattern) {
          throw new Error(String(this.$t('viewer.topicPatternRequired')))
        }

        const { widgetService } = useServices()

        const existingWidgets = await widgetService.getAll(this.selectedDashboardId)
        const maxY = Math.max(0, ...existingWidgets.map((w) => w.y + w.h))

        const payload: WidgetModel = {
          type: widgetData.type,
          title: widgetData.title || `${widgetData.type} Widget`,
          dashboardId: this.selectedDashboardId,
          x: widgetData.x ?? 0,
          y: widgetData.y ?? maxY,
          w: widgetData.w ?? 4,
          h: widgetData.h ?? 6,
          static: widgetData.static ?? false,
          connectionId: widgetData.connectionId,
          topicPattern: widgetData.topicPattern,
          valueField: widgetData.valueField,
          fallbackValue: widgetData.fallbackValue ?? 0,
          schemaType: widgetData.schemaType,
          schemaId: widgetData.schemaId,
          schemaMessageName: widgetData.schemaMessageName,
          widgetOptions: widgetData.widgetOptions ?? {},
        }

        const created = await widgetService.create(payload)

        if (created?.id) {
          this.$message.success(String(this.$t('common.saveSuccess') || 'Widget saved successfully'))
          await this.loadCurrentDashboardWidgets()
        } else {
          throw new Error('Widget creation returned no ID')
        }
      } catch (error) {
        this.$message.error(`Failed to create widget: ${(error as Error).message}`)
      }
    },
    onLayoutChanged(layout: Array<{ i: string; x: number; y: number; w: number; h: number }>): void {
      if (!Array.isArray(layout) || layout.length === 0) return

      const idToWidget = new Map(this.dashboardWidgets.map((w) => [String(w.id), w]))

      const changed: Array<{ id: string; x: number; y: number; w: number; h: number }> = []
      layout.forEach((item) => {
        const widget = idToWidget.get(item.i)
        if (!widget) return
        const hasChanged = widget.x !== item.x || widget.y !== item.y || widget.w !== item.w || widget.h !== item.h
        if (hasChanged) {
          const widgetIndex = this.dashboardWidgets.findIndex((w) => w.id === widget.id)
          if (widgetIndex !== -1) {
            const updatedWidget = { ...widget, x: item.x, y: item.y, w: item.w, h: item.h }
            this.dashboardWidgets[widgetIndex] = updatedWidget
          }
          if (widget.id) {
            changed.push({ id: widget.id, x: item.x, y: item.y, w: item.w, h: item.h })
          }
        }
      })

      if (changed.length === 0) return

      const nextMap = new Map<string, { id: string; x: number; y: number; w: number; h: number }>()
      this.pendingLayoutUpdates.forEach((u) => nextMap.set(u.id, u))
      changed.forEach((u) => nextMap.set(u.id, u))
      this.pendingLayoutUpdates = Array.from(nextMap.values())

      this.schedulePersistLayout()
    },
    schedulePersistLayout(delayMs = 500): void {
      if (this.layoutSaveTimer) {
        window.clearTimeout(this.layoutSaveTimer)
        this.layoutSaveTimer = null
      }
      this.layoutSaveTimer = window.setTimeout(() => {
        this.persistLayoutUpdates().catch((err) => {
          this.$log?.error?.((err as Error).toString())
        })
      }, delayMs)
    },
    async persistLayoutUpdates(): Promise<void> {
      const updates = this.pendingLayoutUpdates
      this.pendingLayoutUpdates = []
      if (!updates.length) return

      try {
        const { widgetService } = useServices()
        await widgetService.updateMany(updates)
      } catch (e) {
        await this.loadCurrentDashboardWidgets()
      }
    },
    onEditWidget(widget: WidgetModel): void {
      this.editingWidget = { ...widget }
      this.isAddingWidget = true
    },
    async onRemoveWidget(id: string): Promise<void> {
      try {
        await this.$confirm(String(this.$t('common.confirmDelete')), String(this.$t('common.confirm')), {
          type: 'warning',
        })
      } catch (e) {
        return
      }
      const { widgetService } = useServices()
      await widgetService.delete(id)
      this.$message.success(String(this.$t('common.deleteSuccess') || 'Deleted'))
      this.dashboardWidgets = this.dashboardWidgets.filter((w) => w.id !== id)
    },
    onTimeRangeSelect(options: { timeRange: [string, string] | null; duration: number; isLive: boolean }): void {
      // Update the time range
      this.timeRange = options.timeRange || [time.getDateBefore(24 * 60), time.getNowDate()]

      // Convert duration from milliseconds to minutes for consistency with DashboardView
      // Handle edge case where duration might be 0 or undefined
      const durationInMinutes =
        options.duration && options.duration > 0 ? Math.round(options.duration / (60 * 1000)) : 24 * 60 // Default to 24 hours if duration is invalid
      this.duration = durationInMinutes

      if (options.isLive) {
        // Store live mode settings in dashboard global settings
        this.timeRangeType = 'live'
        this.saveTimeRangeSettings({
          timeRange: this.timeRange,
          isLive: true,
          duration: durationInMinutes, // Store in minutes
          type: 'live',
        })
      } else {
        // Handle static ranges
        this.timeRangeType = 'static'
        this.saveTimeRangeSettings({
          timeRange: this.timeRange,
          isLive: false,
          type: 'static',
        })
      }
    },
    loadTimeRangeSettings(): void {
      const settings = this.selectedDashboard?.globalSettings?.timeRange

      if (settings) {
        // Use saved settings if they exist
        this.timeRangeType = settings.type || 'static'
        this.duration = settings.duration || 24 * 60

        if (settings.type === 'live') {
          // For live mode, set time range to current time window
          const now = new Date()
          const start = new Date(now.getTime() - this.duration * 60 * 1000)
          this.timeRange = [time.toFormat(start), time.toFormat(now)]
        } else {
          // For static mode, use saved time range
          this.timeRange = settings.timeRange || [time.getDateBefore(24 * 60), time.getNowDate()]
        }
      } else {
        // Only set defaults if no settings exist. The range is the last 24 hours, which is a live window
        // (the time range shortcuts all set live mode), so new messages keep updating the widgets.
        this.timeRange = [time.getDateBefore(24 * 60), time.getNowDate()]
        this.timeRangeType = 'live'
        this.duration = 24 * 60
      }
    },
    async saveTimeRangeSettings(settings: {
      timeRange: [string, string]
      isLive: boolean
      duration?: number
      type: 'live' | 'static'
    }): Promise<void> {
      if (!this.selectedDashboard?.id) return

      try {
        const { dashboardService } = useServices()
        const globalSettings = {
          ...this.selectedDashboard.globalSettings,
          timeRange: settings,
        }

        await dashboardService.update(this.selectedDashboard.id, {
          globalSettings,
        })

        this.selectedDashboard.globalSettings = globalSettings
      } catch (error) {
        this.$log?.error?.(`[DASHBOARDS-time-range] ${(error as Error).toString()}`)
        this.$message.error(String(this.$t('viewer.failedToSaveTimeRangeSettings')))
      }
    },
    toAddVisualization() {
      this.isAddingWidget = true
      this.editingWidget = null
    },
    toCreateDashboard() {
      this.showCreateDialog = true
    },
    focusNewDashboardName() {
      // The dialog renders its body on open
      this.$nextTick(() => (this.$refs.newDashboardName as any)?.focus())
    },
    async createDashboard() {
      if (!this.newDashboard.name.trim()) return
      await this.saveDashboard(this.newDashboard)
      this.showCreateDialog = false
    },
    cancelAdd() {
      this.isAddingWidget = false
      this.editingWidget = null
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/variable.scss';
@import '@/assets/scss/mixins.scss';

.dashboards {
  position: relative;
  // Same height as the Topics Tree cards
  height: var(--view-content-height);
  overflow: hidden;
  // Widgets keep a 12px inset (the grid margin); pulling the area out by the
  // same amount lines them up with the tabs and the other Viewer pages.
  margin: 0 -12px;
  .dashboards-left-panel {
    position: absolute;
    left: 12px;
    top: 0;
    bottom: 12px;
    overflow: hidden;
    z-index: 1000;
    border: 1px solid var(--color-border-default);
    border-radius: 4px;
    background-color: var(--color-bg-normal);
    transition: all 0.3s ease-in-out;
  }

  .dashboards-list-resizer {
    position: absolute;
    top: 0;
    bottom: 12px;
    width: 12px;
    z-index: 1001;
    cursor: col-resize;

    &::after {
      content: '';
      position: absolute;
      top: 0;
      bottom: 0;
      left: 5px;
      width: 2px;
      border-radius: 1px;
      background: transparent;
      transition: background-color 0.15s ease;
    }
  }

  .dashboards-list-resizer:hover::after,
  &.is-resizing .dashboards-list-resizer::after {
    background: var(--color-main-green);
  }

  &.is-resizing {
    cursor: col-resize;
    user-select: none;

    .dashboards-left-panel,
    .dashboard-header,
    .dashboards-view {
      transition: none;
    }
  }

  .slide-enter-active,
  .slide-leave-active {
    transition: all 0.3s ease;
  }
  .slide-enter-from,
  .slide-leave-to {
    transform: translateX(-100%);
  }

  .slide-down-enter-active,
  .slide-down-leave-active {
    transition: all 0.25s ease;
  }
  .slide-down-enter-from,
  .slide-down-leave-to {
    transform: translateY(-100%);
    opacity: 0;
  }
}
</style>

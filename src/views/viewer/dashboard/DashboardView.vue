<template>
  <div class="dashboard-canvas-root">
    <div class="dashboard-canvas-grid">
      <grid-layout
        :layout="layout"
        :col-num="12"
        :row-height="30"
        :margin="gridMargin"
        :is-draggable="true"
        :is-resizable="true"
        :responsive="false"
        :vertical-compact="true"
        :use-css-transforms="true"
        @layout-updated="onLayoutUpdated"
      >
        <grid-item
          v-for="widget in widgets"
          :key="widget.id"
          :x="widget.x"
          :y="widget.y"
          :w="widget.w"
          :h="widget.h"
          :i="String(widget.id)"
          :static="widget.static"
          :drag-ignore-from="dragIgnoreFrom"
          @resized="onItemResized"
          @resize="onItemResized"
        >
          <div class="widget-card">
            <div class="widget-header">
              <div class="widget-title-container">
                <div class="widget-title" :title="widget.title || ''">{{ widget.title || '' }}</div>
                <el-tooltip
                  v-if="widget.schemaValidationState === 'invalid'"
                  :content="getSchemaErrorTooltip(widget)"
                  placement="top"
                  effect="dark"
                  popper-class="widget-schema-error-popper"
                  :disabled="!widget.schemaValidationError"
                >
                  <div class="widget-warning">
                    <el-icon class="el-icon-warning"><el-icon-warning /></el-icon>
                    <span class="warning-text">{{ $t('viewer.schemaError') }}</span>
                  </div>
                </el-tooltip>
              </div>
              <button
                type="button"
                class="widget-menu-trigger row-action-trigger"
                :class="{ 'menu-open': menuVisible && menuTargetId === widget.id }"
                :aria-label="$t('viewer.options')"
                :title="$t('viewer.options')"
                @click.stop="openMenuFromButton(widget, $event)"
              >
                <i class="iconfont icon-more"></i>
              </button>
            </div>
            <div class="widget-body">
              <WidgetRenderer
                :widget="widget"
                :data="getWidgetData(widget)"
                :duration="duration"
                :time-range-type="timeRangeType"
              />
            </div>
          </div>
        </grid-item>
      </grid-layout>
    </div>
    <contextmenu v-model:visible="menuVisible" :anchor="menuAnchor">
      <a href="javascript:;" class="context-menu__item" @click="handleWidgetEdit">
        <i class="iconfont icon-edit"></i>{{ $t('common.edit') }}
      </a>
      <a href="javascript:;" class="context-menu__item danger" @click="handleWidgetDelete">
        <i class="iconfont icon-delete"></i>{{ $t('common.delete') }}
      </a>
    </contextmenu>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import '@/assets/font/iconfont'
import { GridLayout, GridItem } from 'grid-layout-plus'
import WidgetRenderer from '@/widgets/WidgetRenderer.vue'
import Contextmenu from '@/components/Contextmenu.vue'
import { globalEventBus } from '@/utils/globalEventBus'
import { matchTopicMethod } from '@/utils/topicMatch'
import time from '@/utils/time'
import { Packet, IPublishPacket } from 'mqtt'
import { MessageQueue } from '@/utils/messageQueue'
import { deserializeBufferToProtobuf } from '@/utils/protobuf'
import { deserializeBufferToAvro } from '@/utils/avro'
import useServices from '@/database/useServices'
import { Subscription } from 'rxjs'

interface WidgetDataEntry {
  data: BigNumberData | GaugeData | LineData
}

interface TimeRangeConfig {
  start: string
  end: string
}

// History is loaded newest-first up to this many messages; the static chart
// keeps the same cap so a live point cannot truncate a loaded history.
const MAX_POINTS = 1000

export default defineComponent({
  name: 'DashboardCanvas',
  components: {
    GridLayout,
    GridItem,
    WidgetRenderer,
    Contextmenu,
  },
  props: {
    widgets: {
      type: Array as PropType<WidgetModel[]>,
      default: () => [],
    },
    timeRange: {
      type: Array as unknown as PropType<[string, string]>,
      default: () => ['', ''],
    },
    timeRangeType: {
      type: String as PropType<'live' | 'static'>,
      default: 'live',
    },
    duration: {
      type: Number,
      default: 24 * 60,
    },
  },
  emits: ['layout-changed', 'edit-widget', 'remove-widget'],
  data() {
    return {
      widgetDataStore: {} as Record<string, WidgetDataEntry>,
      messageQueue: null as MessageQueue<TimeSeriesDataPoint & { widgetId: string }> | null,
      subscription: null as Subscription | null,
      isLoadingHistoricalData: false,
      reloadOnVisible: false,
      scriptService: useServices().scriptService,
      // Schemas are immutable while the dashboard is open; caching them turns the
      // per-message `scriptService.get` (a SQLite read per received payload) into a
      // Map lookup.
      schemaCache: new Map<string, ScriptModel | undefined>(),
      // Unified 12px gutter between cards, matching the card radius/spacing scale.
      gridMargin: [12, 12] as [number, number],
      // === WIDGET MENU ===
      menuVisible: false,
      menuTargetId: null as string | null,
      menuAnchor: null as DOMRect | null,
      // grid-layout-plus drags a card from anywhere; the ⋯ must not start one.
      dragIgnoreFrom: 'a, button, .widget-menu-trigger',
    }
  },
  computed: {
    layout() {
      return this.widgets.map((widget) => ({
        x: widget.x,
        y: widget.y,
        w: widget.w,
        h: widget.h,
        i: String(widget.id),
        static: widget.static,
        minW: widget.minW,
        minH: widget.minH,
        maxW: widget.maxW,
        maxH: widget.maxH,
      }))
    },
    /** Resolved on use, so a removed widget is not acted on. */
    menuTarget(): WidgetModel | null {
      if (!this.menuTargetId) return null
      return this.widgets.find((widget) => widget.id === this.menuTargetId) || null
    },
  },
  watch: {
    menuVisible(visible: boolean) {
      if (!visible) {
        this.menuTargetId = null
        this.menuAnchor = null
      }
    },
    widgets: {
      deep: true,
      handler(newWidgets: WidgetModel[], oldWidgets: WidgetModel[]) {
        this.cleanupRemovedWidgets(newWidgets, oldWidgets)
        this.syncWidgetSchemaStates()
        // The target can vanish on refresh or delete; drop its menu.
        if (this.menuVisible && !this.menuTarget) {
          this.menuVisible = false
        }
      },
    },
    async timeRange() {
      if (this.timeRange[0] && this.timeRange[1]) {
        await this.reloadHistory()
      }
    },
    async timeRangeType() {
      if (this.timeRange[0] && this.timeRange[1]) {
        await this.reloadHistory()
      }
    },
    async duration() {
      if (this.timeRangeType === 'live' && this.timeRange[0] && this.timeRange[1]) {
        await this.reloadHistory()
      }
    },
  },
  async mounted() {
    await this.initializeComponent()
  },
  beforeUnmount() {
    this.cleanup()
  },
  methods: {
    async getSchemaCached(schemaId: string): Promise<ScriptModel | undefined> {
      if (!this.schemaCache.has(schemaId)) {
        this.schemaCache.set(schemaId, await this.scriptService.get(schemaId))
      }
      return this.schemaCache.get(schemaId)
    },
    async initializeComponent(): Promise<void> {
      this.initializeMessageQueue()
      this.subscribeToGlobalEvents()
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.handleVisibilityChange)
      }
      await this.reloadHistory()
    },
    handleVisibilityChange(): void {
      if (document.hidden || !this.reloadOnVisible) return
      this.reloadOnVisible = false
      this.reloadHistory()
    },
    /**
     * Reloads the series for the current range while live packets are ignored
     * (`handlePacketReceive` checks the flag).
     */
    async reloadHistory(): Promise<void> {
      this.isLoadingHistoricalData = true
      try {
        await this.loadHistoricalData()
      } finally {
        this.isLoadingHistoricalData = false
      }
    },
    initializeMessageQueue(): void {
      this.messageQueue = new MessageQueue<TimeSeriesDataPoint & { widgetId: string }>(1000)
      this.subscription = this.messageQueue.getMessageObservable().subscribe(async (dataPoints) => {
        await this.processBatchedDataPoints(dataPoints)
      }) as Subscription
    },
    subscribeToGlobalEvents(): void {
      globalEventBus.on('packetReceive', this.handlePacketReceive)
    },
    async loadHistoricalData(): Promise<void> {
      if (!this.widgets.length) {
        return
      }

      this.widgetDataStore = {}

      try {
        const { messageService } = useServices()
        const timeRange = this.calculateHistoricalTimeRange()

        const widgets = this.widgets.filter((widget) => widget.topicPattern && widget.connectionId)
        // Widgets reading the same topic share one query
        const queries = new Map<string, Promise<MessageModel[]>>()
        const results = await Promise.all(
          widgets.map((widget) => {
            const key = `${widget.connectionId}\n${widget.topicPattern}`
            if (!queries.has(key)) {
              queries.set(
                key,
                messageService.getMessagesByTopicPattern<MessageModel>(widget.connectionId!, widget.topicPattern!, {
                  startTime: timeRange.start,
                  endTime: timeRange.end,
                  limit: MAX_POINTS,
                }),
              )
            }
            return queries.get(key)!
          }),
        )

        // Build the entries outside the reactive store and publish them at once;
        // updating the store per message re-rendered the dashboard for every point.
        const store: Record<string, WidgetDataEntry> = {}
        for (const [index, widget] of widgets.entries()) {
          if (results[index].length) {
            store[String(widget.id)] = await this.processHistoricalMessages(widget, results[index])
          }
        }
        this.widgetDataStore = store

        await this.finalizeHistoricalDataLoad()
      } catch (error) {
        this.handleError(error as Error, 'Historical data loading')
      }
    },
    calculateHistoricalTimeRange(): TimeRangeConfig {
      if (this.timeRangeType === 'static' && this.timeRange) {
        return { start: this.timeRange[0], end: this.timeRange[1] }
      }

      if (this.timeRangeType === 'live' && this.duration) {
        const now = new Date()
        const start = new Date(now.getTime() - this.duration * 60 * 1000)
        return {
          start: time.toFormat(start),
          end: time.toFormat(now),
        }
      }

      return {
        start: time.getDateBefore(24 * 60),
        end: time.getNowDate(),
      }
    },
    async processHistoricalMessages(widget: WidgetModel, messages: MessageModel[]): Promise<WidgetDataEntry> {
      const entry: WidgetDataEntry = {
        data: this.createInitialWidgetData(widget.type),
      }

      for (const message of messages) {
        try {
          const payload = Buffer.from(message.payload)
          const extractedValues = await this.extractValuesFromPayload(payload, widget)

          const dataPoint: TimeSeriesDataPoint = {
            timestamp: message.createAt,
            values: extractedValues,
            topic: message.topic,
            connectionId: widget.connectionId!,
            metadata: { qos: message.qos, retain: message.retain },
          }

          this.applyDataPoint(widget, entry.data, dataPoint, false)
        } catch (error) {
          this.handleError(error as Error, `Schema processing for widget ${widget.id}`)
        }
      }

      return entry
    },
    async finalizeHistoricalDataLoad(): Promise<void> {
      if (this.timeRangeType === 'live' && this.duration) {
        Object.keys(this.widgetDataStore).forEach((widgetId) => {
          const entry = this.widgetDataStore[widgetId]
          if (entry && entry.data) {
            this.applyDurationFilter(entry.data, this.duration)
            this.widgetDataStore[widgetId] = { ...entry }
          }
        })
      }
    },
    async handlePacketReceive(packet: Packet, connectionInfo: ConnectionModel): Promise<void> {
      if (packet.cmd !== 'publish') return

      if (this.isLoadingHistoricalData || !this.widgets.length) {
        return
      }

      const publishPacket = packet as IPublishPacket

      if (typeof document !== 'undefined' && document.hidden) {
        // QoS 0 messages dropped by ignoreQoS0Message are not recovered on reload,
        // matching ConnectionsDetail's visibility handling.
        if (!this.reloadOnVisible && this.shouldProcessMessage(publishPacket)) {
          if (this.getMatchingWidgets(publishPacket, connectionInfo).length > 0) {
            this.reloadOnVisible = true
          }
        }
        return
      }

      if (!this.shouldProcessMessage(publishPacket)) {
        return
      }

      const matchingWidgets = this.getMatchingWidgets(publishPacket, connectionInfo)

      if (matchingWidgets.length === 0) return

      const dataPoints = await Promise.all(
        matchingWidgets.map((widget) => this.createDataPoint(publishPacket, connectionInfo, widget)),
      )

      const validDataPoints = dataPoints.filter(Boolean)
      validDataPoints.forEach((dataPoint) => {
        this.messageQueue?.queueMessage(dataPoint!)
      })
    },
    shouldProcessMessage(packet: IPublishPacket): boolean {
      const messageTime = new Date().getTime()

      if (this.timeRangeType === 'live' && this.duration) {
        const cutoffTime = messageTime - this.duration * 60 * 1000
        return messageTime >= cutoffTime
      }

      if (this.timeRangeType === 'static' && this.timeRange) {
        const startTime = new Date(this.timeRange[0]).getTime()
        const endTime = new Date(this.timeRange[1]).getTime()
        return messageTime >= startTime && messageTime <= endTime
      }

      return true
    },
    getMatchingWidgets(packet: IPublishPacket, connectionInfo: ConnectionModel): WidgetModel[] {
      return this.widgets.filter(
        (widget) =>
          widget.topicPattern &&
          matchTopicMethod(widget.topicPattern, packet.topic) &&
          widget.connectionId === connectionInfo.id,
      )
    },
    async createDataPoint(
      packet: IPublishPacket,
      connectionInfo: ConnectionModel,
      widget: WidgetModel,
    ): Promise<(TimeSeriesDataPoint & { widgetId: string }) | null> {
      try {
        const payload = Buffer.isBuffer(packet.payload) ? packet.payload : Buffer.from(packet.payload)
        const extractedValues = await this.extractValuesFromPayload(payload, widget)

        return {
          timestamp: time.getNowDate(),
          values: extractedValues,
          topic: packet.topic,
          connectionId: connectionInfo.id as string,
          metadata: { qos: packet.qos, retain: packet.retain },
          widgetId: String(widget.id),
        }
      } catch (error) {
        this.handleError(error as Error, `Schema processing for widget ${widget.id}`)
        return null
      }
    },
    async processBatchedDataPoints(dataPoints: (TimeSeriesDataPoint & { widgetId: string })[]): Promise<void> {
      // Resolve the widgets once for the whole batch instead of per point.
      const widgetsById = new Map(this.widgets.map((widget) => [String(widget.id), widget]))
      const pointsByWidget = new Map<string, TimeSeriesDataPoint[]>()

      dataPoints.forEach((point) => {
        const existing = pointsByWidget.get(point.widgetId) || []
        existing.push(point)
        pointsByWidget.set(point.widgetId, existing)
      })

      for (const [widgetId, points] of pointsByWidget) {
        const widget = widgetsById.get(widgetId)
        if (!widget) continue

        const entry = this.getOrCreateWidgetEntry(widget)
        points.forEach((point) => this.applyDataPoint(widget, entry.data, point, true))

        // One store update per widget per batch instead of one per point.
        this.widgetDataStore[widgetId] = { ...entry }
      }
    },
    getOrCreateWidgetEntry(widget: WidgetModel): WidgetDataEntry {
      const widgetId = String(widget.id)
      if (!this.widgetDataStore[widgetId]) {
        this.widgetDataStore[widgetId] = {
          data: this.createInitialWidgetData(widget.type),
        }
      }
      return this.widgetDataStore[widgetId]
    },
    /**
     * Applies one data point to a widget's series.
     *
     * `trim: false` is the history path: points are appended as-is and the single
     * window filter runs once in `finalizeHistoricalDataLoad`. `trim: true` is the
     * live path, which keeps the series inside the live window (or MAX_POINTS).
     */
    applyDataPoint(
      widget: WidgetModel,
      data: BigNumberData | GaugeData | LineData,
      dataPoint: TimeSeriesDataPoint,
      trim: boolean,
    ): void {
      const { value, fieldName } = this.extractPrimaryValue(dataPoint, widget)

      if (widget.type === 'Gauge') {
        const gauge = data as GaugeData
        gauge.value = value
        gauge.fieldName = fieldName
        return
      }

      if (widget.type === 'Big Number') {
        const bigNumber = data as BigNumberData
        bigNumber.value = value
        bigNumber.fieldName = fieldName
      }

      this.appendChartPoint(data as BigNumberData | LineData, dataPoint.timestamp, value, trim)
    },
    applyDurationFilter(data: BigNumberData | GaugeData | LineData, durationMinutes: number): void {
      if (!durationMinutes || !('chartData' in data) || !data.chartData) return

      const cutoffTime = Date.now() - durationMinutes * 60 * 1000
      const validIndices: number[] = []

      data.chartData.xData.forEach((timestamp, index) => {
        const timestampMs = new Date(timestamp).getTime()
        if (timestampMs >= cutoffTime) {
          validIndices.push(index)
        }
      })

      if (validIndices.length < data.chartData.xData.length) {
        data.chartData.xData = validIndices.map((i) => data.chartData!.xData[i])
        data.chartData.seriesData.forEach((series) => {
          series.data = validIndices.map((i) => series.data[i])
        })
      }
    },
    syncWidgetSchemaStates(): void {
      this.widgets.forEach((widget) => {
        if (widget.schemaValidationState === 'invalid') {
          this.$forceUpdate()
        }
      })
    },
    cleanupRemovedWidgets(newWidgets: WidgetModel[], oldWidgets: WidgetModel[]): void {
      if (!oldWidgets) return

      const oldIds = new Set(oldWidgets.map((w) => String(w.id)))
      const newIds = new Set(newWidgets.map((w) => String(w.id)))

      oldIds.forEach((id) => {
        if (!newIds.has(id)) {
          delete this.widgetDataStore[id]
        }
      })
    },
    getWidgetData(widget: WidgetModel): BigNumberData | GaugeData | LineData | undefined {
      const widgetId = String(widget.id)
      return this.widgetDataStore[widgetId]?.data
    },
    getSchemaErrorTooltip(widget: WidgetModel): string {
      if (!widget.schemaValidationError) {
        return 'Schema validation is failing'
      }

      const error = widget.schemaValidationError
      const formattedError = error.length > 100 ? error.substring(0, 100) + '...' : error

      return `Schema error: ${formattedError}`
    },
    handleError(error: Error, context: string): void {
      this.$log?.error(`DashboardCanvas ${context}: ${error.message}`)
    },
    cleanup(): void {
      if (this.subscription) {
        this.subscription.unsubscribe()
        this.subscription = null
      }

      globalEventBus.off('packetReceive', this.handlePacketReceive)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this.handleVisibilityChange)
      }

      if (this.messageQueue) {
        this.messageQueue = null
      }

      Object.keys(this.widgetDataStore).forEach((key) => {
        delete this.widgetDataStore[key]
      })
    },
    /**
     * Appends a point and, when `trim` is set, keeps the series inside the live
     * window (or the same cap the history query uses, so a static range that
     * loaded a full history is not cut down by the next live point).
     */
    appendChartPoint(data: BigNumberData | LineData, timestamp: string, value: number, trim: boolean): void {
      data.chartData.xData.push(timestamp)
      data.chartData.seriesData[0].data.push(value)

      if (!trim) return

      if (this.timeRangeType === 'live' && this.duration) {
        this.applyDurationFilter(data, this.duration)
      } else if (data.chartData.xData.length > MAX_POINTS) {
        data.chartData.xData.shift()
        data.chartData.seriesData[0].data.shift()
      }
    },
    onLayoutUpdated(layout: any[]): void {
      this.$emit('layout-changed', layout)
    },
    onItemResized(...args: any[]): void {
      const i = String(args[0])
      const newH = Number(args[1])
      const newW = Number(args[2])
      const nextLayout = this.widgets.map((w) => ({
        x: w.x,
        y: w.y,
        w: String(w.id) === i ? newW : w.w,
        h: String(w.id) === i ? newH : w.h,
        i: String(w.id),
        static: w.static,
        minW: w.minW,
        minH: w.minH,
        maxW: w.maxW,
        maxH: w.maxH,
      }))
      this.$emit('layout-changed', nextLayout)
    },
    openMenuFromButton(widget: WidgetModel, event: MouseEvent): void {
      if (this.menuVisible) {
        this.menuVisible = false
        return
      }

      this.menuAnchor = (event.currentTarget as HTMLElement).getBoundingClientRect()
      this.menuTargetId = widget.id || null
      this.menuVisible = true
    },
    handleWidgetEdit(): void {
      const target = this.menuTarget
      this.menuVisible = false
      if (target) this.$emit('edit-widget', target)
    },
    handleWidgetDelete(): void {
      const target = this.menuTarget
      this.menuVisible = false
      if (target?.id) this.$emit('remove-widget', String(target.id))
    },
    async extractValuesFromPayload(payload: Buffer, widget: WidgetModel): Promise<{ [fieldName: string]: any }> {
      try {
        if (widget.schemaType && widget.schemaId) {
          return await this.extractFromSchema(payload, widget)
        }

        if (widget.valueField && widget.valueField.trim() !== '' && this.isJsonPayload(payload)) {
          const parsed = JSON.parse(payload.toString())
          const allFields: { [fieldName: string]: any } = {}
          this.flattenObject(parsed, '', allFields)
          return allFields
        }

        const payloadString = payload.toString()
        const numValue = parseFloat(payloadString)
        const fieldName = widget.valueField ?? 'value'

        return {
          [fieldName]: isNaN(numValue) ? widget.fallbackValue : numValue,
        }
      } catch (error) {
        const fieldName = widget.valueField ?? 'value'
        return { [fieldName]: widget.fallbackValue }
      }
    },
    async extractFromSchema(payload: Buffer, widget: WidgetModel): Promise<{ [fieldName: string]: any }> {
      try {
        if (!widget.schemaId) {
          throw new Error('Schema ID is required for schema-based extraction')
        }

        const schema = await this.getSchemaCached(widget.schemaId)
        if (!schema) {
          this.schemaCache.delete(widget.schemaId)
          throw new Error(`Schema not found: ${widget.schemaId}`)
        }

        let deserializedData: any

        switch (widget.schemaType) {
          case 'protobuf':
            deserializedData = this.deserializeWithSchema(payload, schema.script, 'protobuf', widget.schemaMessageName)
            break

          case 'avro':
            deserializedData = this.deserializeWithSchema(payload, schema.script, 'avro')
            break

          default:
            throw new Error(`Unsupported schema type: ${widget.schemaType}`)
        }

        if (Buffer.isBuffer(deserializedData)) {
          deserializedData = JSON.parse(deserializedData.toString())
        } else if (typeof deserializedData === 'string') {
          if (deserializedData.startsWith('{') && deserializedData.endsWith('}')) {
            deserializedData = JSON.parse(deserializedData)
          } else {
            deserializedData = this.extractValuesFromProtobufString(deserializedData)
          }
        }

        const result = this.extractAllFields(deserializedData)
        await this.updateWidgetSchemaValidationState(widget, 'valid', null)
        return result
      } catch (error) {
        await this.updateWidgetSchemaValidationState(widget, 'invalid', (error as Error).message)
        const fieldName = widget.valueField || 'value'
        return { [fieldName]: widget.fallbackValue }
      }
    },
    extractAllFields(data: any): { [fieldName: string]: any } {
      const result: { [fieldName: string]: any } = {}
      this.flattenObject(data, '', result)
      return result
    },
    extractValuesFromProtobufString(protobufString: string): Record<string, any> {
      try {
        const match = protobufString.match(/(\w+)\s*\{([^}]+)\}/)
        if (match) {
          const [, messageName, fieldsString] = match
          const values: Record<string, any> = {}

          const fieldMatches = fieldsString.matchAll(/(\w+):\s*([^,}]+)/g)
          for (const fieldMatch of fieldMatches) {
            const [, fieldName, fieldValue] = fieldMatch
            values[fieldName] = this.parseFieldValue(fieldValue.trim())
          }

          values._messageType = messageName
          return values
        }

        const numericMatches = protobufString.matchAll(/(\w+):\s*([0-9.-]+)/g)
        const values: Record<string, any> = {}
        for (const match of numericMatches) {
          const [, fieldName, fieldValue] = match
          values[fieldName] = this.parseFieldValue(fieldValue)
        }

        return values
      } catch (error) {
        return {}
      }
    },
    parseFieldValue(value: string): any {
      const cleanValue = value.replace(/^["']|["']$/g, '')

      const numValue = parseFloat(cleanValue)
      if (!isNaN(numValue)) {
        return numValue
      }

      if (cleanValue.toLowerCase() === 'true') return true
      if (cleanValue.toLowerCase() === 'false') return false

      return cleanValue
    },
    flattenObject(obj: any, prefix: string, result: { [key: string]: any }): void {
      for (const key in obj) {
        const fullKey = prefix ? `${prefix}.${key}` : key
        const value = obj[key]

        if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' || value === null) {
          result[fullKey] = value
        } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          this.flattenObject(value, fullKey, result)
        }
      }
    },
    isJsonPayload(payload: Buffer): boolean {
      try {
        const str = payload.toString().trim()
        return (str.startsWith('{') && str.endsWith('}')) || (str.startsWith('[') && str.endsWith(']'))
      } catch {
        return false
      }
    },
    deserializeWithSchema(
      payload: Buffer,
      rawSchema: string,
      schemaType: SchemaType,
      protobufMessageName?: string,
      format?: PayloadType,
    ): string | Buffer {
      switch (schemaType) {
        case 'protobuf':
          if (!protobufMessageName) {
            this.$message.error(this.$t('viewer.noProtobufMessageName') as string)
            return payload
          }
          return deserializeBufferToProtobuf(payload, rawSchema, protobufMessageName, 'JSON')

        case 'avro':
          return deserializeBufferToAvro(payload, rawSchema, format)

        default:
          this.$message.error(`Deserialization: Schema type is not defined or is not supported.`)
          return payload
      }
    },
    extractPrimaryValue(dataPoint: TimeSeriesDataPoint, widget: WidgetModel): { value: number; fieldName: string } {
      if (widget.valueField && widget.valueField.trim() !== '' && dataPoint.values[widget.valueField] !== undefined) {
        const value = dataPoint.values[widget.valueField]
        return {
          value: typeof value === 'number' ? value : widget.fallbackValue,
          fieldName: widget.valueField,
        }
      }

      const entries = Object.entries(dataPoint.values)
      const numericEntry = entries.find(([key, value]) => typeof value === 'number')

      if (numericEntry) {
        return {
          value: numericEntry[1] as number,
          fieldName: numericEntry[0],
        }
      }

      return {
        value: widget.fallbackValue,
        fieldName: 'value',
      }
    },
    createInitialWidgetData(widgetType: WidgetType): BigNumberData | GaugeData | LineData {
      switch (widgetType) {
        case 'Big Number':
          return {
            value: null,
            chartData: {
              xData: [],
              seriesData: [
                {
                  name: 'value',
                  data: [],
                },
              ],
            },
          }
        case 'Gauge':
          return {
            value: null,
          }
        case 'Line':
          return {
            chartData: {
              xData: [],
              seriesData: [
                {
                  name: 'value',
                  data: [],
                },
              ],
            },
          }
        default:
          throw new Error(`Unknown widget type: ${widgetType}`)
      }
    },
    async updateWidgetSchemaValidationState(
      widget: WidgetModel,
      state: 'valid' | 'invalid',
      error?: string | null,
    ): Promise<void> {
      if (!widget.id) return
      // Every message used to re-read and re-write the widget row even when the
      // state never changed; skip identical states to stop the per-message SQL.
      if (widget.schemaValidationState === state && (widget.schemaValidationError || null) === (error || null)) {
        return
      }
      try {
        const { widgetService } = useServices()
        const updatedWidget = await widgetService.get(widget.id)
        if (updatedWidget) {
          updatedWidget.schemaValidationState = state
          updatedWidget.schemaValidationError = error || undefined
          await widgetService.update(widget.id, updatedWidget)

          this.updateLocalWidgetState(widget.id, {
            schemaValidationState: state,
            schemaValidationError: error || undefined,
          })
        }
      } catch (error) {
        this.handleError(error as Error, 'Update widget schema validation state')
      }
    },
    updateLocalWidgetState(widgetId: string, updates: Partial<WidgetModel>): void {
      const localWidget = this.widgets.find((w) => w.id === widgetId)
      if (localWidget) {
        Object.assign(localWidget, updates)
        // The widgets array is reactive: assigning the fields above already
        // triggers the re-render $forceUpdate used to force.
      }
    },
  },
})
</script>

<style lang="scss" scoped>
@import '@/assets/scss/variable.scss';
@import '@/assets/scss/mixins.scss';

.dashboard-canvas-root {
  width: 100%;
  min-height: 100%;
  background: var(--color-bg-primary);
  padding: 0;
}

.dashboard-canvas-grid {
  width: 100%;
  height: 100%;
  min-height: 400px;
  // grid-layout-plus uses one margin for both the gutter and the outer inset,
  // so the widgets sit 12px from the list card and the header.
  padding: 0;

  :deep(.vgl-layout) {
    background: transparent;
    min-height: 400px;
    --vgl-placeholder-bg: var(--color-main-green);
    --vgl-placeholder-opacity: 16%;
    --vgl-item-dragging-opacity: 100%;
    --vgl-item-resizing-opacity: 100%;
    --vgl-resizer-size: 14px;
    --vgl-resizer-border-color: var(--color-text-light);
    --vgl-resizer-border-width: 1.5px;
  }

  :deep(.vgl-item:not(.vgl-item--placeholder)) {
    background: var(--color-bg-normal);
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    transition:
      border-color 0.2s ease,
      box-shadow 0.2s ease,
      background-color 0.2s ease;
    display: flex;
    touch-action: none;
    overflow: hidden;
    padding: 0;

    // While a card is being dragged or resized the green border marks it as the
    // active one (grid-layout-plus adds these classes).
    &.vgl-item--dragging,
    &.vgl-item--resizing {
      border-color: var(--color-main-green);
      opacity: 1;
    }
  }

  // Hover deepens the shadow instead of changing the border colour. The shadow
  // is a black alpha, so it only reads on the light page - dark and night keep
  // the card edge from the 1px border alone.
  body.light & {
    :deep(.vgl-item:not(.vgl-item--placeholder)) {
      box-shadow: 0 1px 2px var(--color-shadow-card);

      &:hover {
        box-shadow: 0 2px 6px var(--color-shadow-card);
      }
    }
  }

  :deep(.vgl-item.vgl-item--placeholder) {
    background: var(--color-main-green) !important;
    opacity: 0.16;
    border-radius: 8px;
  }

  // Resize corner: hidden until hover and drawn with theme colours so it is
  // legible on light, dark and night.
  :deep(.vgl-item .vgl-item__resizer) {
    width: 14px;
    height: 14px;
    padding: 0;
    opacity: 0;
    transition: opacity 0.2s;

    &::before {
      top: auto;
      left: auto;
      right: 3px;
      bottom: 3px;
      width: 6px;
      height: 6px;
      border-right: 1.5px solid var(--color-text-light);
      border-bottom: 1.5px solid var(--color-text-light);
    }
  }

  :deep(.vgl-item:hover .vgl-item__resizer) {
    opacity: 1;
  }
}

.widget-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
}

.widget-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 40px;
  padding: 0 16px;
  flex-shrink: 0;
}

.widget-menu-trigger {
  opacity: 0;

  &.menu-open {
    opacity: 1;
  }
}

.widget-card:hover .widget-menu-trigger,
.widget-card:focus-within .widget-menu-trigger {
  opacity: 1;
}

.widget-title-container {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

.widget-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text-title);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.widget-warning {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--color-minor-red);
  margin-top: 2px;
  cursor: help;

  .el-icon-warning {
    font-size: 12px;
  }

  .warning-text {
    font-weight: 500;
  }
}

.widget-body {
  flex: 1;
  min-height: 0;
  // Each chart owns its own insets now (the sparkline is full-bleed).
  padding: 0;
}
</style>

<style lang="scss">
.el-popper.widget-schema-error-popper {
  max-width: 300px;
  white-space: pre-line;
  font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
  font-size: 12px;
  line-height: 1.4;
}
</style>

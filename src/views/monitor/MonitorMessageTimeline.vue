<template>
  <section :class="['monitor-timeline-card', `is-theme-${theme || 'light'}`]">
    <div class="timeline-header">
      <div class="timeline-title-wrap">
        <div class="timeline-icon-badge">
          <el-icon class="el-icon-data-line"><el-icon-data-line /></el-icon>
        </div>
        <div class="timeline-heading">
          <div class="timeline-title">{{ $t('monitor.messageTimeline') }}</div>
          <div class="timeline-summary">{{ summaryText }}</div>
        </div>
      </div>

      <div class="timeline-header-actions">
        <div class="segmented-control chart-type-toggle" role="tablist">
          <button
            type="button"
            :class="['segment-btn', { active: chartType === 'line' }]"
            data-chart-type="line"
            @click="chartType = 'line'"
          >
            {{ $t('monitor.timelineChartLine') }}
          </button>
          <button
            type="button"
            :class="['segment-btn', { active: chartType === 'bar' }]"
            data-chart-type="bar"
            @click="chartType = 'bar'"
          >
            {{ $t('monitor.timelineChartBar') }}
          </button>
        </div>
        <button type="button" class="collapse-toggle-btn" :aria-expanded="!collapsed" @click="toggleCollapsed">
          <el-icon :class="collapsed ? 'el-icon-arrow-down' : 'el-icon-arrow-up'">
            <el-icon-arrow-down v-if="collapsed" />
            <el-icon-arrow-up v-else />
          </el-icon>
        </button>
      </div>
    </div>

    <div v-show="!collapsed" class="timeline-body">
      <div class="timeline-controls">
        <div class="control-group range-control-group">
          <span class="control-label">{{ $t('monitor.timelineRange') }}</span>
          <div class="segmented-control">
            <button
              v-for="opt in windowOptions"
              :key="opt.value"
              type="button"
              :class="['segment-btn', { active: windowMinutes === opt.value }]"
              :data-window="opt.value"
              @click="$emit('update:windowMinutes', opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div class="control-group granularity-control-group">
          <span class="control-label">{{ $t('monitor.timelineGranularity') }}</span>
          <div class="segmented-control">
            <button
              v-for="sec in bucketPresets"
              :key="sec"
              type="button"
              :class="['segment-btn', { active: selectedBucketSeconds === sec }]"
              :data-bucket-sec="sec"
              @click="selectedBucketSeconds = sec"
            >
              {{ formatStepLabel(sec) }}
            </button>
          </div>
        </div>
      </div>

      <div class="timeline-chart-wrap" :style="{ height }">
        <div ref="chartEl" class="chart-canvas"></div>
        <div v-if="aggregation.totalMessages === 0" class="chart-empty">
          <span>{{ $t('monitor.timelineEmpty') }}</span>
        </div>
      </div>

      <div class="timeline-footer">
        <div class="legend-items">
          <span class="legend-item">
            <span class="legend-dot" style="background: #34c388"></span>
            {{ $t('monitor.timelineLegendMetrics') }}
          </span>
          <span class="legend-item">
            <span class="legend-dot" style="background: #2b82ff"></span>
            {{ $t('monitor.timelineLegendStatus') }}
          </span>
          <span class="legend-item">
            <span class="legend-dot" style="background: #e6a23c"></span>
            {{ $t('monitor.timelineLegendLocked') }}
          </span>
          <span class="legend-item">
            <span class="legend-dot" style="background: #f56c6c"></span>
            {{ $t('monitor.timelineLegendFailed') }}
          </span>
        </div>
        <div class="legend-avg">
          <span class="legend-dash"></span>
          <span>{{ $t('monitor.timelineAvgLabel', { avg: avgDisplay }) }}</span>
        </div>
      </div>
    </div>
  </section>
</template>

<script lang="ts">
import { defineComponent, markRaw, type PropType } from 'vue'
import { mapGetters } from 'vuex'
import * as echarts from 'echarts/core'
import { TooltipComponent, GridComponent, MarkLineComponent } from 'echarts/components'
import { LineChart, BarChart } from 'echarts/charts'
import { CanvasRenderer } from 'echarts/renderers'
import { attachChartResize, getChartThemeColors, withoutAnimationWhenLowGraphics } from '@/utils/chartTheme'
import { formatBytes } from '@/utils/formatter'
import { escapeHtml } from '@/utils/highlightSearch'
import { MonitorTimelineMessage, MonitorWindowMinutes } from '@/utils/monitorProtocol'
import {
  TimelineAggregation,
  TimelineBucket,
  TimelineDominantKind,
  bucketTimelineMessages,
  formatBucketClock,
  getBucketPresetsForWindow,
  getDefaultBucketSeconds,
} from '@/utils/monitorTimeline'

echarts.use([TooltipComponent, GridComponent, MarkLineComponent, LineChart, BarChart, CanvasRenderer])

const COLOR_METRICS = '#34c388'
const COLOR_STATUS = '#2b82ff'
const COLOR_LOCKED = '#e6a23c'
const COLOR_FAILED = '#f56c6c'
const COLOR_LINE = '#2b82ff'
const COLOR_AVG = '#e67e22'

const kindColor = (kind: TimelineDominantKind | null): string => {
  if (kind === 'failed') return COLOR_FAILED
  if (kind === 'locked') return COLOR_LOCKED
  if (kind === 'metrics') return COLOR_METRICS
  return COLOR_STATUS
}

interface ChartState {
  chart?: echarts.ECharts
  detachResize: (() => void) | null
}

// Keep non-reactive so Vue 3 never proxies ECharts internals.
const chartStates = new WeakMap<object, ChartState>()

export default defineComponent({
  name: 'MonitorMessageTimeline',
  props: {
    messages: {
      type: Array as PropType<MonitorTimelineMessage[]>,
      default: () => [],
    },
    windowMinutes: {
      type: Number as PropType<MonitorWindowMinutes>,
      default: 15,
    },
    nowTs: {
      type: Number,
      default: 0,
    },
    height: {
      type: String,
      default: '168px',
    },
  },
  emits: ['update:windowMinutes', 'select-bucket'],
  data() {
    return {
      chartType: 'line' as 'line' | 'bar',
      selectedBucketSeconds: getDefaultBucketSeconds(this.windowMinutes),
      collapsed: false,
      lastBucketClickTs: 0,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
    windowOptions(): Array<{ value: MonitorWindowMinutes; label: string }> {
      return [
        { value: 0, label: this.$t('monitor.windowRealtime') as string },
        { value: 1, label: this.$t('monitor.timelineWindow1m') as string },
        { value: 5, label: this.$t('monitor.timelineWindow5m') as string },
        { value: 15, label: this.$t('monitor.timelineWindow15m') as string },
        { value: 60, label: this.$t('monitor.timelineWindow60m') as string },
      ]
    },
    bucketPresets(): number[] {
      return getBucketPresetsForWindow(this.windowMinutes)
    },
    aggregation(): TimelineAggregation {
      const refNow = this.nowTs > 0 ? this.nowTs : Date.now()
      return bucketTimelineMessages(this.messages, this.windowMinutes, this.selectedBucketSeconds, refNow)
    },
    nonEmptyBuckets(): TimelineBucket[] {
      return this.aggregation.buckets.filter((b) => b.totalCount > 0)
    },
    activeAvg(): number {
      return this.aggregation.activeBuckets > 0 ? this.aggregation.avgPerActiveBucket : 0
    },
    avgDisplay(): string {
      return this.activeAvg.toFixed(1)
    },
    rangeLabel(): string {
      const found = this.windowOptions.find((o) => o.value === this.windowMinutes)
      return found ? found.label : (this.$t('monitor.timelineWindow15m') as string)
    },
    summaryText(): string {
      return this.$t('monitor.timelineSummary', {
        range: this.rangeLabel,
        step: this.formatStepLabel(this.aggregation.bucketSeconds),
        avg: this.avgDisplay,
        peak: this.aggregation.peakCount,
        total: this.aggregation.totalMessages,
      }) as string
    },
  },
  watch: {
    windowMinutes(nextWindow: MonitorWindowMinutes) {
      this.selectedBucketSeconds = getDefaultBucketSeconds(nextWindow)
      this.scheduleRender()
    },
    messages: 'scheduleRender',
    nowTs: 'scheduleRender',
    selectedBucketSeconds: 'scheduleRender',
    chartType: 'scheduleRender',
    lowGraphicsMode: 'scheduleRender',
    theme() {
      const state = chartStates.get(this)
      if (state) {
        state.detachResize?.()
        state.detachResize = null
        state.chart?.dispose()
        state.chart = undefined
      }
      this.scheduleRender()
    },
  },
  mounted() {
    chartStates.set(this, { chart: undefined, detachResize: null })
    this.$nextTick(() => this.renderChart())
  },
  beforeUnmount() {
    const state = chartStates.get(this)
    if (state) {
      state.detachResize?.()
      state.detachResize = null
      state.chart?.dispose()
      state.chart = undefined
      chartStates.delete(this)
    }
  },
  methods: {
    formatStepLabel(seconds: number): string {
      if (seconds >= 60 && seconds % 60 === 0) {
        return this.$t('monitor.timelineStepMin', { count: seconds / 60 }) as string
      }
      return this.$t('monitor.timelineStepSec', { count: seconds }) as string
    },
    toggleCollapsed() {
      this.collapsed = !this.collapsed
      if (!this.collapsed) {
        this.$nextTick(() => {
          const state = chartStates.get(this)
          state?.chart?.resize()
          this.renderChart()
        })
      }
    },
    emitBucketByIndex(idx: number) {
      const now = Date.now()
      if (now - this.lastBucketClickTs < 100) return
      const bucket = this.aggregation.buckets[idx]
      if (!bucket || bucket.totalCount === 0) return
      this.lastBucketClickTs = now
      this.$emit('select-bucket', bucket, this.nonEmptyBuckets)
    },
    formatTooltipHtml(bucket: TimelineBucket): string {
      const colors = getChartThemeColors()
      const range = `${escapeHtml(formatBucketClock(bucket.startTs))} – ${escapeHtml(formatBucketClock(bucket.endTs))}`
      const lines: string[] = [
        `<div style="font-weight:600;color:${escapeHtml(colors.title)};margin-bottom:4px;">${range}</div>`,
      ]
      if (bucket.totalCount === 0) {
        lines.push(
          `<div style="color:${escapeHtml(colors.subText)};font-size:12px;">${escapeHtml(
            this.$t('monitor.timelineEmpty') as string,
          )}</div>`,
        )
        return lines.join('')
      }

      const breakdown: string[] = []
      if (bucket.metricsCount > 0) {
        breakdown.push(
          `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:7px;height:7px;border-radius:50%;background:${COLOR_METRICS};display:inline-block;"></span>${escapeHtml(
            this.$t('monitor.timelineLegendMetrics') as string,
          )}: ${bucket.metricsCount}</span>`,
        )
      }
      if (bucket.statusCount > 0) {
        breakdown.push(
          `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:7px;height:7px;border-radius:50%;background:${COLOR_STATUS};display:inline-block;"></span>${escapeHtml(
            this.$t('monitor.timelineLegendStatus') as string,
          )}: ${bucket.statusCount}</span>`,
        )
      }
      if (bucket.lockedCount > 0) {
        breakdown.push(
          `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:7px;height:7px;border-radius:50%;background:${COLOR_LOCKED};display:inline-block;"></span>${escapeHtml(
            this.$t('monitor.timelineLegendLocked') as string,
          )}: ${bucket.lockedCount}</span>`,
        )
      }
      if (bucket.failedCount > 0) {
        breakdown.push(
          `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:7px;height:7px;border-radius:50%;background:${COLOR_FAILED};display:inline-block;"></span>${escapeHtml(
            this.$t('monitor.timelineLegendFailed') as string,
          )}: ${bucket.failedCount}</span>`,
        )
      }
      lines.push(
        `<div style="display:flex;flex-wrap:wrap;gap:6px 10px;font-size:12px;margin-bottom:6px;color:${escapeHtml(
          colors.text,
        )};">${breakdown.join('')}</div>`,
      )

      const hasMultiTopics = new Set(bucket.messages.map((m) => m.topic)).size > 1
      const samples = bucket.messages.slice(0, 4)
      for (const msg of samples) {
        const time = escapeHtml(formatBucketClock(msg.ts))
        const node = escapeHtml(msg.hostname || msg.nodeId)
        const topicPart = hasMultiTopics ? ` · ${escapeHtml(msg.topic)}` : ''
        const kindLabel =
          msg.kind === 'metrics'
            ? (this.$t('monitor.logKindMetrics') as string)
            : (this.$t('monitor.logKindStatus') as string)
        const sizeLabel = escapeHtml(formatBytes(msg.sizeBytes))
        lines.push(
          `<div style="font-size:11px;color:${escapeHtml(
            colors.text,
          )};line-height:1.5;font-family:monospace;">${time} · ${node}${topicPart} · ${escapeHtml(
            kindLabel,
          )} · ${sizeLabel}</div>`,
        )
      }
      if (bucket.messages.length > samples.length) {
        lines.push(
          `<div style="font-size:11px;color:${escapeHtml(colors.subText)};margin-top:2px;">+${
            bucket.messages.length - samples.length
          }</div>`,
        )
      }
      lines.push(
        `<div style="font-size:11px;color:${COLOR_LINE};margin-top:5px;">${escapeHtml(
          this.$t('monitor.timelineClickHint') as string,
        )}</div>`,
      )
      return lines.join('')
    },
    buildAvgMarkLine(): Record<string, unknown> | undefined {
      if (this.aggregation.totalMessages === 0 || this.activeAvg <= 0) return undefined
      return {
        symbol: ['none', 'none'],
        silent: true,
        animation: false,
        lineStyle: {
          color: COLOR_AVG,
          type: 'solid',
          width: 1,
          opacity: 0.85,
        },
        label: { show: false },
        data: [{ yAxis: this.activeAvg }],
      }
    },
    buildBarSeries(): Array<Record<string, unknown>> {
      const buckets = this.aggregation.buckets
      const defs: Array<{
        key: 'metricsCount' | 'statusCount' | 'lockedCount' | 'failedCount'
        name: string
        color: string
      }> = [
        { key: 'metricsCount', name: this.$t('monitor.timelineLegendMetrics') as string, color: COLOR_METRICS },
        { key: 'statusCount', name: this.$t('monitor.timelineLegendStatus') as string, color: COLOR_STATUS },
        { key: 'lockedCount', name: this.$t('monitor.timelineLegendLocked') as string, color: COLOR_LOCKED },
        { key: 'failedCount', name: this.$t('monitor.timelineLegendFailed') as string, color: COLOR_FAILED },
      ]

      const topIndexByBucket = buckets.map((b) => {
        for (let i = defs.length - 1; i >= 0; i -= 1) {
          if (b[defs[i].key] > 0) return i
        }
        return -1
      })

      const markLine = this.buildAvgMarkLine()
      return defs.map((def, sIdx) => ({
        name: def.name,
        type: 'bar',
        stack: 'messages',
        barMaxWidth: 26,
        itemStyle: { color: def.color },
        data: buckets.map((b, bIdx) => ({
          value: b[def.key],
          itemStyle: {
            borderRadius: topIndexByBucket[bIdx] === sIdx ? [3, 3, 0, 0] : [0, 0, 0, 0],
          },
        })),
        ...(sIdx === 0 && markLine ? { markLine } : {}),
      }))
    },
    buildOption(): Record<string, unknown> {
      const colors = getChartThemeColors()
      const buckets = this.aggregation.buckets
      const labels = buckets.map((b) => b.label)
      const isLine = this.chartType === 'line'
      const markLine = this.buildAvgMarkLine()
      const series = isLine
        ? [
            {
              name: this.$t('monitor.messageTimeline') as string,
              type: 'line',
              smooth: 0.35,
              smoothMonotone: 'x',
              symbol: 'circle',
              showSymbol: true,
              showAllSymbol: true,
              clip: false,
              z: 4,
              lineStyle: { width: 2, color: COLOR_LINE },
              areaStyle: {
                color: {
                  type: 'linear',
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: 'rgba(43, 130, 255, 0.2)' },
                    { offset: 1, color: 'rgba(43, 130, 255, 0.02)' },
                  ],
                },
              },
              emphasis: {
                scale: 1.35,
              },
              data: buckets.map((b) => ({
                value: b.totalCount,
                symbolSize: b.totalCount > 0 ? 8 : 0,
                itemStyle: {
                  color: kindColor(b.dominantKind),
                  borderColor: colors.surface,
                  borderWidth: 1.5,
                },
              })),
              ...(markLine ? { markLine } : {}),
            },
          ]
        : this.buildBarSeries()

      const option: Record<string, unknown> = {
        animation: false,
        grid: { top: 18, left: 42, right: 32, bottom: 24 },
        tooltip: {
          trigger: 'axis',
          axisPointer: {
            type: isLine ? 'line' : 'shadow',
            lineStyle: { color: colors.axis, type: 'dashed' },
            shadowStyle: { color: 'rgba(43, 130, 255, 0.06)' },
          },
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderWidth: 1,
          textStyle: { color: colors.text, fontSize: 12 },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : [params]
            const first = list[0] as { dataIndex?: number } | undefined
            if (typeof first?.dataIndex !== 'number') return ''
            const bucket = this.aggregation.buckets[first.dataIndex]
            return bucket ? this.formatTooltipHtml(bucket) : ''
          },
        },
        xAxis: {
          type: 'category',
          boundaryGap: !isLine,
          data: labels,
          axisLine: { lineStyle: { color: colors.axis } },
          axisTick: { show: false },
          axisLabel: {
            color: colors.subText,
            fontSize: 11,
            hideOverlap: true,
            alignMaxLabel: isLine ? 'right' : undefined,
          },
        },
        yAxis: {
          type: 'value',
          min: 0,
          minInterval: 1,
          splitNumber: 4,
          splitLine: { lineStyle: { color: colors.splitLine, type: 'solid' } },
          axisLabel: { color: colors.subText, fontSize: 11 },
        },
        series,
      }
      return withoutAnimationWhenLowGraphics(option, true)
    },
    ensureChart(): echarts.ECharts | null {
      const el = this.$refs.chartEl as HTMLElement | undefined
      if (!el) return null
      let state = chartStates.get(this)
      if (!state) {
        state = { chart: undefined, detachResize: null }
        chartStates.set(this, state)
      }
      if (!state.chart) {
        const instance = markRaw(echarts.init(el))
        instance.on('click', (params: { dataIndex?: number }) => {
          if (typeof params.dataIndex === 'number') {
            this.emitBucketByIndex(params.dataIndex)
          }
        })
        instance.getZr().on('click', (event: { offsetX: number; offsetY: number }) => {
          const pt = [event.offsetX, event.offsetY]
          if (!instance.containPixel('grid', pt)) return
          const coord = instance.convertFromPixel('grid', pt)
          if (Array.isArray(coord) && Number.isFinite(coord[0])) {
            this.emitBucketByIndex(Math.round(coord[0]))
          }
        })
        state.chart = instance
        state.detachResize = attachChartResize(el, () => state?.chart?.resize())
      }
      return state.chart
    },
    renderChart() {
      if (this.collapsed) return
      const chart = this.ensureChart()
      if (!chart) return
      chart.setOption(this.buildOption(), true)
    },
    scheduleRender() {
      this.$nextTick(() => this.renderChart())
    },
  },
})
</script>

<style lang="scss" scoped>
.monitor-timeline-card {
  --timeline-track-bg: #f1f3f8;
  --timeline-pill-active-bg: #ffffff;
  --timeline-pill-active-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
  --timeline-icon-bg: #eaf2ff;
  --timeline-icon-fg: #2b82ff;

  border: 1px solid var(--color-border-default);
  border-radius: 10px;
  background: var(--color-bg-normal);
  padding: 12px 14px;
  margin-top: 12px;
  margin-bottom: 0;
  flex-shrink: 0;

  &.is-theme-dark {
    --timeline-track-bg: rgba(255, 255, 255, 0.07);
    --timeline-pill-active-bg: #36393f;
    --timeline-pill-active-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14);
    --timeline-icon-bg: rgba(43, 130, 255, 0.18);
    --timeline-icon-fg: #66a8ff;
  }

  &.is-theme-night {
    --timeline-track-bg: rgba(255, 255, 255, 0.07);
    --timeline-pill-active-bg: #393c4a;
    --timeline-pill-active-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14);
    --timeline-icon-bg: rgba(43, 130, 255, 0.2);
    --timeline-icon-fg: #66a8ff;
  }
}

.timeline-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  .timeline-title-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .timeline-icon-badge {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: var(--timeline-icon-bg);
    color: var(--timeline-icon-fg);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    font-size: 16px;
  }
  .timeline-heading {
    min-width: 0;
  }
  .timeline-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text-title);
    line-height: 1.3;
  }
  .timeline-summary {
    font-size: 12px;
    color: var(--color-text-light);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .timeline-header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .collapse-toggle-btn {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 1px solid var(--color-border-default);
    background: transparent;
    color: var(--color-text-light);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition:
      background 0.15s ease,
      color 0.15s ease;
    &:hover {
      background: var(--timeline-track-bg);
      color: var(--color-text-title);
    }
  }
}

.timeline-body {
  margin-top: 10px;
}

.timeline-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-bottom: 8px;
  .control-group {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .control-label {
    font-size: 12px;
    color: var(--color-text-light);
    white-space: nowrap;
  }
}

.segmented-control {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: var(--timeline-track-bg);
  gap: 2px;
  .segment-btn {
    border: none;
    background: transparent;
    color: var(--color-text-default);
    font-size: 12px;
    line-height: 1;
    padding: 6px 11px;
    border-radius: 5px;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background 0.15s ease,
      color 0.15s ease,
      box-shadow 0.15s ease;
    &:hover {
      color: var(--color-text-title);
    }
    &.active {
      background: var(--timeline-pill-active-bg);
      color: var(--color-text-title);
      font-weight: 500;
      box-shadow: var(--timeline-pill-active-shadow);
    }
  }
}

.timeline-chart-wrap {
  position: relative;
  width: 100%;
  .chart-canvas {
    width: 100%;
    height: 100%;
    cursor: pointer;
  }
  .chart-empty {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    color: var(--color-text-light);
    pointer-events: none;
  }
}

.timeline-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-top: 6px;
  padding-top: 4px;
  font-size: 12px;
  color: var(--color-text-light);
  .legend-items {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 14px;
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .legend-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .legend-avg {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }
  .legend-dash {
    width: 10px;
    height: 2px;
    border-radius: 1px;
    background: #e67e22;
    flex-shrink: 0;
  }
}
</style>

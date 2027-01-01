<template>
  <div class="monitor-board-chart" :style="{ height }">
    <div ref="chartEl" class="chart-canvas"></div>
    <div v-if="!hasData" class="chart-empty">
      <el-icon class="el-icon-data-line"><el-icon-data-line /></el-icon>
      <span>{{ $t('common.noData') }}</span>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, markRaw, type PropType } from 'vue'
import { mapGetters } from 'vuex'
import * as echarts from 'echarts/core'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { LineChart } from 'echarts/charts'
import { UniversalTransition } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { attachChartResize, getChartThemeColors, withoutAnimationWhenLowGraphics } from '@/utils/chartTheme'
import { escapeHtml } from '@/utils/highlightSearch'
import { formatBytes } from '@/utils/formatter'

echarts.use([TooltipComponent, LegendComponent, GridComponent, LineChart, CanvasRenderer, UniversalTransition])

export interface BoardChartSeries {
  name: string
  color: string
  data: Array<[number, number | null]>
  area?: boolean
  dashed?: boolean
}

export type BoardChartUnit = 'percent' | 'bytes' | 'bytesPerSec' | 'count' | 'iops'

interface ChartState {
  chart?: echarts.ECharts
  detachResize: (() => void) | null
}

// Keep non-reactive so Vue 3 never proxies ECharts internals.
const chartStates = new WeakMap<object, ChartState>()

export default defineComponent({
  name: 'MonitorBoardChart',
  props: {
    height: {
      type: String,
      default: '200px',
    },
    unit: {
      type: String as PropType<BoardChartUnit>,
      default: 'percent',
    },
    series: {
      type: Array as PropType<BoardChartSeries[]>,
      default: () => [],
    },
    compact: {
      type: Boolean,
      default: false,
    },
    showLegend: {
      type: Boolean,
      default: true,
    },
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
    hasData(): boolean {
      return this.series.some((s) => s.data.some((point) => point[1] !== null && Number.isFinite(point[1])))
    },
  },
  watch: {
    series: {
      handler: 'onDataChanged',
      deep: true,
    },
    unit: 'onDataChanged',
    compact: 'onDataChanged',
    showLegend: 'onDataChanged',
    lowGraphicsMode: 'onDataChanged',
    theme: 'onThemeChanged',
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
    formatClock(ts: number): string {
      const d = new Date(ts)
      const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    },
    formatValue(val: number): string {
      if (!Number.isFinite(val)) return '—'
      if (this.unit === 'percent') return `${val.toFixed(1)}%`
      if (this.unit === 'bytes') return formatBytes(val)
      if (this.unit === 'bytesPerSec') return `${formatBytes(val)}/s`
      if (this.unit === 'iops') return val >= 100 ? String(Math.round(val)) : val.toFixed(1)
      return String(Math.round(val))
    },
    formatAxisValue(val: number): string {
      if (!Number.isFinite(val)) return ''
      if (this.unit === 'percent') return `${val}%`
      if (this.unit === 'bytes') return formatBytes(val)
      if (this.unit === 'bytesPerSec') return `${formatBytes(val)}/s`
      return String(Math.round(val))
    },
    buildOption(): Record<string, unknown> {
      const colors = getChartThemeColors()
      const option: Record<string, unknown> = {
        animation: !this.lowGraphicsMode,
        grid: this.compact
          ? { top: this.showLegend ? 26 : 10, left: 8, right: 10, bottom: 22, containLabel: true }
          : { top: this.showLegend ? 32 : 14, left: 12, right: 14, bottom: 24, containLabel: true },
        legend: this.showLegend
          ? {
              type: 'scroll',
              top: 0,
              left: 0,
              right: 0,
              itemWidth: this.compact ? 10 : 12,
              itemHeight: this.compact ? 6 : 8,
              textStyle: { color: colors.text, fontSize: this.compact ? 10 : 11 },
              pageTextStyle: { color: colors.subText, fontSize: 10 },
            }
          : { show: false },
        tooltip: {
          trigger: 'axis',
          confine: true,
          backgroundColor: colors.surface,
          borderColor: colors.border,
          textStyle: { color: colors.text, fontSize: 11 },
          axisPointer: {
            type: 'line',
            lineStyle: { color: colors.axis, width: 1 },
          },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : []
            if (list.length === 0) return ''
            const first = list[0] as { value?: [number, number | null] }
            const ts = Array.isArray(first.value) ? Number(first.value[0]) : 0
            const header = ts ? `<div style="font-weight:600;margin-bottom:4px">${this.formatClock(ts)}</div>` : ''
            const rows = list
              .map((raw) => {
                const item = raw as { marker?: string; seriesName?: string; value?: [number, number | null] }
                const v = Array.isArray(item.value) ? item.value[1] : null
                if (v === null || v === undefined || !Number.isFinite(Number(v))) return ''
                return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px"><span>${item.marker || ''}${escapeHtml(item.seriesName || '')}</span><b>${this.formatValue(Number(v))}</b></div>`
              })
              .filter(Boolean)
              .join('')
            return header + rows
          },
        },
        xAxis: {
          type: 'time',
          boundaryGap: false,
          splitNumber: this.compact ? 3 : 5,
          axisLine: { lineStyle: { color: colors.axis } },
          axisTick: { show: false },
          axisLabel: {
            color: colors.subText,
            fontSize: this.compact ? 10 : 11,
            hideOverlap: true,
            formatter: (value: number) => this.formatClock(value),
          },
        },
        yAxis: {
          type: 'value',
          min: 0,
          ...(this.unit === 'percent' ? { max: 100 } : {}),
          splitNumber: this.compact ? 3 : 4,
          splitLine: { lineStyle: { color: colors.splitLine, type: 'dashed' } },
          axisLabel: {
            color: colors.subText,
            fontSize: this.compact ? 10 : 11,
            formatter: (val: number) => this.formatAxisValue(val),
          },
        },
        series: this.series.map((item) => ({
          name: item.name,
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          connectNulls: true,
          lineStyle: {
            width: this.compact ? 1.5 : 2,
            color: item.color,
            type: item.dashed ? 'dashed' : 'solid',
          },
          itemStyle: { color: item.color },
          ...(item.area ? { areaStyle: { color: item.color, opacity: 0.1 } } : {}),
          data: item.data,
        })),
      }
      return withoutAnimationWhenLowGraphics(option, this.lowGraphicsMode as boolean)
    },
    renderChart() {
      const el = this.$refs.chartEl as HTMLElement | undefined
      if (!el) return
      let state = chartStates.get(this)
      if (!state) {
        state = { chart: undefined, detachResize: null }
        chartStates.set(this, state)
      }
      if (!state.chart) {
        state.chart = markRaw(echarts.init(el))
        state.detachResize = attachChartResize(el, () => state?.chart?.resize())
      }
      state.chart.setOption(this.buildOption(), true)
    },
    onDataChanged() {
      this.$nextTick(() => this.renderChart())
    },
    onThemeChanged() {
      const state = chartStates.get(this)
      if (state) {
        if (state.chart) {
          state.chart.dispose()
          state.chart = undefined
        }
        state.detachResize?.()
        state.detachResize = null
      }
      this.$nextTick(() => this.renderChart())
    },
  },
})
</script>

<style lang="scss" scoped>
.monitor-board-chart {
  position: relative;
  width: 100%;
  .chart-canvas {
    width: 100%;
    height: 100%;
  }
  .chart-empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    color: var(--color-text-light);
    font-size: 12px;
    pointer-events: none;
    .el-icon {
      font-size: 20px;
    }
  }
}
</style>

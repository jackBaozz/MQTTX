<template>
  <div class="monitor-trend-chart" :style="{ height }">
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
import { TooltipComponent, LegendComponent, GridComponent } from 'echarts/components'
import { LineChart } from 'echarts/charts'
import { UniversalTransition } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { attachChartResize, getChartThemeColors, withoutAnimationWhenLowGraphics } from '@/utils/chartTheme'
import { formatBytes } from '@/utils/formatter'

echarts.use([TooltipComponent, LegendComponent, GridComponent, LineChart, CanvasRenderer, UniversalTransition])

export interface MonitorTrendSeries {
  name: string
  color: string
  data: Array<number | null>
}

interface ChartState {
  chart?: echarts.ECharts
  detachResize: (() => void) | null
}

// Keep non-reactive so Vue 3 never proxies ECharts internals.
const chartStates = new WeakMap<object, ChartState>()

export default defineComponent({
  name: 'MonitorTrendChart',
  props: {
    height: {
      type: String,
      default: '220px',
    },
    unit: {
      type: String as PropType<'percent' | 'bytesPerSec'>,
      default: 'percent',
    },
    timestamps: {
      type: Array as PropType<number[]>,
      default: () => [],
    },
    series: {
      type: Array as PropType<MonitorTrendSeries[]>,
      default: () => [],
    },
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
    hasData(): boolean {
      return this.timestamps.length > 0 && this.series.some((s) => s.data.some((v) => v !== null))
    },
  },
  watch: {
    timestamps: 'onDataChanged',
    series: 'onDataChanged',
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
    formatTime(ts: number): string {
      const d = new Date(ts)
      const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    },
    formatValue(val: number): string {
      if (!Number.isFinite(val)) return '—'
      if (this.unit === 'percent') return `${val.toFixed(1)}%`
      return `${formatBytes(val)}/s`
    },
    buildOption(): Record<string, unknown> {
      const colors = getChartThemeColors()
      const xLabels = this.timestamps.map((ts) => this.formatTime(ts))
      const option: Record<string, unknown> = {
        animation: !this.lowGraphicsMode,
        grid: { top: 34, left: 8, right: 16, bottom: 8, containLabel: true },
        legend: {
          top: 0,
          right: 8,
          textStyle: { color: colors.text, fontSize: 12 },
        },
        tooltip: {
          trigger: 'axis',
          backgroundColor: colors.surface,
          borderColor: colors.border,
          textStyle: { color: colors.text, fontSize: 12 },
          valueFormatter: (value: number) => this.formatValue(value),
        },
        xAxis: {
          type: 'category',
          boundaryGap: false,
          data: xLabels,
          axisLine: { lineStyle: { color: colors.axis } },
          axisLabel: { color: colors.subText, fontSize: 11 },
        },
        yAxis: {
          type: 'value',
          ...(this.unit === 'percent' ? { min: 0, max: 100 } : { min: 0 }),
          splitLine: { lineStyle: { color: colors.splitLine, type: 'dashed' } },
          axisLabel: {
            color: colors.subText,
            fontSize: 11,
            formatter: (val: number) => (this.unit === 'percent' ? `${val}%` : `${formatBytes(val)}/s`),
          },
        },
        series: this.series.map((item) => ({
          name: item.name,
          type: 'line',
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 2, color: item.color },
          itemStyle: { color: item.color },
          areaStyle: { color: item.color, opacity: 0.1 },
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
.monitor-trend-chart {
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
    gap: 6px;
    color: var(--color-text-light);
    font-size: 13px;
    pointer-events: none;
    i,
    .el-icon {
      font-size: 24px;
    }
  }
}
</style>

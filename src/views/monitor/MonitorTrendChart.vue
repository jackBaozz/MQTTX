<template>
  <div class="monitor-trend-chart" :style="{ height }">
    <div ref="chartEl" class="chart-canvas"></div>
    <div v-if="!hasData" class="chart-empty">
      <i class="el-icon-data-line"></i>
      <span>{{ $t('common.noData') }}</span>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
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

@Component
export default class MonitorTrendChart extends Vue {
  @Prop({ default: '220px' }) public height!: string
  @Prop({ default: 'percent' }) public unit!: 'percent' | 'bytesPerSec'
  @Prop({ default: () => [] }) public timestamps!: number[]
  @Prop({ default: () => [] }) public series!: MonitorTrendSeries[]

  @Getter('currentTheme') private theme!: Theme
  @Getter('lowGraphicsMode') private lowGraphicsMode!: boolean

  // Keep non-reactive so Vue never observes ECharts internals.
  private chart?: echarts.ECharts
  private detachResize: (() => void) | null = null

  private get hasData(): boolean {
    return this.timestamps.length > 0 && this.series.some((s) => s.data.some((v) => v !== null))
  }

  private formatTime(ts: number): string {
    const d = new Date(ts)
    const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  private formatValue(val: number): string {
    if (!Number.isFinite(val)) return '—'
    if (this.unit === 'percent') return `${val.toFixed(1)}%`
    return `${formatBytes(val)}/s`
  }

  private buildOption(): Record<string, unknown> {
    const colors = getChartThemeColors()
    const xLabels = this.timestamps.map((ts) => this.formatTime(ts))
    const option: Record<string, unknown> = {
      animation: !this.lowGraphicsMode,
      grid: { top: 34, left: 56, right: 16, bottom: 26 },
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
    return withoutAnimationWhenLowGraphics(option, this.lowGraphicsMode)
  }

  private renderChart() {
    const el = this.$refs.chartEl as HTMLElement | undefined
    if (!el) return
    if (!this.chart) {
      this.chart = echarts.init(el)
      this.detachResize = attachChartResize(el, () => this.chart?.resize())
    }
    this.chart.setOption(this.buildOption(), true)
  }

  @Watch('timestamps')
  @Watch('series')
  @Watch('lowGraphicsMode')
  private onDataChanged() {
    this.$nextTick(() => this.renderChart())
  }

  @Watch('theme')
  private onThemeChanged() {
    if (this.chart) {
      this.chart.dispose()
      this.chart = undefined
    }
    this.detachResize?.()
    this.detachResize = null
    this.$nextTick(() => this.renderChart())
  }

  private mounted() {
    this.$nextTick(() => this.renderChart())
  }

  private beforeDestroy() {
    this.detachResize?.()
    this.detachResize = null
    this.chart?.dispose()
    this.chart = undefined
  }
}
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
    i {
      font-size: 24px;
    }
  }
}
</style>

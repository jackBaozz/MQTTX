<template>
  <div class="line-chart-container">
    <div :id="id" class="chart-container"></div>
    <div v-if="!hasData" class="no-data-overlay">
      <el-icon class="el-icon-data-line"><el-icon-data-line /></el-icon>
      <span>{{ $t('common.noData') }}</span>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, markRaw, PropType } from 'vue'
import { mapGetters } from 'vuex'
import * as echarts from 'echarts/core'
import { TitleComponent, TooltipComponent, LegendComponent, GridComponent } from 'echarts/components'
import { LineChart as EChartsLineChart } from 'echarts/charts'
import { UniversalTransition } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { attachChartResize, getChartThemeColors } from '@/utils/chartTheme'

echarts.use([
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  GridComponent,
  EChartsLineChart,
  CanvasRenderer,
  UniversalTransition,
])

interface DebouncedFn {
  (): void
  cancel: () => void
}

interface ChartInstanceHost {
  myChart?: echarts.ECharts | null
  detachResize?: (() => void) | null
  debouncedUpdate?: DebouncedFn
}

export default defineComponent({
  name: 'LineChart',
  props: {
    id: {
      type: String,
      required: true,
    },
    // Label for the tooltip / series name (widget title or its value field).
    seriesName: {
      type: String,
      default: '',
    },
    color: {
      type: String,
      default: '#00B572',
    },
    data: {
      type: Object as PropType<LineData>,
      default: () => ({ chartData: { xData: [], seriesData: [{ name: 'value', data: [] }] } }),
    },
    smooth: {
      type: Boolean,
      default: true,
    },
    area: {
      type: Boolean,
      default: true,
    },
    thresholdsType: {
      type: String as PropType<'Absolute' | 'Percentage'>,
      default: 'Absolute',
    },
    thresholds: {
      type: Array as PropType<Threshold[]>,
      default: () => [],
    },
    duration: {
      type: Number,
      default: 24 * 60, // Duration in minutes
    },
    timeRangeType: {
      type: String as PropType<'live' | 'static'>,
      default: 'static',
    },
  },
  data() {
    return {
      axisSplitNumber: 3,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
    }),
    hasData(): boolean {
      return this.data.chartData.xData.length > 0
    },
    effectiveMin(): number {
      const seriesData = this.data.chartData.seriesData
      if (!seriesData.length || !seriesData[0] || !seriesData[0].data.length) return 0
      return Math.min(...seriesData[0].data)
    },
    effectiveMax(): number {
      const seriesData = this.data.chartData.seriesData
      if (!seriesData.length || !seriesData[0] || !seriesData[0].data.length) return 100
      return Math.max(...seriesData[0].data)
    },
    displayColor(): string {
      if (this.thresholds.length === 0) return this.color

      // For line charts, we'll use the color based on the latest data point
      const latestValue = this.data.chartData.seriesData[0].data[this.data.chartData.seriesData[0].data.length - 1]
      if (latestValue === undefined) return this.color

      const absThresholds = this.thresholds
        .map((t) => ({
          absValue:
            this.thresholdsType === 'Absolute'
              ? t.value
              : this.effectiveMin + (this.effectiveMax - this.effectiveMin) * (t.value / 100),
          color: t.color,
        }))
        .sort((a, b) => a.absValue - b.absValue)

      let selectedColor = this.color
      for (const t of absThresholds) {
        if (latestValue >= t.absValue) {
          selectedColor = t.color
        } else {
          break
        }
      }
      return selectedColor
    },
  },
  watch: {
    theme() {
      this.triggerDebouncedUpdate()
    },
    data: {
      deep: true,
      handler() {
        this.triggerDebouncedUpdate()
      },
    },
    color() {
      this.triggerDebouncedUpdate()
    },
    smooth() {
      this.triggerDebouncedUpdate()
    },
    area() {
      this.triggerDebouncedUpdate()
    },
    thresholds: {
      deep: true,
      handler() {
        this.triggerDebouncedUpdate()
      },
    },
    thresholdsType() {
      this.triggerDebouncedUpdate()
    },
    duration() {
      this.triggerDebouncedUpdate()
    },
    timeRangeType() {
      this.triggerDebouncedUpdate()
    },
  },
  created(): void {
    // Created up front: the data watchers can fire before `mounted`.
    const host = this as unknown as ChartInstanceHost
    host.debouncedUpdate = this.debounce(() => this.updateChart(), 100)
  },
  mounted(): void {
    this.$nextTick(() => {
      this.initChart()
    })
  },
  beforeUnmount(): void {
    this.cleanup()
  },
  methods: {
    triggerDebouncedUpdate(): void {
      const host = this as unknown as ChartInstanceHost
      host.debouncedUpdate?.()
    },
    getTimeAxisMin(): number {
      if (this.timeRangeType === 'live' && this.duration) {
        const now = new Date().getTime()
        return now - this.duration * 60 * 1000 // Convert minutes to milliseconds
      }
      return undefined as any // Let ECharts auto-determine for static ranges
    },
    getTimeAxisMax(): number {
      if (this.timeRangeType === 'live' && this.duration) {
        return new Date().getTime()
      }
      return undefined as any // Let ECharts auto-determine for static ranges
    },
    getTimeSeriesData(): Array<[number, number]> {
      const xData = this.data.chartData.xData
      const yData = this.data.chartData.seriesData[0]?.data || []

      if (xData.length === 0) return []

      // Convert timestamp strings to numbers and pair with values
      const timeSeriesData = xData.map((timestamp, index) => [
        new Date(timestamp).getTime(), // Convert to milliseconds
        yData[index] || 0,
      ])

      // Sort by timestamp to ensure chronological order
      timeSeriesData.sort((a, b) => a[0] - b[0])

      // If we're in live mode with duration, filter out points outside the time window
      if (this.timeRangeType === 'live' && this.duration) {
        const now = new Date().getTime()
        const cutoffTime = now - this.duration * 60 * 1000
        return timeSeriesData.filter(([timestamp]) => timestamp >= cutoffTime) as Array<[number, number]>
      }

      return timeSeriesData as Array<[number, number]>
    },
    initChart(): void {
      const host = this as unknown as ChartInstanceHost
      const chartDom = document.getElementById(this.id) as HTMLElement
      if (chartDom) {
        // Keep the ECharts instance raw and outside reactive data() so Vue 3 never proxies it.
        host.myChart = markRaw(echarts.init(chartDom))
        host.detachResize = attachChartResize(chartDom, this.handleResize)
        host.debouncedUpdate?.()
      }
    },
    formatAxisTime(value: number): string {
      const date = new Date(value)
      const pad = (n: number) => `${n}`.padStart(2, '0')
      if (this.duration > 24 * 60) {
        return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      }
      return `${pad(date.getHours())}:${pad(date.getMinutes())}`
    },
    formatTooltipTime(value: number): string {
      const date = new Date(value)
      const pad = (n: number) => `${n}`.padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
        date.getMinutes(),
      )}:${pad(date.getSeconds())}`
    },
    /** Decimals needed so two ticks one `interval` apart never render the same. */
    decimalsForInterval(interval: number): number {
      if (!(interval > 0)) return 2
      return Math.min(6, Math.max(0, Math.ceil(-Math.log10(interval))))
    },
    /** Y axis: thousands separators below 10 000, k/M/B above. */
    formatAxisValue(value: number, interval: number): string {
      const abs = Math.abs(value)
      if (abs >= 1e9) return `${(value / 1e9).toFixed(this.decimalsForInterval(interval / 1e9))}B`
      if (abs >= 1e6) return `${(value / 1e6).toFixed(this.decimalsForInterval(interval / 1e6))}M`
      if (abs >= 1e4) return `${(value / 1e3).toFixed(this.decimalsForInterval(interval / 1e3))}k`
      const digits = this.decimalsForInterval(interval)
      return value.toLocaleString('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
    },
    /** Tooltip values: keep more precision than the axis ticks. */
    formatReadableValue(value: number): string {
      const abs = Math.abs(value)
      if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`
      if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`
      if (abs >= 1e4) return `${(value / 1e3).toFixed(2)}k`
      return value.toLocaleString('en-US', { maximumFractionDigits: 3 })
    },
    /**
     * Approximates the tick interval ECharts will pick so the axis labels can
     * carry just enough decimals. Estimating low only adds decimals, which never
     * makes two ticks collide.
     */
    estimateAxisInterval(values: number[]): number {
      if (values.length === 0) return 1
      const range = Math.max(...values) - Math.min(...values)
      if (range > 0) return range / this.axisSplitNumber
      return Math.max(Math.abs(values[0]) || 0, 1) * 0.1
    },
    updateChart(): void {
      const host = this as unknown as ChartInstanceHost
      if (!host.myChart) return

      const colors = getChartThemeColors()
      const timeSeriesData = this.getTimeSeriesData()

      if (timeSeriesData.length === 0) {
        const option = {
          animation: false,
          backgroundColor: 'transparent',
          grid: { left: 16, right: 16, bottom: 4, top: 16, containLabel: true },
          xAxis: { type: 'time', show: false },
          yAxis: { type: 'value', show: false },
          series: [{ type: 'line', data: [] }],
        }
        host.myChart.setOption(option, true, true)
        return
      }

      const axisInterval = this.estimateAxisInterval(timeSeriesData.map(([, value]) => value))

      const option = {
        animation: false, // Disable all animations to prevent visual corruption
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderWidth: 1,
          textStyle: { color: colors.text, fontSize: 12 },
          formatter: (params: any) => {
            if (!params || params.length === 0) return ''
            const { seriesName, data } = params[0]
            const time = this.formatTooltipTime(data[0])
            const value = this.formatReadableValue(data[1])
            const label = echarts.format.encodeHTML(`${seriesName}: ${value}`)
            return `${time}<br/>${label}`
          },
        },
        grid: {
          // The axis labels line up with the 16px padding of the card title
          left: 16,
          right: 16,
          top: 16,
          bottom: 4,
          containLabel: true,
        },
        xAxis: {
          type: 'time',
          boundaryGap: false,
          axisLine: { lineStyle: { color: colors.axis } },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            color: colors.subText,
            fontSize: 11,
            margin: 8,
            hideOverlap: true,
            showMinLabel: false,
            showMaxLabel: false,
            formatter: (value: number) => this.formatAxisTime(value),
          },
          min: this.getTimeAxisMin(),
          max: this.getTimeAxisMax(),
        },
        yAxis: {
          type: 'value',
          // Auto-scale to the data range unless a fixed range is configured.
          scale: true,
          splitNumber: this.axisSplitNumber,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: colors.subText,
            fontSize: 11,
            margin: 6,
            formatter: (value: number) => this.formatAxisValue(value, axisInterval),
          },
          splitLine: { lineStyle: { color: colors.splitLine, type: 'dashed' } },
        },
        series: [
          {
            type: 'line',
            name: this.seriesName || 'value',
            smooth: this.smooth,
            // Keep the curve inside the data range on near-identical x values,
            // otherwise smoothing overshoots into vertical spikes.
            smoothMonotone: 'x',
            // Display-layer downsampling only; the underlying data is untouched.
            sampling: 'lttb',
            symbol: 'none',
            data: timeSeriesData, // Use the filtered and sorted data
            animation: false, // Disable series animation
            lineStyle: { color: this.displayColor, width: 1.5 },
            areaStyle: this.area
              ? {
                  // ECharts multiplies the area by an opacity default of 0.7;
                  // pin it to 1 so the 16% -> 0% gradient is what renders.
                  opacity: 1,
                  color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                    { offset: 0, color: `${this.displayColor}28` },
                    { offset: 1, color: `${this.displayColor}00` },
                  ]),
                }
              : undefined,
            connectNulls: false, // Don't connect points across gaps
          },
        ],
      }

      host.myChart.setOption(option, true, true) // notMerge: true, lazyUpdate: true
    },
    handleResize(): void {
      const host = this as unknown as ChartInstanceHost
      if (host.myChart) {
        host.myChart.resize()
        this.updateChart()
      }
    },
    cleanup(): void {
      const host = this as unknown as ChartInstanceHost
      host.debouncedUpdate?.cancel()
      if (host.detachResize) {
        host.detachResize()
        host.detachResize = null
      }
      if (host.myChart) {
        host.myChart.dispose()
        host.myChart = null
      }
    },
    debounce(func: () => void, wait: number): DebouncedFn {
      let timeout: number | null = null
      const debounced = (() => {
        if (timeout !== null) clearTimeout(timeout)
        timeout = window.setTimeout(() => {
          timeout = null
          func()
        }, wait)
      }) as DebouncedFn
      debounced.cancel = () => {
        if (timeout !== null) {
          clearTimeout(timeout)
          timeout = null
        }
      }
      return debounced
    },
  },
})
</script>

<style scoped>
.line-chart-container {
  width: 100%;
  height: 100%;
  min-width: 200px;
  min-height: 150px;
  max-width: 100%;
  max-height: 100%;
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.chart-container {
  width: 100%;
  height: 100%;
  flex: 1;
  min-height: 0;
}

.no-data-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--color-text-light);
  font-size: 12px;
  pointer-events: none;
  z-index: 10;

  i,
  .el-icon {
    font-size: 20px;
    opacity: 0.7;
  }
}
</style>

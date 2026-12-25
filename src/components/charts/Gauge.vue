<template>
  <div class="gauge-container">
    <div v-if="hasData" :id="id" style="width: 100%; height: 100%"></div>
    <div v-else class="no-data">{{ $t('common.noData') }}</div>
  </div>
</template>

<script lang="ts">
import { defineComponent, markRaw, PropType } from 'vue'
import { mapGetters } from 'vuex'
import * as echarts from 'echarts/core'
import { TitleComponent, TooltipComponent, GridComponent } from 'echarts/components'
import { GaugeChart as EChartsGaugeChart } from 'echarts/charts'
import { UniversalTransition } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { attachChartResize, getChartThemeColors, withoutAnimationWhenLowGraphics } from '@/utils/chartTheme'

echarts.use([TitleComponent, TooltipComponent, GridComponent, EChartsGaugeChart, CanvasRenderer, UniversalTransition])

interface ChartInstanceHost {
  myChart?: echarts.ECharts | null
  detachResize?: (() => void) | null
}

export default defineComponent({
  name: 'GaugeChart',
  props: {
    id: {
      type: String,
      required: true,
    },
    data: {
      type: Object as PropType<GaugeData>,
      default: () => ({ value: null }),
    },
    unit: {
      type: String,
      default: '°C',
    },
    color: {
      type: String,
      default: '#00B572',
    },
    min: {
      type: Number as PropType<number | undefined>,
      default: undefined,
    },
    max: {
      type: Number as PropType<number | undefined>,
      default: undefined,
    },
    decimals: {
      type: Number,
      default: 1,
    },
    thresholdsType: {
      type: String as PropType<'Absolute' | 'Percentage'>,
      default: 'Absolute',
    },
    thresholds: {
      type: Array as PropType<Threshold[]>,
      default: () => [],
    },
  },
  data() {
    return {
      // Dynamic min/max tracking
      dynamicMin: null as number | null,
      dynamicMax: null as number | null,
      // Shrunk to the ring's inner opening so the value stays off the band.
      minValueFontPx: 24,
      maxValueFontPx: 44,
      minReadableFontPx: 20,
      unitFontRatio: 0.45,
      charWidthRatio: 0.56,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
    hasData(): boolean {
      return this.data.value !== null
    },
    effectiveMin(): number {
      if (this.min !== undefined) return this.min
      if (this.dynamicMin !== null) return this.dynamicMin
      return 0
    },
    effectiveMax(): number {
      if (this.max !== undefined) return this.max
      if (this.dynamicMax !== null) return this.dynamicMax
      return 100
    },
    displayColor(): string {
      if (this.data.value == null || this.thresholds.length === 0) return this.color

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
        if (this.data.value >= t.absValue) {
          selectedColor = t.color
        } else {
          break
        }
      }
      return selectedColor
    },
    outerColors(): Array<[number, string]> {
      if (this.thresholds.length === 0) {
        return [[1, getChartThemeColors().splitLine]]
      }
      const range = this.effectiveMax - this.effectiveMin
      const sortedThresholds = [...this.thresholds]
        .map((t) => ({
          frac: this.thresholdsType === 'Percentage' ? t.value / 100 : (t.value - this.effectiveMin) / range,
          color: t.color,
        }))
        .sort((a, b) => a.frac - b.frac)

      let prevFrac = 0
      let prevColor = this.color // Base color for below first threshold

      const colors: Array<[number, string]> = []
      for (const t of sortedThresholds) {
        if (t.frac > prevFrac) {
          colors.push([t.frac, prevColor])
        }
        prevFrac = t.frac
        prevColor = t.color
      }
      if (prevFrac < 1) {
        colors.push([1, prevColor])
      }
      return colors
    },
  },
  watch: {
    hasData(newVal: boolean) {
      const host = this as unknown as ChartInstanceHost
      if (newVal && !host.myChart) {
        this.updateDynamicMinMax()
        this.$nextTick(() => this.initChart())
      } else if (!newVal && host.myChart) {
        this.resetDynamicMinMax()
        this.cleanup()
      }
    },
    theme() {
      const host = this as unknown as ChartInstanceHost
      if (host.myChart) {
        host.myChart.dispose()
        host.myChart = null
      }
      if (this.hasData) {
        this.initChart()
      }
    },
    thresholds: {
      deep: true,
      handler() {
        this.updateDynamicMinMax()
        this.updateChart()
      },
    },
    thresholdsType() {
      this.updateDynamicMinMax()
      this.updateChart()
    },
    'data.value'() {
      this.updateDynamicMinMax()
      this.updateChart()
    },
  },
  mounted(): void {
    this.$nextTick(() => {
      if (this.hasData) {
        this.updateDynamicMinMax()
        this.initChart()
      }
    })
  },
  beforeUnmount(): void {
    this.cleanup()
  },
  methods: {
    updateDynamicMinMax(): void {
      if (this.data.value === null) return

      if (this.min === undefined) {
        if (this.dynamicMin === null || this.data.value < this.dynamicMin) {
          this.dynamicMin = this.data.value
        }
      }

      if (this.max === undefined) {
        if (this.dynamicMax === null || this.data.value > this.dynamicMax) {
          this.dynamicMax = this.data.value
        }
      }
    },
    resetDynamicMinMax(): void {
      this.dynamicMin = null
      this.dynamicMax = null
    },
    getChartOption(): echarts.EChartsCoreOption {
      const colors = getChartThemeColors()

      // Get container size
      const container = document.getElementById(this.id) as HTMLElement
      const width = container?.clientWidth || 200
      const height = container?.clientHeight || 200
      const size = Math.min(width, height)

      // Same rule as the value, shrunk further to fit the ring; unit at 0.45x.
      const valueText = this.data.value === null ? '0' : this.data.value.toFixed(this.decimals)
      const unitChars = this.unit ? this.unit.length * this.unitFontRatio : 0
      const weight = Math.max(valueText.length + unitChars, 1)
      const boxFontPx = Math.min(
        this.maxValueFontPx,
        Math.max(this.minValueFontPx, Math.min(height * 0.2, width * 0.16)),
      )

      // Band inward from the ring, so the free opening shrinks by twice the band.
      const bandWidth = Math.max(16, size / 12)
      const innerDiameter = 2 * (0.375 * size - bandWidth)

      const detailFontSize = Math.round(
        Math.max(this.minReadableFontPx, Math.min(boxFontPx, (innerDiameter * 0.78) / weight / this.charWidthRatio)),
      )
      const unitFontSize = Math.round(detailFontSize * this.unitFontRatio)
      const detailOffset = size > 200 ? '10%' : '15%'

      return {
        backgroundColor: 'transparent',
        series: [
          // Outer static thin ring with threshold colors
          {
            type: 'gauge',
            center: ['50%', '60%'],
            radius: '82%', // Slightly larger than main
            startAngle: 200,
            endAngle: -20,
            min: this.effectiveMin,
            max: this.effectiveMax,
            axisLine: {
              lineStyle: {
                width: 2,
                color: this.outerColors,
                shadowBlur: 0,
              },
            },
            progress: { show: false },
            pointer: { show: false },
            axisTick: { show: false },
            splitLine: { show: false },
            axisLabel: { show: false },
            detail: { show: false },
            data: [{ value: this.effectiveMax }],
          },
          // Main gauge
          {
            type: 'gauge',
            center: ['50%', '60%'],
            radius: '75%', // Inner
            startAngle: 200,
            endAngle: -20,
            min: this.effectiveMin,
            max: this.effectiveMax,
            splitNumber: 0,
            itemStyle: {
              // Use displayColor
              color: this.displayColor,
            },
            progress: {
              show: true,
              width: bandWidth,
              roundCap: true,
              itemStyle: {
                // Use displayColor
                color: this.displayColor,
              },
            },
            pointer: { show: false },
            axisLine: {
              lineStyle: {
                width: bandWidth,
                color: [[1, colors.splitLine]],
                cap: 'round',
              },
            },
            axisTick: { show: false },
            splitLine: { show: false },
            axisLabel: { show: false },
            anchor: { show: false },
            // The card header already shows the widget title, so the ring no
            // longer repeats it (same as the Big Number card).
            title: {
              show: false,
            },
            detail: {
              valueAnimation: true,
              width: '70%',
              lineHeight: 20,
              borderRadius: 4,
              offsetCenter: [0, detailOffset],
              fontSize: detailFontSize,
              fontWeight: '600',
              formatter: (value: number) =>
                this.unit ? `${value.toFixed(this.decimals)}{unit|${this.unit}}` : value.toFixed(this.decimals),
              color: colors.title,
              backgroundColor: 'transparent',
              padding: [4, 8],
              rich: {
                unit: {
                  fontSize: unitFontSize,
                  fontWeight: '400',
                  color: colors.subText,
                  padding: [0, 0, 0, 4],
                },
              },
            },
            data: [
              {
                value: this.data.value,
              },
            ],
          },
        ],
      }
    },
    initChart(): void {
      const host = this as unknown as ChartInstanceHost
      const chartDom = document.getElementById(this.id) as HTMLElement
      if (chartDom) {
        // Keep the ECharts instance raw and outside reactive data() so Vue 3 never proxies it.
        host.myChart = markRaw(echarts.init(chartDom))
        // A theme change re-inits the chart, so replace the old observer.
        host.detachResize?.()
        host.detachResize = attachChartResize(chartDom, this.handleResize)
        this.updateChart()
      }
    },
    updateChart(): void {
      const host = this as unknown as ChartInstanceHost
      if (host.myChart) {
        host.myChart.setOption(withoutAnimationWhenLowGraphics(this.getChartOption(), this.lowGraphicsMode), true)
      }
    },
    // The value font is derived from the container box, so redraw, not just resize.
    handleResize(): void {
      const host = this as unknown as ChartInstanceHost
      if (host.myChart) {
        host.myChart.resize()
        this.updateChart()
      }
    },
    cleanup(): void {
      const host = this as unknown as ChartInstanceHost
      if (host.detachResize) {
        host.detachResize()
        host.detachResize = null
      }

      if (host.myChart) {
        host.myChart.dispose()
        host.myChart = null
      }
    },
  },
})
</script>

<style scoped>
.gauge-container {
  width: 100%;
  height: 100%;
  min-width: 150px;
  min-height: 150px;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.no-data {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-light);
  font-size: 13px;
}

/* Responsive behavior - let CSS handle the sizing */
@media (max-width: 300px) {
  .gauge-container {
    min-width: 120px;
    min-height: 120px;
  }
}

@media (min-width: 400px) {
  .gauge-container {
    min-width: 180px;
    min-height: 180px;
  }
}
</style>

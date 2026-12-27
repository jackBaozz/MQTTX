<template>
  <div class="monitor-board-gauge" :style="{ height }">
    <div ref="chartEl" class="gauge-canvas"></div>
    <div class="gauge-meta">
      <span class="gauge-title">{{ title }}</span>
      <span v-if="subtitle" class="gauge-subtitle" :title="subtitle">{{ subtitle }}</span>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, markRaw, type PropType } from 'vue'
import { mapGetters } from 'vuex'
import * as echarts from 'echarts/core'
import { GaugeChart } from 'echarts/charts'
import { CanvasRenderer } from 'echarts/renderers'
import { attachChartResize, getChartThemeColors, withoutAnimationWhenLowGraphics } from '@/utils/chartTheme'

echarts.use([GaugeChart, CanvasRenderer])

interface GaugeState {
  chart?: echarts.ECharts
  detachResize: (() => void) | null
}

// Keep non-reactive so Vue 3 never proxies ECharts internals.
const gaugeStates = new WeakMap<object, GaugeState>()

export default defineComponent({
  name: 'MonitorBoardGauge',
  props: {
    title: {
      type: String,
      required: true,
    },
    subtitle: {
      type: String,
      default: '',
    },
    value: {
      type: Number as PropType<number | null>,
      default: null,
    },
    warn: {
      type: Number,
      default: 75,
    },
    danger: {
      type: Number,
      default: 90,
    },
    height: {
      type: String,
      default: '148px',
    },
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
    safeValue(): number {
      if (this.value === null || !Number.isFinite(this.value)) return 0
      return Math.min(100, Math.max(0, Number(this.value.toFixed(1))))
    },
    activeColor(): string {
      if (this.value === null || !Number.isFinite(this.value)) return '#8b95a5'
      if (this.safeValue >= this.danger) return '#f56c6c'
      if (this.safeValue >= this.warn) return '#e6a23c'
      return '#34c388'
    },
  },
  watch: {
    value: 'onDataChanged',
    warn: 'onDataChanged',
    danger: 'onDataChanged',
    lowGraphicsMode: 'onDataChanged',
    theme: 'onThemeChanged',
  },
  mounted() {
    gaugeStates.set(this, { chart: undefined, detachResize: null })
    this.$nextTick(() => this.renderChart())
  },
  beforeUnmount() {
    const state = gaugeStates.get(this)
    if (state) {
      state.detachResize?.()
      state.detachResize = null
      state.chart?.dispose()
      state.chart = undefined
      gaugeStates.delete(this)
    }
  },
  methods: {
    buildOption(): Record<string, unknown> {
      const colors = getChartThemeColors()
      const warnRatio = Math.min(1, Math.max(0.05, this.warn / 100))
      const dangerRatio = Math.min(1, Math.max(warnRatio + 0.01, this.danger / 100))
      const hasValue = this.value !== null && Number.isFinite(this.value)
      const option: Record<string, unknown> = {
        animation: !this.lowGraphicsMode,
        series: [
          {
            type: 'gauge',
            center: ['50%', '58%'],
            radius: '92%',
            startAngle: 205,
            endAngle: -25,
            min: 0,
            max: 100,
            splitNumber: 4,
            axisLine: {
              lineStyle: {
                width: 8,
                color: [
                  [warnRatio, 'rgba(52, 195, 136, 0.22)'],
                  [dangerRatio, 'rgba(230, 162, 60, 0.22)'],
                  [1, 'rgba(245, 108, 108, 0.22)'],
                ],
              },
            },
            progress: {
              show: hasValue,
              width: 8,
              roundCap: true,
              itemStyle: { color: this.activeColor },
            },
            pointer: { show: false },
            axisTick: { show: false },
            splitLine: { show: false },
            axisLabel: { show: false },
            title: { show: false },
            detail: {
              offsetCenter: [0, '8%'],
              fontSize: 20,
              fontWeight: 600,
              color: hasValue ? this.activeColor : colors.subText,
              formatter: () => (hasValue ? `${this.safeValue.toFixed(1)}%` : '—'),
            },
            data: [{ value: hasValue ? this.safeValue : 0 }],
          },
        ],
      }
      return withoutAnimationWhenLowGraphics(option, this.lowGraphicsMode as boolean)
    },
    renderChart() {
      const el = this.$refs.chartEl as HTMLElement | undefined
      if (!el) return
      let state = gaugeStates.get(this)
      if (!state) {
        state = { chart: undefined, detachResize: null }
        gaugeStates.set(this, state)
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
      const state = gaugeStates.get(this)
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
.monitor-board-gauge {
  position: relative;
  width: 100%;
  display: flex;
  flex-direction: column;
  .gauge-canvas {
    flex: 1;
    min-height: 0;
    width: 100%;
  }
  .gauge-meta {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    margin-top: -18px;
    padding-bottom: 2px;
    .gauge-title {
      font-size: 12px;
      font-weight: 500;
      color: var(--color-text-title);
      line-height: 1.2;
    }
    .gauge-subtitle {
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 10.5px;
      color: var(--color-text-light);
      line-height: 1.2;
    }
  }
}
</style>

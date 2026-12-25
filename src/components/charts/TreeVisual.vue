<template>
  <div :id="id" :style="{ width, height }"></div>
</template>

<script lang="ts">
import { defineComponent, markRaw, PropType } from 'vue'
import { mapGetters } from 'vuex'
import * as echarts from 'echarts/core'
import { TooltipComponent, LegendComponent, DataZoomComponent } from 'echarts/components'
import { TreeChart } from 'echarts/charts'
import { CanvasRenderer } from 'echarts/renderers'
import { stringifySubtree } from '@/utils/jsonUtils'
import { withoutAnimationWhenLowGraphics } from '@/utils/chartTheme'

echarts.use([TooltipComponent, LegendComponent, DataZoomComponent, TreeChart, CanvasRenderer])

interface ChartInstanceHost {
  chart?: echarts.ECharts | null
}

export default defineComponent({
  name: 'TreeVisual',
  props: {
    id: {
      type: String,
      required: true,
    },
    height: {
      type: String,
      default: '400px',
    },
    width: {
      type: String,
      default: '100%',
    },
    data: {
      type: Object as PropType<EChartsTreeNode | Record<string, any>>,
      required: true,
    },
    symbolSize: {
      type: Number,
      default: 8,
    },
    backgroundColor: {
      type: String,
      default: 'transparent',
    },
    tooltipFormatter: {
      type: Function as PropType<(params: any) => string | Record<string, any>>,
      default: () => ({}),
    },
    defaultExpandLevel: {
      type: Number,
      default: 4,
    },
    isJsonMode: {
      type: Boolean,
      default: false,
    },
    enableZoom: {
      type: Boolean,
      default: false,
    },
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
  },
  watch: {
    data: {
      deep: true,
      handler() {
        this.updateChart()
      },
    },
    defaultExpandLevel() {
      this.updateChart()
    },
    isJsonMode() {
      this.updateChart()
    },
    enableZoom() {
      this.updateChart()
    },
  },
  mounted() {
    this.initChart()
    window.addEventListener('resize', this.handleResize)
  },
  beforeUnmount() {
    const host = this as unknown as ChartInstanceHost
    if (host.chart) {
      host.chart.dispose()
      host.chart = null
    }
    window.removeEventListener('resize', this.handleResize)
  },
  methods: {
    generateChartOption() {
      const isLightTheme = this.theme === 'light'
      const textColor = isLightTheme ? '#616161' : '#e6e8f1'
      const backgroundColor = isLightTheme ? '#fff' : this.theme === 'dark' ? '#262729' : '#292b33'

      // Common series configuration
      const baseSeries = {
        type: 'tree',
        data: [this.data],
        symbolSize: this.symbolSize,
        initialTreeDepth: this.defaultExpandLevel,
        expandAndCollapse: true,
        animationDuration: 550,
        animationDurationUpdate: 750,
      }

      // Base option for regular tree mode
      const baseOption = {
        backgroundColor: this.backgroundColor,
        tooltip: {
          trigger: 'item',
          triggerOn: 'mousemove',
          formatter: this.tooltipFormatter,
          confine: true,
        },
        series: [
          {
            ...baseSeries,
            itemStyle: {
              color: '#53daa2',
              borderColor: '#53daa2',
            },
            label: {
              color: textColor,
              position: 'left',
              verticalAlign: 'middle',
              align: 'right',
              backgroundColor,
              padding: [1, 1],
              borderRadius: 3,
              z: 100,
              fontSize: 13,
            },
            leaves: {
              label: {
                position: 'right',
                verticalAlign: 'middle',
                align: 'left',
                color: textColor,
                fontSize: 13,
              },
            },
            emphasis: {
              focus: 'descendant',
              itemStyle: {
                color: '#34c388',
                borderColor: '#34c388',
              },
              label: {
                color: '#53daa2',
              },
            },
            left: '130px',
            right: '130px',
            top: 0,
            bottom: 0,
          },
        ],
      }

      if (this.isJsonMode) {
        return this.addJsonFeatures(baseOption, baseSeries)
      }

      return baseOption
    },
    addJsonFeatures(baseOption: any, baseSeries: any) {
      const isLightTheme = this.theme === 'light'

      const rich = isLightTheme
        ? {
            key: { color: '#2563eb', fontWeight: 'bold' },
            string: { color: '#7c3aed' },
            number: { color: '#065f46' },
            boolean: { color: '#0d9488' },
            null: { color: '#6b7280' },
            meta: { color: '#1f2937' },
          }
        : {
            key: { color: '#93c5fd', fontWeight: 'bold' },
            string: { color: '#c4b5fd' },
            number: { color: '#86efac' },
            boolean: { color: '#5eead4' },
            null: { color: '#9ca3af' },
            meta: { color: '#e5e7eb' },
          }

      const jsonLabelStyle = {
        distance: 8,
        fontFamily: 'monospace',
        backgroundColor: isLightTheme ? '#ffffff' : '#111827',
        borderColor: isLightTheme ? '#cbd5e1' : '#475569',
        borderWidth: 1,
        borderRadius: 8,
        padding: [6, 8],
        rich,
        formatter: (params: any) => params.data.name,
      }

      return {
        ...baseOption,
        dataZoom: this.enableZoom
          ? [
              {
                type: 'inside',
                orient: 'horizontal',
                start: 0,
                end: 100,
                zoomLock: false,
              },
              {
                type: 'inside',
                orient: 'vertical',
                start: 0,
                end: 100,
                zoomLock: false,
              },
            ]
          : undefined,
        series: [
          {
            ...baseSeries,
            orient: 'LR',
            roam: true,
            scaleLimit: { min: 0.1, max: 3 },
            lineStyle: { width: 1.5, color: isLightTheme ? '#94a3b8' : '#64748b' },
            edgeShape: 'curve',
            edgeForkPosition: '60%',
            label: {
              ...jsonLabelStyle,
              position: 'left',
              verticalAlign: 'middle',
              align: 'right',
            },
            leaves: {
              label: {
                ...jsonLabelStyle,
                position: 'right',
                verticalAlign: 'middle',
                align: 'left',
              },
            },
            emphasis: {
              focus: 'descendant',
              itemStyle: {
                color: '#34c388',
                borderColor: '#34c388',
              },
            },
            right: '250px',
          },
        ],
      }
    },
    initChart() {
      const host = this as unknown as ChartInstanceHost
      const chartDom = document.getElementById(this.id)
      if (!chartDom) return
      // Keep the ECharts instance raw and outside reactive data() so Vue 3 never proxies it.
      host.chart = markRaw(echarts.init(chartDom, this.theme !== 'light' ? 'dark' : 'light'))

      // Only register context menu for JSON mode
      if (this.isJsonMode) {
        host.chart.on('contextmenu', (params: any) => {
          try {
            params?.event?.event?.preventDefault?.()
          } catch (_) {}
          const nodeData = params && params.data ? params.data : null
          if (!nodeData) return
          const text = stringifySubtree(nodeData, 2)
          navigator.clipboard
            .writeText(text)
            .then(() => {
              this.$message({ message: this.$t('common.copySuccess').toString(), type: 'success', duration: 1200 })
            })
            .catch(() => {
              this.$message({ message: this.$t('common.copyFailed').toString(), type: 'warning' })
            })
        })
      }
      this.updateChart()
    },
    updateChart() {
      const host = this as unknown as ChartInstanceHost
      if (host.chart) {
        const option = withoutAnimationWhenLowGraphics(this.generateChartOption(), this.lowGraphicsMode)
        host.chart.setOption(option, true)

        // Auto-fit for JSON mode
        if (this.isJsonMode) {
          setTimeout(() => {
            if (host.chart) {
              host.chart.dispatchAction({
                type: 'dataZoom',
                start: 0,
                end: 100,
              })
            }
          }, 100)
        }
      }
    },
    handleResize(): void {
      const host = this as unknown as ChartInstanceHost
      if (host.chart) {
        host.chart.resize()
      }
    },
  },
})
</script>

<template>
  <div :id="id" :style="{ width, height }"></div>
</template>

<script lang="ts">
import { defineComponent, markRaw, PropType } from 'vue'
import { mapGetters } from 'vuex'
import * as echarts from 'echarts/core'
import { TitleComponent, ToolboxComponent, TooltipComponent, GridComponent, LegendComponent } from 'echarts/components'
import { LineChart } from 'echarts/charts'
import { UniversalTransition } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { getChartThemeColors, withoutAnimationWhenLowGraphics } from '@/utils/chartTheme'

echarts.use([
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  GridComponent,
  LegendComponent,
  LineChart,
  CanvasRenderer,
  UniversalTransition,
])

interface ChartInstanceHost {
  areaLineChart?: echarts.ECharts | null
}

export default defineComponent({
  name: 'LineChartExtent',
  props: {
    id: {
      type: String,
      required: true,
    },
    height: {
      type: String,
      default: '450px',
    },
    width: {
      type: String,
      default: '100%',
    },
    backgroundColor: {
      type: String,
      default: 'transparent',
    },
    chartTitle: {
      type: String,
      default: '',
    },
    formatter: {
      type: Function as PropType<((value: number) => string) | null>,
      default: null,
    },
    type: {
      type: String as PropType<'area' | 'line'>,
      default: 'area',
    },
    chartData: {
      type: Object as PropType<AreaLineSeriesData>,
      default: () => ({
        xData: [],
        seriesData: [],
      }),
    },
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
  },
  watch: {
    chartData: {
      deep: true,
      handler() {
        this.updateChart()
      },
    },
  },
  mounted() {
    this.initChart()
    window.addEventListener('resize', this.handleResize)
  },
  beforeUnmount() {
    const host = this as unknown as ChartInstanceHost
    if (host.areaLineChart) {
      host.areaLineChart.dispose()
      host.areaLineChart = null
    }
    window.removeEventListener('resize', this.handleResize)
  },
  methods: {
    generateChartOption() {
      const colors = getChartThemeColors()
      return {
        backgroundColor: this.backgroundColor,
        color: this.chartData.seriesData.map((item) => item.areaStyle.colorFrom),
        title: {
          text: this.chartTitle,
          textStyle: { color: colors.text, fontSize: 14, fontWeight: 500 },
        },
        tooltip: {
          trigger: 'axis',
          axisPointer: {
            type: 'cross',
            label: {
              backgroundColor: '#6a7985',
              formatter: (params: any) => {
                if (params.axisDimension === 'y') {
                  return this.formatter ? this.formatter(params.value) : params.value
                }
                return params.value
              },
            },
          },
          formatter: (params: any[]) => {
            let result = `${echarts.format.encodeHTML(params[0].axisValue)}<br/>`
            for (const { marker, seriesName, value } of params) {
              const formatted = this.formatter ? this.formatter(value) : value
              const label = echarts.format.encodeHTML(`${seriesName}: ${formatted}`)
              result += `${marker} ${label}<br/>`
            }
            return result
          },
        },
        legend: {
          data: this.chartData.seriesData.map((item) => item.name),
          textStyle: {
            color: colors.text,
          },
        },
        toolbox: {
          feature: {
            saveAsImage: {},
          },
          iconStyle: {
            borderColor: colors.text,
          },
        },
        grid: {
          left: 8,
          right: 12,
          bottom: 4,
          containLabel: true,
        },
        xAxis: [
          {
            type: 'category',
            boundaryGap: false,
            data: this.chartData.xData,
            axisLine: { lineStyle: { color: colors.axis } },
            axisTick: { show: false },
            axisLabel: { color: colors.subText, fontSize: 10 },
          },
        ],
        yAxis: [
          {
            type: 'value',
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: {
              color: colors.subText,
              fontSize: 10,
              formatter: (value: number) => {
                return this.formatter ? this.formatter(value) : value
              },
            },
            splitLine: { lineStyle: { color: colors.splitLine, type: 'dashed' } },
          },
        ],
        series: this.chartData.seriesData.map((item) => ({
          name: item.name,
          type: 'line',
          stack: 'Total',
          smooth: this.type === 'area',
          // Keep smoothing inside the data range on near-identical x values.
          smoothMonotone: 'x',
          showSymbol: false,
          lineStyle: {
            width: this.type === 'line' ? 2 : 0,
            color: item.areaStyle.colorFrom,
          },
          ...(this.type === 'area' && {
            areaStyle: {
              opacity: 0.8,
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                {
                  offset: 0,
                  color: item.areaStyle.colorFrom,
                },
                {
                  offset: 1,
                  color: item.areaStyle.colorTo,
                },
              ]),
            },
          }),
          emphasis: {
            focus: 'series',
          },
          data: item.data,
        })),
      }
    },
    initChart() {
      const host = this as unknown as ChartInstanceHost
      const chartDom = document.getElementById(this.id) as HTMLElement
      // Keep the ECharts instance raw and outside reactive data() so Vue 3 never proxies it.
      host.areaLineChart = markRaw(echarts.init(chartDom, this.theme !== 'light' ? 'dark' : 'light'))
      this.updateChart()
    },
    updateChart() {
      const host = this as unknown as ChartInstanceHost
      if (host.areaLineChart) {
        const option = withoutAnimationWhenLowGraphics(this.generateChartOption(), this.lowGraphicsMode)
        host.areaLineChart.setOption(option)
      }
    },
    handleResize() {
      const host = this as unknown as ChartInstanceHost
      if (host.areaLineChart) {
        host.areaLineChart.resize()
      }
    },
  },
})
</script>

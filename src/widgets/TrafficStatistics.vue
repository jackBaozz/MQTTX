<template>
  <el-row class="traffic-statistics-view" :gutter="12">
    <el-col :span="12">
      <number-card class="received" :value="formatBytes(received)" :label="nameConfig.received" icon="el-icon-bottom" />
    </el-col>
    <el-col :span="12">
      <number-card class="sent" :value="formatBytes(sent)" :label="nameConfig.sent" icon="el-icon-top" />
    </el-col>
    <el-col class="chart mt-3" :span="24">
      <el-card shadow="never">
        <line-chart-extent
          :id="`${chartId}-traffic-statistics-chart`"
          :type="chartType"
          :chart-data="chartData"
          :formatter="formatBytes"
          height="380px"
        />
      </el-card>
    </el-col>
  </el-row>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import LineChartExtent from '@/components/charts/LineChartExtent.vue'
import { formatBytes } from '@/utils/formatter'
import NumberCard from '@/components/charts/NumberCard.vue'

export default defineComponent({
  name: 'TrafficStatistics',
  components: {
    LineChartExtent,
    NumberCard,
  },
  props: {
    chartId: {
      type: String,
      required: true,
    },
    nameConfig: {
      type: Object as PropType<{
        received: string
        sent: string
      }>,
      required: true,
    },
    label: {
      type: String,
      default: '',
    },
    received: {
      type: Number,
      default: 0,
    },
    sent: {
      type: Number,
      default: 0,
    },
    chartType: {
      type: String as PropType<'area' | 'line'>,
      default: 'area',
    },
    unit: {
      type: String,
      default: '',
    },
  },
  data() {
    return {
      chartData: {
        xData: [],
        seriesData: [
          {
            name: this.nameConfig.received,
            areaStyle: {
              colorFrom: '#80ffa5d9',
              colorTo: '#01bfeccc',
            },
            data: [],
          },
          {
            name: this.nameConfig.sent,
            areaStyle: {
              colorFrom: '#00ddffd9',
              colorTo: '#4d77ffcc',
            },
            data: [],
          },
        ],
      } as AreaLineSeriesData,
    }
  },
  methods: {
    formatBytes(bytes: number): string {
      const formattedValue = formatBytes(bytes)
      if (this.unit) return `${formattedValue}${this.unit}`
      return formattedValue
    },
    appendPoints(points: MetricsModel[]) {
      if (points.length === 0) return
      const nextX = [...this.chartData.xData]
      const nextReceived = [...this.chartData.seriesData[0].data]
      const nextSent = [...this.chartData.seriesData[1].data]
      for (const point of points) {
        nextX.push(point.label)
        nextReceived.push(point.received)
        nextSent.push(point.sent)
      }
      const maxPoints = 100
      const start = nextX.length > maxPoints ? nextX.length - maxPoints : 0
      this.chartData.xData = start > 0 ? nextX.slice(start) : nextX
      this.chartData.seriesData[0].data = start > 0 ? nextReceived.slice(start) : nextReceived
      this.chartData.seriesData[1].data = start > 0 ? nextSent.slice(start) : nextSent
    },
    updateChart() {
      if (this.chartData.xData.length >= 100) {
        this.chartData.xData.shift()
        this.chartData.seriesData[0].data.shift()
        this.chartData.seriesData[1].data.shift()
      }

      this.chartData.xData.push(this.label)
      this.chartData.seriesData[0].data.push(this.received)
      this.chartData.seriesData[1].data.push(this.sent)
    },
    resetChart() {
      this.chartData.xData = []
      this.chartData.seriesData[0].data = []
      this.chartData.seriesData[1].data = []
    },
    setDefaultChartData(metrics: MetricsModel[] = []) {
      this.chartData.xData = metrics.map((m) => m.label)
      this.chartData.seriesData[0].data = metrics.map((m) => m.received)
      this.chartData.seriesData[1].data = metrics.map((m) => m.sent)
    },
  },
})
</script>

<style lang="scss" scoped>
.traffic-statistics-view {
  .number-card {
    &.received {
      background: linear-gradient(135deg, #80ffa5d9, #01bfeccc);
    }
    &.sent {
      background: linear-gradient(135deg, #00ddffd9, #4d77ffcc);
    }
  }
}
</style>

import { expect } from 'chai'
import { isProxy, isReactive, reactive } from 'vue'
import { createStore } from 'vuex'
import { shallowMount, VueWrapper } from '@vue/test-utils'
import * as echarts from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import LineChart from '@/components/charts/LineChart.vue'
import BigNumber from '@/components/charts/BigNumber.vue'
import Gauge from '@/components/charts/Gauge.vue'
import LineChartExtent from '@/components/charts/LineChartExtent.vue'
import MonitorDashboard from '@/views/monitor/MonitorDashboard.vue'
import MonitorBoardChart from '@/views/monitor/MonitorBoardChart.vue'
import MonitorTrendChart from '@/views/monitor/MonitorTrendChart.vue'
import TreeVisual from '@/components/charts/TreeVisual.vue'

echarts.use(SVGRenderer)

describe('ECharts instances', () => {
  const rendererWindow = window as Window & { __ECHARTS__DEFAULT__RENDERER__?: string }
  const originalRenderer = rendererWindow.__ECHARTS__DEFAULT__RENDERER__
  const originalGetContext = HTMLCanvasElement.prototype.getContext
  const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  let wrapper: VueWrapper<any> | undefined

  beforeEach(() => {
    // Exercise the real init/update/dispose methods without a canvas implementation in jsdom.
    rendererWindow.__ECHARTS__DEFAULT__RENDERER__ = 'svg'
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof originalGetContext
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 300 })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    if (originalRenderer === undefined) delete rendererWindow.__ECHARTS__DEFAULT__RENDERER__
    else rendererWindow.__ECHARTS__DEFAULT__RENDERER__ = originalRenderer
    HTMLCanvasElement.prototype.getContext = originalGetContext
    if (originalWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalWidth)
    else delete (HTMLElement.prototype as any).clientWidth
    if (originalHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight)
    else delete (HTMLElement.prototype as any).clientHeight
  })

  it('discards cached plaintext when the node is locked or removed', () => {
    const methods = (MonitorDashboard as any).methods
    const vm: any = {
      nodes: [{ nodeId: 'n', decryptState: 'decrypted' }],
      detailRevision: 0,
      nodeKeyOf: methods.nodeKeyOf,
      selectedBucket: { messages: [{}] },
      timelineDetailVisible: true,
      windowMessages: [{}],
      nodeMessages: [{}],
      history: [{}],
    }
    methods.replaceNodes.call(vm, [{ nodeId: 'n', decryptState: 'locked' }])
    expect(vm.selectedBucket).to.equal(null)
    expect(vm.timelineDetailVisible).to.equal(false)
    expect(vm.windowMessages).to.be.empty
    expect(vm.history).to.be.empty
    expect(vm.nodeMessages).to.be.empty
    methods.replaceNodes.call(vm, [])
    expect(vm.detailRevision).to.equal(2)
  })

  it('escapes external monitor series and keeps trend labels within the chart', () => {
    const context = { series: [], timestamps: [], formatValue: String, formatClock: String }
    const board = (MonitorBoardChart as any).methods.buildOption.call(context)
    const html = board.tooltip.formatter([
      { value: [1, 23], marker: '<span></span>', seriesName: '<b>host & broker</b>' },
    ])
    expect(html).to.include('<span></span>&lt;b&gt;host &amp; broker&lt;/b&gt;')
    const trend = (MonitorTrendChart as any).methods.buildOption.call(context)
    expect(trend.grid.containLabel).to.equal(true)
  })

  it('renders a line chart label as text and keeps the tooltip layout', async () => {
    const id = 'chart-tooltip'
    const seriesName = 'Temperature <b>A & B</b>'
    const chartData = {
      xData: ['2026-01-01T00:00:00Z'],
      seriesData: [{ name: 'value', data: [12345] }] as [{ name: string; data: number[] }],
    }
    wrapper = shallowMount(LineChart, {
      attachTo: document.body,
      props: { id, seriesName, data: { chartData } },
      global: {
        plugins: [createStore({ getters: { currentTheme: () => 'light' } })],
        stubs: { 'el-icon': true, 'el-icon-data-line': true },
      },
    })
    await wrapper.vm.$nextTick()

    const container = document.getElementById(id)!
    const chart = echarts.getInstanceByDom(container)!
    await new Promise<void>((resolve) => chart.on('updated', () => resolve()))

    chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 })

    expect(container.textContent).to.contain(`${seriesName}: 12.35k`)
    expect(container.querySelector('b')).to.equal(null)
    expect(container.querySelector('br')).not.to.equal(null)
  })

  it('renders traffic times, series names and formatted values as text and keeps the marker', () => {
    const id = 'traffic-tooltip'
    const time = '12:00 <b>A & B</b>'
    const name = 'Traffic <b>in</b>'
    const formatter = (value: number) => `${value} <b>bytes</b>`
    const chartData = {
      xData: [time],
      seriesData: [{ name, data: [42], areaStyle: { colorFrom: '#00B572', colorTo: '#ffffff' } }],
    }
    wrapper = shallowMount(LineChartExtent, {
      attachTo: document.body,
      props: { id, chartData, formatter },
      global: {
        plugins: [createStore({ getters: { currentTheme: () => 'light', lowGraphicsMode: () => false } })],
      },
    })

    const container = document.getElementById(id)!
    const chart = echarts.getInstanceByDom(container)!
    chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 })

    const tooltip = container.querySelector('br')!.parentElement!
    expect(tooltip.textContent).to.contain(time)
    expect(tooltip.textContent).to.contain(`${name}: ${formatter(42)}`)
    expect(tooltip.querySelector('b')).to.equal(null)
    expect(tooltip.querySelector('span')).not.to.equal(null)
  })

  const cases = [
    { name: 'LineChart', component: LineChart, field: 'myChart', prop: 'data' },
    { name: 'BigNumber', component: BigNumber, field: 'myChart', prop: 'data' },
    { name: 'Gauge', component: Gauge, field: 'myChart', prop: 'data' },
    { name: 'LineChartExtent', component: LineChartExtent, field: 'areaLineChart', prop: 'chartData' },
    { name: 'TreeVisual', component: TreeVisual, field: 'chart', prop: 'data' },
  ]

  for (const { name, component, field, prop } of cases) {
    it(`${name} keeps ${field} unobserved while updating data and disposing on unmount`, async () => {
      const series = {
        xData: ['2026-01-01T00:00:00Z'],
        seriesData: [{ name: 'value', data: [21], areaStyle: { colorFrom: '#00B572', colorTo: '#ffffff' } }],
      }
      const data = reactive<any>(
        name === 'TreeVisual'
          ? { id: 'root', name: 'root', label: 'root', messageCount: 0, subTopicCount: 0, children: [] }
          : name === 'LineChartExtent'
            ? series
            : { value: 21, chartData: series },
      )
      wrapper = shallowMount(component as any, {
        attachTo: document.body,
        props: { id: `chart-instance-${name}`, [prop]: data },
        global: {
          plugins: [createStore({ getters: { currentTheme: () => 'light', lowGraphicsMode: () => false } })],
          mocks: { $t: (key: string) => key },
          stubs: { 'el-icon': true, 'el-icon-data-line': true },
        },
      })
      await wrapper.vm.$nextTick()
      // LineChart debounces its initial draw and data watcher by 100 ms.
      await new Promise((resolve) => setTimeout(resolve, 150))

      const vm = wrapper.vm as any
      const chart = vm[field]
      expect(chart).to.equal(echarts.getInstanceByDom(document.getElementById(vm.id)!))
      expect(isProxy(chart)).to.equal(false)
      expect(isReactive(chart)).to.equal(false)
      expect(vm.$data).not.to.have.own.property(field)
      expect(isProxy(vm[prop])).to.equal(true)

      let disposals = 0
      const dispose = chart.dispose.bind(chart)
      chart.dispose = () => {
        disposals++
        return dispose()
      }

      // Mutate nested data to exercise the existing watchers, rather than calling updateChart directly.
      if (name === 'TreeVisual') data.name = 'updated root'
      else if (name === 'Gauge') data.value = 42
      else if (name === 'LineChartExtent') data.seriesData[0].data.splice(0, 1, 42)
      else data.chartData.seriesData[0].data.splice(0, 1, 42)
      await vm.$nextTick()
      await new Promise((resolve) => setTimeout(resolve, 150))

      const option = chart.getOption()
      if (name === 'TreeVisual') expect(option.series[0].data[0].name).to.equal('updated root')
      else if (name === 'Gauge') expect(option.series[1].data[0].value).to.equal(42)
      else if (name === 'LineChartExtent') expect(option.series[0].data[0]).to.equal(42)
      else expect(option.series[0].data[0][1]).to.equal(42)
      expect(isProxy(chart)).to.equal(false)

      wrapper.unmount()
      wrapper = undefined
      expect(disposals).to.equal(1)
      expect(chart.isDisposed()).to.equal(true)
    })
  }
})

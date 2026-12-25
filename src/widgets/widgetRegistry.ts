import { defineAsyncComponent, type Component } from 'vue'

const GaugeChart = defineAsyncComponent(() => import('@/components/charts/Gauge.vue'))
const BigNumberChart = defineAsyncComponent(() => import('@/components/charts/BigNumber.vue'))
const LineChart = defineAsyncComponent(() => import('@/components/charts/LineChart.vue'))

interface WidgetConfig {
  component: Component
  defaultOptions?: any
}

class WidgetRegistry {
  private widgets = new Map<WidgetType, WidgetConfig>()

  constructor() {
    this.registerDefaults()
  }

  private registerDefaults() {
    this.register('Gauge', {
      component: GaugeChart,
      defaultOptions: {
        min: undefined,
        max: undefined,
        thresholds: [],
        thresholdsType: 'Absolute',
        decimals: 1,
        unit: '',
        color: '#00B572',
      },
    })

    this.register('Big Number', {
      component: BigNumberChart,
      defaultOptions: {
        min: undefined,
        max: undefined,
        thresholds: [],
        thresholdsType: 'Absolute',
        decimals: 1,
        unit: '',
        color: '#00B572',
      },
    })

    this.register('Line', {
      component: LineChart,
      defaultOptions: { smooth: true, area: true, color: '#00B572' },
    })
  }

  register(type: WidgetType, config: WidgetConfig) {
    this.widgets.set(type, config)
  }

  getComponent(type: WidgetType): Component | null {
    return this.widgets.get(type)?.component || null
  }

  getAvailableTypes(): WidgetType[] {
    return Array.from(this.widgets.keys())
  }

  getDefaultOptions(type: WidgetType): any {
    return this.widgets.get(type)?.defaultOptions || {}
  }
}

export const widgetRegistry = new WidgetRegistry()

import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount, VueWrapper } from '@vue/test-utils'
import { Container } from 'typedi'
import DashboardView from '@/views/viewer/dashboard/DashboardView.vue'
import MessageService from '@/database/services/MessageService'
import { globalEventBus } from '@/utils/globalEventBus'

/**
 * A freshly created dashboard uses the last 24 hours, which is a live window: messages arriving after
 * the page was opened must still reach the widgets. Before the fix the default mode was static, so
 * `shouldProcessMessage` dropped every message that arrived after the frozen range end.
 */
describe('Dashboard live values with the default settings', () => {
  const widgets: WidgetModel[] = [
    {
      id: 'line',
      type: 'Line',
      title: 'Temperature',
      topicPattern: 'e2e/j01/+/env',
      valueField: 'temp',
      connectionId: 'connection',
      dashboardId: 'dashboard',
      fallbackValue: 0,
      x: 0,
      y: 0,
      w: 4,
      h: 6,
    },
    {
      id: 'gauge',
      type: 'Gauge',
      title: 'Humidity',
      topicPattern: 'e2e/j01/+/env',
      valueField: 'humidity',
      connectionId: 'connection',
      dashboardId: 'dashboard',
      fallbackValue: 0,
      x: 0,
      y: 6,
      w: 4,
      h: 6,
    },
  ]

  it('updates the Line series and the final Gauge value from incoming messages', async () => {
    const originalGet = Container.get
    Container.get = ((type: unknown) =>
      type === MessageService ? { getMessagesByTopicPattern: async () => [] } : {}) as typeof Container.get
    let wrapper: VueWrapper<any> | undefined
    try {
      wrapper = shallowMount(DashboardView, {
        props: { widgets },
        global: {
          stubs: ['el-tooltip', 'el-icon', 'el-icon-warning'],
          renderStubDefaultSlot: true,
          mocks: { $t: (key: string) => key },
        },
      })
      await new Promise((resolve) => setTimeout(resolve, 0))

      for (const [temp, humidity] of [
        [21, 51],
        [22, 52],
        [23, 53],
        [24, 54],
        [25, 55],
      ]) {
        globalEventBus.emit(
          'packetReceive',
          {
            cmd: 'publish',
            topic: 'e2e/j01/line1/env',
            payload: Buffer.from(JSON.stringify({ temp, humidity })),
            qos: 1,
            retain: false,
          },
          { id: 'connection' },
        )
      }

      await new Promise((resolve) => setTimeout(resolve, 1100))
      await wrapper.vm.$nextTick()

      const data = new Map<string, any>(
        wrapper
          .findAllComponents({ name: 'WidgetRenderer' })
          .map((renderer) => [renderer.props('widget').id as string, renderer.props('data')]),
      )
      expect(data.get('line').chartData.seriesData[0].data).to.deep.equal([21, 22, 23, 24, 25])
      expect(data.get('gauge').value).to.equal(55)
    } finally {
      wrapper?.unmount()
      Container.get = originalGet
    }
  })

  it('skips live packet processing while hidden and reloads history on visibility restore', async () => {
    const originalGet = Container.get
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
    let hidden = true
    let historyCalls = 0
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Container.get = ((type: unknown) =>
      type === MessageService
        ? {
            getMessagesByTopicPattern: async () => {
              historyCalls++
              return []
            },
          }
        : {}) as typeof Container.get
    let wrapper: VueWrapper<any> | undefined
    try {
      wrapper = shallowMount(DashboardView, {
        props: { widgets },
        global: {
          stubs: ['el-tooltip', 'el-icon', 'el-icon-warning'],
          renderStubDefaultSlot: true,
          mocks: { $t: (key: string) => key },
        },
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      const initialCalls = historyCalls

      // Unrelated topic while hidden must not schedule a history reload.
      globalEventBus.emit(
        'packetReceive',
        {
          cmd: 'publish',
          topic: 'other/unrelated/topic',
          payload: Buffer.from('123'),
          qos: 1,
          retain: false,
        },
        { id: 'other-connection' },
      )
      expect((wrapper.vm as any).reloadOnVisible).to.equal(false)

      globalEventBus.emit(
        'packetReceive',
        {
          cmd: 'publish',
          topic: 'e2e/j01/line1/env',
          payload: Buffer.from(JSON.stringify({ temp: 99, humidity: 88 })),
          qos: 1,
          retain: false,
        },
        { id: 'connection' },
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect((wrapper.vm as any).reloadOnVisible).to.equal(true)
      expect((wrapper.vm as any).widgetDataStore).to.deep.equal({})

      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect((wrapper.vm as any).reloadOnVisible).to.equal(false)
      expect(historyCalls).to.be.greaterThan(initialCalls)
    } finally {
      wrapper?.unmount()
      Container.get = originalGet
      if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden)
      else Reflect.deleteProperty(document, 'hidden')
    }
  })
})

import '../mocks/browserStorage'
import { expect } from 'chai'
import { Container } from 'typedi'
import TrafficMonitor from '@/views/viewer/TrafficMonitor.vue'
import MessageService from '@/database/services/MessageService'
import { globalEventBus } from '@/utils/globalEventBus'
import { getTodayTimeRange } from '@/utils/time'

const options = TrafficMonitor as any

describe('TrafficMonitor hidden replay and persistence', () => {
  const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
  const originalGet = Container.get
  let hidden = false
  let pushedCount = 0

  beforeEach(() => {
    hidden = false
    pushedCount = 0
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Container.get = ((type: unknown) =>
      type === MessageService
        ? {
            getMessagesByTopicPattern: async () => [],
            pushMsgsToConnection: async () => {
              pushedCount++
            },
          }
        : {}) as typeof Container.get
  })

  afterEach(() => {
    Container.get = originalGet
    if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden)
    else Reflect.deleteProperty(document, 'hidden')
  })

  const createContext = () => {
    const ratePoints: MetricsModel[] = []
    const bytePoints: MetricsModel[] = []
    const ctx: any = {
      selectedConnectionId: 'conn-1',
      receivedBytesLastTime: '',
      receivedBytes: 0,
      sentBytes: 0,
      receivedRateLastTime: '',
      receivedRate: 0,
      sentRate: 0,
      subscription: null,
      messageQueue: null,
      pendingHiddenMetrics: [],
      timeRange: ['2026-01-01 00:00:00', '2026-01-02 00:00:00'],
      $log: { isDebugEnabled: () => false, debug: () => {}, error: () => {} },
      $nextTick: (cb: () => void) => cb(),
      $refs: {
        trafficStatsRate: { appendPoints: (pts: MetricsModel[]) => ratePoints.push(...pts), resetChart: () => {} },
        trafficStatsBytes: { appendPoints: (pts: MetricsModel[]) => bytePoints.push(...pts), resetChart: () => {} },
      },
      ...options.methods,
    }
    // Vue binds component methods on instantiation; mirror that for event listeners.
    ctx.handlePacketReceive = options.methods.handlePacketReceive.bind(ctx)
    ctx.handleVisibilityChange = options.methods.handleVisibilityChange.bind(ctx)
    return { ctx, ratePoints, bytePoints }
  }

  it('replays distinct sequential points on visibility restore and clears pending metrics on reset', () => {
    const { ctx, ratePoints, bytePoints } = createContext()
    hidden = true

    const makeMsg = (topic: string, payload: string, createAt: string) => ({
      id: `${topic}-${createAt}`,
      connectionId: 'conn-1',
      topic,
      payload,
      createAt,
      out: false,
      qos: 1 as QoS,
      retain: false,
    })

    ctx.handleMetricsUpdate([
      makeMsg('$SYS/brokers/emqx@127.0.0.1/metrics/bytes/received', '100', '2026-01-01 00:00:00'),
      makeMsg('$SYS/brokers/emqx@127.0.0.1/metrics/bytes/sent', '50', '2026-01-01 00:00:00'),
      makeMsg('$SYS/brokers/emqx@127.0.0.1/metrics/bytes/received', '200', '2026-01-01 00:00:02'),
      makeMsg('$SYS/brokers/emqx@127.0.0.1/metrics/bytes/sent', '90', '2026-01-01 00:00:02'),
      makeMsg('$SYS/brokers/emqx@127.0.0.1/metrics/bytes/received', '350', '2026-01-01 00:00:04'),
      makeMsg('$SYS/brokers/emqx@127.0.0.1/metrics/bytes/sent', '150', '2026-01-01 00:00:04'),
    ])

    expect(ctx.pendingHiddenMetrics).to.have.lengthOf(3)
    expect(bytePoints).to.have.lengthOf(0)
    expect(ratePoints).to.have.lengthOf(0)

    hidden = false
    ctx.handleVisibilityChange()

    expect(ctx.pendingHiddenMetrics).to.have.lengthOf(0)
    expect(bytePoints.map((p) => p.received)).to.deep.equal([100, 200, 350])
    expect(bytePoints.map((p) => p.sent)).to.deep.equal([50, 90, 150])
    expect(ratePoints.map((p) => p.received)).to.deep.equal([50, 75])
    expect(ratePoints.map((p) => p.sent)).to.deep.equal([20, 30])

    hidden = true
    ctx.handleMetricsUpdate([
      makeMsg('$SYS/brokers/emqx@127.0.0.1/metrics/bytes/received', '400', '2026-01-01 00:00:06'),
    ])
    expect(ctx.pendingHiddenMetrics).to.have.lengthOf(1)
    ctx.resetTrafficStats()
    expect(ctx.pendingHiddenMetrics).to.deep.equal([])
  })

  it('does not persist $SYS/brokers/ messages to the database', async () => {
    const { ctx } = createContext()
    const runHook = async (hook: any) => {
      const hooks = Array.isArray(hook) ? hook : hook ? [hook] : []
      for (const fn of hooks) await fn.call(ctx)
    }
    try {
      await runHook(options.created)
      globalEventBus.emit(
        'packetReceive',
        {
          cmd: 'publish',
          topic: '$SYS/brokers/emqx@127.0.0.1/metrics/bytes/received',
          payload: Buffer.from('123'),
          qos: 1,
          retain: false,
        },
        { id: 'conn-1' },
      )
      await new Promise((resolve) => setTimeout(resolve, 1100))
      expect(pushedCount).to.equal(0)
    } finally {
      await runHook(options.beforeUnmount)
    }
  })

  it('defaults and resets timeRange to today 00:00:00:000 through 23:59:59:999', () => {
    const expected = getTodayTimeRange()
    expect(options.data().timeRange).to.deep.equal(expected)

    const { ctx } = createContext()
    ctx.timeRange = ['2026-01-01 00:00:00:000', '2026-01-02 23:59:59:999']
    ctx.handleTimeRangeChange(null)
    expect(ctx.timeRange).to.deep.equal(expected)
  })
})

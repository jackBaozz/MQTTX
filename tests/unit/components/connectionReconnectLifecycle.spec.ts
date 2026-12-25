import '../mocks/browserStorage'
import { expect } from 'chai'
import { createApp, nextTick, reactive } from 'vue'
import { Duplex } from 'stream'
import mqtt, { IConnackPacket, MqttClient } from 'mqtt'
import { generate } from 'mqtt-packet'
import { Container } from 'typedi'
import ConnectionService from '@/database/services/ConnectionService'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import app from '@/store/modules/app'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { forceCloseClient, getClientLifecycle } from '@/utils/connectionLifecycle'

const options = ConnectionsDetail as any
const methods = options.methods

const internals = (client: MqttClient) =>
  client as MqttClient & { reconnectTimer: ReturnType<typeof setInterval> | null }

function createMemorySession(clientId: string, reconnectPeriod = 4000) {
  let stream: Duplex
  const client = new MqttClient(
    () => {
      stream = new Duplex({
        read() {},
        write(_chunk, _encoding, callback) {
          callback()
        },
      })
      return stream
    },
    { clientId, protocolVersion: 5, keepalive: 0, reconnectPeriod },
  )
  return {
    client,
    getStream: () => stream,
    async connect(packet?: Partial<IConnackPacket>) {
      const connected = new Promise<void>((resolve) => client.once('connect', () => resolve()))
      stream.push(
        generate(
          {
            cmd: 'connack',
            sessionPresent: false,
            reasonCode: 0,
            ...packet,
          } as IConnackPacket,
          { protocolVersion: 5 },
        ),
      )
      await connected
      await nextTick()
    },
    async close() {
      const closed = new Promise<void>((resolve) => client.once('close', () => resolve()))
      stream.destroy()
      await closed
      await nextTick()
    },
    cleanup() {
      forceCloseClient(client)
    },
  }
}

function createViewContext(
  state: App,
  record: ConnectionModel,
  overrides: {
    maxReconnectTimes?: number
    notifies?: string[]
    warns?: string[]
    infos?: string[]
    errors?: string[]
  } = {},
) {
  const notifies = overrides.notifies ?? []
  const warns = overrides.warns ?? []
  const infos = overrides.infos ?? []
  const errors = overrides.errors ?? []
  const maxReconnectTimes = overrides.maxReconnectTimes ?? 2

  const host = document.createElement('div')
  const appInstance = createApp({
    data: () => ({
      clientReference: Object.freeze({ client: { connected: false, options: {} } as Partial<MqttClient> }),
      activeConnection: state.activeConnection,
      curConnectionId: record.id || '',
      record,
      connectLoading: false,
      disconnectLoding: false,
      disconnectTimer: null,
      isPageDestroyed: false,
      reTryConnectTimes: 0,
      maxReconnectTimes,
      showClientInfo: false,
      clientInfoVisibles: {},
      connectionView: null,
      messageScroll: undefined,
      topbarResizeObserver: undefined,
      setMessageListHeightFrame: null,
      unreadFlushTimer: null,
    }),
    computed: {
      client: options.computed.client,
      clientConnected: options.computed.clientConnected,
    },
    methods: {
      ...Object.fromEntries(
        [
          'connect',
          'getConnectionValue',
          'setClientsMessageListener',
          'onConnect',
          'onError',
          'onReConnect',
          'onDisconnect',
          'onOffline',
          'onClose',
          'forceCloseTheConnection',
          'forceStopToReconnect',
          'resetPendingState',
          'cancel',
          'deleteConnection',
        ].map((name) => [name, methods[name]]),
      ),
      changeActiveConnection: (payload: Client) => app.mutations.CHANGE_ACTIVE_CONNECTION(state, payload),
      removeActiveConnection: ({ id }: { id: string }) => app.mutations.REMOVE_ACTIVE_CONNECTION(state, id),
      onMessageArrived() {},
      onPacketSent() {},
      onPacketReceived() {},
      notifyMsgWithAgent: (msg: string) => notifies.push(msg),
      stopTimedSend() {},
      setShowClientInfo() {},
      onAgentDataChanged() {},
      setMessageListHeight() {},
      handleVisibilityChange() {},
    },
    render: () => null,
  })
  appInstance.config.globalProperties.$store = { getters: { maxReconnectTimes } } as any
  appInstance.config.globalProperties.$log = {
    info: (line: string) => infos.push(line),
    warn: (line: string) => warns.push(line),
    error: (line: string) => errors.push(line),
  } as any
  appInstance.config.globalProperties.$tc = ((key: string) => key) as any
  appInstance.config.globalProperties.$t = ((key: string) => key) as any
  appInstance.config.globalProperties.$notify = (({ title }: { title: string }) => {
    notifies.push(title)
    return { close: () => {} }
  }) as any
  appInstance.config.globalProperties.$message = { success() {}, warning() {} } as any
  const vm = appInstance.mount(host) as any

  const destroyPage = () => {
    const hook = options.beforeUnmount
    const hooks: Array<() => void> = Array.isArray(hook) ? hook : hook ? [hook] : []
    hooks.forEach((fn) => fn.call(vm))
    appInstance.unmount()
  }

  return { vm, notifies, warns, infos, errors, destroyPage }
}

describe('MQTT client reconnect and lifecycle isolation', () => {
  const originalConnect = mqtt.connect
  const originalGet = Container.get
  const sessions: Array<ReturnType<typeof createMemorySession>> = []

  const track = (clientId: string, reconnectPeriod = 4000) => {
    const session = createMemorySession(clientId, reconnectPeriod)
    sessions.push(session)
    return session
  }

  afterEach(() => {
    while (sessions.length) {
      sessions.pop()?.cleanup()
    }
    mqtt.connect = originalConnect
    Container.get = originalGet
  })

  it('stops a background retrying client when maxReconnectTimes is exceeded while viewing a disconnected connection', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Broker A', host: 'a.invalid', reconnect: true }
    const recordB = { ...getDefaultRecord(), id: 'B', name: 'Broker B', host: 'b.invalid', reconnect: true }
    const sessionA = track('bg-over-limit-a')
    mqtt.connect = (() => sessionA.client) as typeof mqtt.connect

    const { vm, notifies, destroyPage } = createViewContext(state, recordA, { maxReconnectTimes: 2 })
    try {
      await vm.connect()
      await sessionA.connect()
      notifies.length = 0

      // Switch to disconnected connection B (placeholder client with no .end)
      vm.curConnectionId = 'B'
      vm.record = recordB
      vm.getConnectionValue('B')
      expect(vm.client.end).to.equal(undefined)
      expect(vm.connectLoading).to.equal(false)

      await sessionA.close()
      sessionA.client.reconnect()
      sessionA.client.reconnect()
      expect(notifies).to.deep.equal([])
      expect(vm.connectLoading).to.equal(false)
      expect(sessionA.client.disconnecting).to.equal(false)

      // Third retry exceeds maxReconnectTimes (2) -> stops A cleanly
      sessionA.client.reconnect()
      expect(sessionA.client.disconnecting).to.equal(true)
      expect(sessionA.client.reconnecting).to.equal(false)
      expect(internals(sessionA.client).reconnectTimer).to.equal(null)
      expect(notifies).to.deep.equal([])
      expect(vm.connectLoading).to.equal(false)
    } finally {
      destroyPage()
    }
  })

  it('stops only the failing background client without killing another connected connection', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Broker A', host: 'a.invalid', reconnect: true }
    const recordC = { ...getDefaultRecord(), id: 'C', name: 'Broker C', host: 'c.invalid', reconnect: true }
    const sessionA = track('bg-kill-guard-a')
    const sessionC = track('bg-kill-guard-c')

    const { vm, notifies, destroyPage } = createViewContext(state, recordA, { maxReconnectTimes: 1 })
    try {
      mqtt.connect = (() => sessionA.client) as typeof mqtt.connect
      await vm.connect()
      await sessionA.connect()

      vm.curConnectionId = 'C'
      vm.record = recordC
      vm.getConnectionValue('C')
      mqtt.connect = (() => sessionC.client) as typeof mqtt.connect
      await vm.connect()
      await sessionC.connect()
      notifies.length = 0

      await sessionA.close()
      sessionA.client.reconnect()
      sessionA.client.reconnect()

      expect(sessionA.client.disconnecting).to.equal(true)
      expect(sessionA.client.reconnecting).to.equal(false)
      expect(internals(sessionA.client).reconnectTimer).to.equal(null)
      expect(sessionC.client.connected).to.equal(true)
      expect(sessionC.client.disconnecting).to.equal(false)
      expect(vm.clientConnected).to.equal(true)
      expect(notifies).to.deep.equal([])
    } finally {
      destroyPage()
    }
  })

  it('forceStopToReconnect closes a client still in its initial connect handshake', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Pending A', host: 'a.invalid', reconnect: true }
    const sessionA = track('initial-handshake-a')
    mqtt.connect = (() => sessionA.client) as typeof mqtt.connect

    const { vm, destroyPage } = createViewContext(state, recordA)
    try {
      await vm.connect()
      expect(sessionA.client.connected).to.equal(false)
      expect(sessionA.client.reconnecting).to.equal(undefined)
      expect(vm.connectLoading).to.equal(true)

      vm.forceStopToReconnect()

      expect(sessionA.client.disconnecting).to.equal(true)
      expect(sessionA.client.reconnecting).to.equal(false)
      expect(internals(sessionA.client).reconnectTimer).to.equal(null)
      expect(vm.connectLoading).to.equal(false)
    } finally {
      destroyPage()
    }
  })

  it('suppresses reconnect toasts on a destroyed page and rebinds listeners when returning to the connection page', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Broker A', host: 'a.invalid', reconnect: true }
    const recordB = { ...getDefaultRecord(), id: 'B', name: 'Broker B', host: 'b.invalid', reconnect: true }
    const sessionA = track('rebind-a')
    mqtt.connect = (() => sessionA.client) as typeof mqtt.connect

    const page1 = createViewContext(state, recordA, { maxReconnectTimes: 2 })
    await page1.vm.connect()
    await sessionA.connect()
    page1.notifies.length = 0

    // Navigating away destroys vm1 while A is connected
    page1.destroyPage()
    expect(sessionA.client.connected).to.equal(true)

    // Link drops while away; vm1 must NOT pop a toast
    await sessionA.close()
    sessionA.client.reconnect()
    expect(page1.notifies).to.deep.equal([])
    expect(sessionA.client.reconnecting).to.equal(true)

    // Returning to A mounts vm2, rebinds A's listeners, and syncs connectLoading
    const page2 = createViewContext(state, recordA, { maxReconnectTimes: 2 })
    const initialReconnectCount = sessionA.client.listenerCount('reconnect')
    page2.vm.getConnectionValue('A')
    expect(sessionA.client.listenerCount('reconnect')).to.equal(initialReconnectCount)
    expect(page2.vm.connectLoading).to.equal(true)

    // Second retry fires ONLY on vm2 (once), never on vm1
    sessionA.client.reconnect()
    expect(page1.notifies).to.deep.equal([])
    expect(page2.notifies).to.deep.equal(['connections.reconnect'])

    // Cancelling from vm2 stops A cleanly
    page2.vm.cancel()
    expect(sessionA.client.disconnecting).to.equal(true)
    expect(sessionA.client.reconnecting).to.equal(false)
    expect(internals(sessionA.client).reconnectTimer).to.equal(null)
    expect(page2.vm.connectLoading).to.equal(false)
    page2.destroyPage()

    // Also verify mounting vm3 on disconnected B while A is still active rebinds A via created()
    const sessionA2 = track('rebind-a2')
    mqtt.connect = (() => sessionA2.client) as typeof mqtt.connect
    const page3Source = createViewContext(state, recordA, { maxReconnectTimes: 1 })
    await page3Source.vm.connect()
    await sessionA2.connect()
    page3Source.notifies.length = 0
    page3Source.destroyPage()

    const pageOnB = createViewContext(state, recordB, { maxReconnectTimes: 1 })
    pageOnB.vm.getConnectionValue('B')
    if (
      Object.keys(pageOnB.vm.activeConnection).length > 0 &&
      !pageOnB.vm.activeConnection[pageOnB.vm.curConnectionId]
    ) {
      pageOnB.vm.setClientsMessageListener()
    }
    await sessionA2.close()
    sessionA2.client.reconnect()
    sessionA2.client.reconnect()
    expect(page3Source.notifies).to.deep.equal([])
    expect(pageOnB.notifies).to.deep.equal([])
    expect(sessionA2.client.disconnecting).to.equal(true)
    pageOnB.destroyPage()
  })

  it('closes an existing non-connected or retrying client before creating a new one in connect()', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Broker A', host: 'a.invalid', reconnect: true }
    const first = track('replace-first')
    const second = track('replace-second')
    const { vm, destroyPage } = createViewContext(state, recordA)
    try {
      mqtt.connect = (() => first.client) as typeof mqtt.connect
      await vm.connect()
      await first.close()
      // Pretend loading flag was cleared while first is still retrying in background
      vm.connectLoading = false
      expect(first.client.reconnecting).to.equal(true)

      mqtt.connect = (() => second.client) as typeof mqtt.connect
      await vm.connect()

      expect(first.client.disconnecting).to.equal(true)
      expect(first.client.reconnecting).to.equal(false)
      expect(internals(first.client).reconnectTimer).to.equal(null)
      expect(vm.client).to.equal(second.client)
      expect(vm.connectLoading).to.equal(true)
    } finally {
      destroyPage()
    }
  })

  it('keeps connectLoading true across onClose while the current client is still reconnecting', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Broker A', host: 'a.invalid', reconnect: true }
    const sessionA = track('close-while-retrying')
    mqtt.connect = (() => sessionA.client) as typeof mqtt.connect
    const { vm, destroyPage } = createViewContext(state, recordA)
    try {
      await vm.connect()
      await sessionA.close()

      expect(sessionA.client.reconnecting).to.equal(true)
      expect(vm.connectLoading).to.equal(true)

      vm.cancel()
      expect(vm.connectLoading).to.equal(false)
    } finally {
      destroyPage()
    }
  })

  it('stops a live or reconnecting client and clears its listeners when deleting the connection', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Broker A', host: 'a.invalid', reconnect: true }
    const sessionA = track('delete-retrying')
    mqtt.connect = (() => sessionA.client) as typeof mqtt.connect
    ;(Container as any).get = (type: any) =>
      type === ConnectionService ? { delete: async () => recordA } : { deleteTopicNodesForConnection: async () => {} }

    const { vm, destroyPage } = createViewContext(state, recordA)
    try {
      await vm.connect()
      await sessionA.connect()
      await sessionA.close()
      expect(sessionA.client.reconnecting).to.equal(true)

      await vm.deleteConnection(recordA)

      expect(sessionA.client.disconnecting).to.equal(true)
      expect(sessionA.client.reconnecting).to.equal(false)
      expect(internals(sessionA.client).reconnectTimer).to.equal(null)
      expect(state.activeConnection).not.to.have.property('A')
      expect(vm.connectLoading).to.equal(false)
      expect(vm.reTryConnectTimes).to.equal(0)
    } finally {
      destroyPage()
    }
  })

  it('resets per-client retryTimes after a successful reconnect', async () => {
    const state = reactive({ ...app.state, activeConnection: {} } as App)
    const recordA = { ...getDefaultRecord(), id: 'A', name: 'Broker A', host: 'a.invalid', reconnect: true }
    const sessionA = track('reset-retry-after-connect')
    mqtt.connect = (() => sessionA.client) as typeof mqtt.connect

    const { vm, notifies, destroyPage } = createViewContext(state, recordA, { maxReconnectTimes: 2 })
    try {
      await vm.connect()
      await sessionA.connect()
      notifies.length = 0

      // First drop: consume both retry attempts
      await sessionA.close()
      sessionA.client.reconnect()
      sessionA.client.reconnect()
      expect(getClientLifecycle(sessionA.client)?.retryTimes).to.equal(2)

      // Reconnect succeeds -> retry budget resets to 0
      await sessionA.connect()
      expect(getClientLifecycle(sessionA.client)?.retryTimes).to.equal(0)
      expect(vm.reTryConnectTimes).to.equal(0)

      // Second drop gets a full budget again (not immediately killed)
      notifies.length = 0
      await sessionA.close()
      sessionA.client.reconnect()
      expect(sessionA.client.disconnecting).to.equal(false)
      expect(getClientLifecycle(sessionA.client)?.retryTimes).to.equal(1)
      expect(notifies).to.deep.equal(['connections.reconnect'])
    } finally {
      destroyPage()
    }
  })
})

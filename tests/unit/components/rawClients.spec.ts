import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import { EventEmitter } from 'events'
import app from '@/store/modules/app'
import type { TauriEvent, TauriGlobal } from '@/platform/tauri'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { Container } from 'typedi'
import ConnectionSelect from '@/components/ConnectionSelect.vue'
import ConnectionsList from '@/views/connections/ConnectionsList.vue'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'

const client = () => Object.assign(new EventEmitter(), { connected: false, socket: { bytes: 0 } })

describe('raw active MQTT clients', () => {
  it('keeps the live client mutable and unobserved while its handle and status stay reactive', async () => {
    const state = Vue.observable({ ...app.state, activeConnection: {} } as App)
    const first = client()
    const change = (value: any, connected = value.connected) =>
      app.mutations.CHANGE_ACTIVE_CONNECTION(state, { id: 'a', client: value, connected })
    change(first)
    const connection = state.activeConnection.a
    const subscriptions: SubscriptionModel[] = []
    Vue.set(connection, 'subscriptions', subscriptions)
    const vm = new Vue({
      computed: {
        liveClient: () => state.activeConnection.a.client,
        online: () => state.activeConnection.a?.connected === true,
      },
    }) as Vue & { liveClient: unknown; online: boolean }
    try {
      expect(vm.liveClient).to.equal(first)
      expect(vm.online).to.equal(false)
      expect(first).not.to.have.property('__ob__')
      expect(first.socket).not.to.have.property('__ob__')
      expect(Object.isFrozen(first)).to.equal(false)
      first.socket.bytes++
      first.connected = true
      change(first, true)
      await Vue.nextTick()
      expect(vm.online).to.equal(true)
      const replacement = client()
      change(replacement)
      expect(vm.liveClient).to.equal(replacement)
      expect(vm.online).to.equal(false)
      expect(state.activeConnection.a).to.equal(connection)
      expect(state.activeConnection.a.subscriptions).to.equal(subscriptions)
      expect(replacement).not.to.have.property('__ob__')
      expect(replacement.socket).not.to.have.property('__ob__')
    } finally {
      vm.$destroy()
    }
  })
})

describe('pending and established client lifecycle', () => {
  const options = (ConnectionsDetail as any).options
  const originalGet = Container.get
  const globalAny = globalThis as unknown as { window?: { __TAURI__?: TauriGlobal } }
  let originalWindow: any
  let listeners: Map<string, Array<(event: TauriEvent<unknown>) => void>>
  let state: App
  let fake: any
  let context: any
  let routes: unknown[]
  let errors: string[]
  let deleted: string[]
  let topicsDeleted: string[]

  const emitTauri = (eventName: string, payload: unknown) => {
    for (const cb of (listeners.get(eventName) ?? []).slice()) {
      cb({ event: eventName, payload })
    }
  }

  beforeEach(() => {
    originalWindow = globalAny.window
    listeners = new Map()
    globalAny.window = {
      ...(originalWindow || {}),
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args?: Record<string, any>) => {
            if (cmd === 'db_call' && args) {
              if (args.service === 'connectionService' && args.method === 'delete') {
                return connectionService.delete(args.args[0])
              }
              if (args.service === 'topicNodeService' && args.method === 'deleteTopicNodesForConnection') {
                return topicNodeService.deleteTopicNodesForConnection(args.args[0])
              }
            }
            return undefined as any
          },
        },
        event: {
          listen: async <T = unknown>(eventName: string, cb: (event: TauriEvent<T>) => void) => {
            const list = listeners.get(eventName) ?? []
            list.push(cb as (event: TauriEvent<unknown>) => void)
            listeners.set(eventName, list)
            return () => {
              const current = listeners.get(eventName)
              if (!current) return
              listeners.set(
                eventName,
                current.filter((item) => item !== cb),
              )
            }
          },
        },
      },
    }
    state = Vue.observable({ ...app.state, activeConnection: {} } as App)
    routes = []
    errors = []
    deleted = []
    topicsDeleted = []
    fake = undefined
    const record = { ...getDefaultRecord(), id: 'a', host: 'unreachable.invalid' }
    const connectionService = {
      getAll: async () => [record],
      delete: async (id: string) => {
        deleted.push(id)
        return record
      },
    }
    const topicNodeService = { deleteTopicNodesForConnection: async (id: string) => topicsDeleted.push(id) }
    ;(Container as any).get = (type: any) =>
      type.name === 'ConnectionService' ? connectionService : type.name === 'TopicNodeService' ? topicNodeService : {}
    context = new Vue({
      data: () => ({
        clientReference: Object.freeze({ client: { connected: false, options: {} } }),
        activeConnection: state.activeConnection,
        curConnectionId: 'a',
        record,
        connectLoading: false,
        disconnectLoding: false,
        reTryConnectTimes: 0,
        maxReconnectTimes: 10,
        showClientInfo: false,
      }),
      computed: { client: options.computed.client, clientConnected: options.computed.clientConnected },
      methods: {
        ...Object.fromEntries(
          [
            'connect',
            'onConnect',
            'onError',
            'onReConnect',
            'onDisconnect',
            'onOffline',
            'onClose',
            'onMessageArrived',
            'forceCloseTheConnection',
            'cancel',
            'disconnect',
            'deleteConnection',
            'handleEdit',
          ].map((name) => [name, options.methods[name]]),
        ),
        changeActiveConnection: (payload: Client) => app.mutations.CHANGE_ACTIVE_CONNECTION(state, payload),
        removeActiveConnection: ({ id }: { id: string }) => app.mutations.REMOVE_ACTIVE_CONNECTION(state, id),
        stopTimedSend() {},
        setShowClientInfo() {},
        onPacketSent() {},
        onPacketReceived() {},
      },
    })
    context.$log = { info() {}, warn() {}, error() {} }
    context.$tc = (key: string) => key
    context.$notify = ({ title }: { title: string }) => {
      errors.push(title)
    }
    context.$message = { success() {}, warning() {} }
    const router = {
      currentRoute: { query: {}, params: { id: 'a' }, path: '/recent_connections/a' },
      push: async (route: unknown) => {
        routes.push(route)
      },
    }
    Object.defineProperty(context, '$router', { value: router })
  })

  afterEach(async () => {
    if (fake) {
      tearDownMessagePipeline(fake)
      fake.removeAllListeners()
      await fake.forceClose?.()
    }
    context.$destroy()
    globalAny.window = originalWindow
    Container.get = originalGet
  })

  const establish = async () => {
    await context.connect()
    fake = context.client
    expect(state.activeConnection).not.to.have.property('a')
    emitTauri('mqtt:connect', { connectionId: 'a', connack: { properties: {} } })
    expect(state.activeConnection.a.client).to.equal(fake)
    expect(context.clientConnected).to.equal(true)
  }

  it('keeps a pending client available to cancel without creating an active entry', async () => {
    await context.connect()
    fake = context.client
    expect(state.activeConnection).not.to.have.property('a')
    expect(context.client).to.equal(fake)
    expect(fake).not.to.have.property('__ob__')
    context.cancel()
    expect(fake.disconnecting).to.equal(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.disconnecting).to.equal(false)
    expect(context.connectLoading).to.equal(false)
    expect(context.clientConnected).to.equal(false)
    expect(state.activeConnection).not.to.have.property('a')
  })

  it('shows a failed connection as disconnected and allows editing/deletion', async () => {
    await context.connect()
    fake = context.client
    emitTauri('mqtt:error', { connectionId: 'a', message: 'connect ECONNREFUSED unreachable.invalid' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(context.connectLoading).to.equal(false)
    expect(context.clientConnected).to.equal(false)
    expect(state.activeConnection).not.to.have.property('a')
    expect(errors[0]).to.include('ECONNREFUSED')
    expect(
      (ConnectionSelect as any).options.methods.getConnectionStatus.call(
        { activeConnection: state.activeConnection },
        'a',
      ),
    ).to.equal(false)
    expect(
      (ConnectionsList as any).options.methods.getDisabledStatus.call({
        activeConnection: state.activeConnection,
        selectedConnection: context.record,
      }),
    ).to.equal(false)
    context.handleEdit('a')
    expect(routes).to.deep.equal([{ path: '/recent_connections/a', query: { oper: 'edit' } }])
    await context.deleteConnection(context.record)
    expect(deleted).to.deep.equal(['a'])
    expect(topicsDeleted).to.deep.equal(['a'])
  })

  it('updates only established entries on close/offline/reconnect and keeps disconnected entries as before', async () => {
    await establish()
    const entry = state.activeConnection.a
    for (const event of ['close', 'connect', 'offline', 'connect', 'reconnect']) {
      emitTauri(`mqtt:${event}`, { connectionId: 'a', connack: { properties: {} }, willReconnect: true })
      expect(context.clientConnected).to.equal(event === 'connect')
      expect(state.activeConnection.a).to.equal(entry)
    }
    emitTauri('mqtt:connect', { connectionId: 'a', connack: { properties: {} } })
    context.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.connected).to.equal(false)
    expect(context.clientConnected).to.equal(false)
    expect(state.activeConnection.a).to.equal(entry)
  })
})

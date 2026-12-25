import '../mocks/browserStorage'
import { expect } from 'chai'
import { computed, effectScope, markRaw, nextTick, reactive, toRaw, watch } from 'vue'
import mqtt, { MqttClient, IConnackPacket } from 'mqtt'
import { generate } from 'mqtt-packet'
import { Duplex } from 'stream'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import app from '@/store/modules/app'
import { getDefaultRecord } from '@/utils/mqttUtils'

const options = ConnectionsDetail as any
const getResponseInformation = (ctx: any): string => options.computed.responseInformation.call(ctx)

function connack(responseInformation?: string): IConnackPacket {
  return {
    cmd: 'connack',
    sessionPresent: false,
    reasonCode: 0,
    properties: responseInformation === undefined ? undefined : { responseInformation },
  }
}

function createMemoryClient() {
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
    { clientId: 'response-info-unit-test', protocolVersion: 5, keepalive: 0, reconnectPeriod: 0 },
  )
  return {
    client,
    async connect(responseInformation?: string) {
      const connected = new Promise<void>((resolve) => client.once('connect', () => resolve()))
      stream.push(generate(connack(responseInformation), { protocolVersion: 5 }))
      await connected
      await nextTick()
    },
    async close() {
      const closed = new Promise<void>((resolve) => client.once('close', () => resolve()))
      stream.destroy()
      await closed
      await nextTick()
    },
    end() {
      return new Promise<void>((resolve) => client.end(true, {}, () => resolve()))
    },
  }
}

function createContext(client: Partial<MqttClient> = { connected: true }) {
  const state = reactive({ ...app.state, activeConnection: {} } as App)
  const holder = reactive({ value: Object.freeze({ client: markRaw(client as object) as Partial<MqttClient> }) })
  const ctx: any = reactive({
    record: { ...getDefaultRecord(), mqttVersion: '5.0' },
    curConnectionId: 'A',
    activeConnection: state.activeConnection,
    connectLoading: true,
    changeActiveConnection(payload: Client) {
      app.mutations.CHANGE_ACTIVE_CONNECTION(state, payload)
    },
    $notify: () => {},
    $tc: (key: string) => key,
    setShowClientInfo: () => {},
    $emit: () => {},
    $log: { info: () => {} },
  })
  Object.defineProperty(ctx, 'client', {
    get: () => holder.value.client,
    set: (next: Partial<MqttClient>) => {
      holder.value = Object.freeze({ client: markRaw(next as object) as Partial<MqttClient> })
    },
  })
  return ctx
}

function onConnect(context: ReturnType<typeof createContext>, packet: IConnackPacket) {
  options.methods.onConnect.call(context, packet, {
    id: context.curConnectionId,
    client: context.client,
    mqttVersion: context.record.mqttVersion,
  })
}

describe('Desktop CONNACK response information', () => {
  it('uses the existing connect callback and updates reactively through disconnects and reconnects', async () => {
    const session = createMemoryClient()
    const context = createContext(session.client)
    const scope = effectScope()
    const displayedValues: string[] = []
    const responseInformation = scope.run(() => {
      const value = computed(() => getResponseInformation(context))
      watch(value, (next) => displayedValues.push(next))
      return value
    })!
    session.client.on('connect', (packet) => onConnect(context, packet))
    session.client.on('close', () =>
      context.changeActiveConnection({ id: 'A', client: session.client, connected: false }),
    )
    const connectListenerCount = session.client.listenerCount('connect')
    const closeListenerCount = session.client.listenerCount('close')
    try {
      expect(responseInformation.value).to.equal('')
      await session.connect('responses/first')
      expect(responseInformation.value).to.equal('responses/first')
      await session.close()
      expect(responseInformation.value).to.equal('')
      session.client.reconnect()
      await session.connect('responses/reconnected')
      expect(responseInformation.value).to.equal('responses/reconnected')
      await session.close()
      session.client.reconnect()
      await session.connect()
      expect(responseInformation.value).to.equal('')
      expect(context.activeConnection.A.responseInformation).to.equal('')
      expect(displayedValues).to.deep.equal(['responses/first', '', 'responses/reconnected', ''])
      expect(session.client.listenerCount('connect')).to.equal(connectListenerCount)
      expect(session.client.listenerCount('close')).to.equal(closeListenerCount)
    } finally {
      scope.stop()
      await session.end()
    }
  })

  it('ignores response information on MQTT 3 connections and disconnected clients', () => {
    const context = createContext()
    context.record.mqttVersion = '3.1.1'
    onConnect(context, connack('unexpected'))
    expect(context.activeConnection.A.responseInformation).to.equal('')
    expect(getResponseInformation(context)).to.equal('')
    context.record.mqttVersion = '5.0'
    onConnect(context, connack('responses/A'))
    expect(getResponseInformation(context)).to.equal('responses/A')
    context.client.connected = false
    expect(getResponseInformation(context)).to.equal('')
  })

  it('keeps background reconnect information on the originating connection', async () => {
    const first = createMemoryClient()
    const second = createMemoryClient()
    const context = createContext({ connected: false })
    context.connectLoading = false
    context.record.id = 'A'
    Object.assign(context, {
      onConnect: options.methods.onConnect.bind(context),
      onError: () => {},
      onReConnect: options.methods.onReConnect.bind(context),
      reTryConnectTimes: 0,
      maxReconnectTimes: 10,
      onDisconnect: () => {},
      onOffline: () => {},
      onMessageArrived: () => {},
      onPacketSent: () => {},
      onPacketReceived: () => {},
    })
    const originalConnect = mqtt.connect
    let client = first.client
    mqtt.connect = (() => client) as typeof mqtt.connect
    try {
      await options.methods.connect.call(context)
      await first.connect('responses/A')
      context.curConnectionId = 'B'
      context.record = { ...context.record, id: 'B' }
      context.client = { connected: false }
      client = second.client
      await options.methods.connect.call(context)
      await second.connect('responses/B')
      await first.close()
      first.client.reconnect()
      expect(context.connectLoading).to.equal(false)
      await first.connect('responses/A-reconnected')
      expect(context.connectLoading).to.equal(false)
      expect(context.activeConnection.A.responseInformation).to.equal('responses/A-reconnected')
      expect(context.activeConnection.B.responseInformation).to.equal('responses/B')
      expect(context.activeConnection.A.client).to.equal(first.client)
      expect(context.activeConnection.B.client).to.equal(second.client)
      await first.close()
      first.client.reconnect()
      expect(context.connectLoading).to.equal(false)
      await first.connect()
      expect(context.connectLoading).to.equal(false)
      expect(context.activeConnection.A.responseInformation).to.equal('')
      expect(context.activeConnection.B.responseInformation).to.equal('responses/B')
    } finally {
      mqtt.connect = originalConnect
      await first.end()
      await second.end()
    }
  })

  it('keeps each connection response when switching pages or updating message listeners', () => {
    const context = createContext()
    onConnect(context, connack('responses/A'))
    const connection = context.activeConnection.A
    const subscriptions: SubscriptionModel[] = []
    connection.subscriptions = subscriptions
    context.curConnectionId = 'B'
    context.client = { connected: true }
    onConnect(context, connack('responses/B'))
    expect(getResponseInformation(context)).to.equal('responses/B')
    context.curConnectionId = 'A'
    context.client = context.activeConnection.A.client
    context.changeActiveConnection({ id: 'A', client: context.client })
    expect(toRaw(context.activeConnection.A)).to.equal(toRaw(connection))
    expect(toRaw(context.activeConnection.A.subscriptions)).to.equal(subscriptions)
    expect(getResponseInformation(context)).to.equal('responses/A')
    onConnect(context, connack())
    expect(getResponseInformation(context)).to.equal('')
    expect(context.activeConnection.B.responseInformation).to.equal('responses/B')
  })
})

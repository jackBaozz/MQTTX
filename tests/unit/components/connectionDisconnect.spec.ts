import '../mocks/browserStorage'
import { expect } from 'chai'
import { MqttClient } from 'mqtt'
import { Duplex } from 'stream'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'

const methods = (ConnectionsDetail as any).methods

function createClient(kind: 'closing' | 'half-open'): { client: MqttClient; stream: Duplex } {
  const stream = new Duplex({
    read() {
      // A broker that closes the socket after the DISCONNECT packet ends the readable side
      if (kind === 'closing') this.push(null)
    },
    write(_chunk, _encoding, callback) {
      callback()
    },
  })
  const client = new MqttClient(() => stream, {
    clientId: `disconnect-${kind}-unit-test`,
    keepalive: 0,
    reconnectPeriod: 0,
  })
  client.connected = true
  return { client, stream }
}

function createContext(client: MqttClient) {
  const notifies: string[] = []
  const warns: string[] = []
  const infos: string[] = []
  const active: any[] = []
  const context: any = {
    client,
    record: { ...getDefaultRecord(), id: 'conn-1', name: 'Stuck', host: 'broker.example' },
    curConnectionId: 'conn-1',
    disconnectLoding: false,
    disconnectTimer: null,
    disconnectTimeout: 30,
    reTryConnectTimes: 3,
    showClientInfo: false,
    stopTimedSend: () => {},
    changeActiveConnection: (payload: any) => active.push(payload),
    setShowClientInfo: () => {},
    $emit: () => {},
    $tc: (key: string) => key,
    $notify: ({ title }: { title: string }) => {
      notifies.push(title)
      return { close: () => {} }
    },
    $log: { info: (line: string) => infos.push(line), warn: (line: string) => warns.push(line), error: () => {} },
  }
  return { context, notifies, warns, infos, active }
}

const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms))

describe('Disconnecting a connection', () => {
  it('finishes on the socket close and clears the loading state', async () => {
    const { client } = createClient('closing')
    const { context, notifies, warns, active } = createContext(client)

    expect(methods.disconnect.call(context)).to.equal(undefined)
    expect(context.disconnectLoding).to.equal(true)

    await settle()
    expect(context.disconnectLoding).to.equal(false)
    expect(context.disconnectTimer).to.equal(null)
    expect(context.reTryConnectTimes).to.equal(0)
    expect(notifies).to.deep.equal(['connections.disconnected'])
    expect(warns).to.have.lengthOf(0)
    expect(active[0]).to.include({ id: 'conn-1', connected: false })
  })

  it('force closes a socket the broker never closes instead of spinning forever', async () => {
    const { client, stream } = createClient('half-open')
    const { context, notifies, warns, active } = createContext(client)

    methods.disconnect.call(context)
    expect(context.disconnectLoding).to.equal(true)

    await settle()
    expect(context.disconnectLoding).to.equal(false)
    expect(context.disconnectTimer).to.equal(null)
    expect(stream.destroyed).to.equal(true)
    expect(notifies).to.deep.equal(['connections.disconnected'])
    expect(warns.join('\n')).to.include('timed out')
    expect(active[0]).to.include({ id: 'conn-1', connected: false })
  })

  it('ignores a second click while a disconnect is in flight', () => {
    const { client, stream } = createClient('half-open')
    const { context } = createContext(client)

    methods.disconnect.call(context)
    expect(methods.disconnect.call(context)).to.equal(false)
    expect(context.disconnectLoding).to.equal(true)
    expect(stream.destroyed).to.equal(false)

    window.clearTimeout(context.disconnectTimer)
    stream.destroy()
  })

  it('drops a pending disconnect when the page is destroyed', async () => {
    const { client, stream } = createClient('half-open')
    const { context, notifies } = createContext(client)
    // A destroyed page instance: the socket close must not touch the UI any more
    context._isDestroyed = true
    Object.assign(context, {
      messageScroll: undefined,
      topbarResizeObserver: undefined,
      connectionView: null,
      setMessageListHeightFrame: null,
      unreadFlushTimer: null,
      onAgentDataChanged: () => {},
      forceStopToReconnect: () => {},
      setMessageListHeight: () => {},
      handleVisibilityChange: () => {},
    })

    methods.disconnect.call(context)
    const other = createClient('half-open')
    context.client = other.client
    context.curConnectionId = 'conn-2'
    const hook = (ConnectionsDetail as any).beforeUnmount
    const hooks = Array.isArray(hook) ? hook : hook ? [hook] : []
    hooks.forEach((fn: () => void) => fn.call(context))

    expect(context.disconnectTimer).to.equal(null)
    expect(stream.destroyed).to.equal(true)
    expect(other.stream.destroyed).to.equal(false)
    other.stream.destroy()
    await settle()
    expect(notifies).to.have.lengthOf(0)
  })
})

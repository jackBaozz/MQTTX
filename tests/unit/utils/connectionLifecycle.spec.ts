import { expect } from 'chai'
import { EventEmitter } from 'events'
import { Duplex } from 'stream'
import { MqttClient } from 'mqtt'
import { stopBackgroundClient } from '@/utils/connectionLifecycle'
import { bindMessagePipeline, tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'

/**
 * A connection stopped from the list has no page to fall back on: mqtt.js never times out a graceful
 * `end`, and a second `end(true)` is a no-op while one is in flight, so the helper has to drop the
 * transport itself.
 */
/** The reconnect timer is private to mqtt.js */
const internals = (client: MqttClient) =>
  client as MqttClient & { reconnectTimer: ReturnType<typeof setInterval> | null }

function createClient(kind: 'closing' | 'half-open'): { client: MqttClient; stream: Duplex } {
  const stream = new Duplex({
    read() {
      if (kind === 'closing') this.push(null)
    },
    write(_chunk, _encoding, callback) {
      callback()
    },
  })
  const client = new MqttClient(() => stream, {
    clientId: `stop-${kind}-unit-test`,
    keepalive: 0,
    reconnectPeriod: 4000,
  })
  client.connected = true
  return { client, stream }
}

describe('stopping a connection from the list', () => {
  it('ends a connected client without waiting for a socket that never closes', async () => {
    const { client, stream } = createClient('half-open')

    await stopBackgroundClient(client, 30)

    expect(stream.destroyed).to.equal(true)
    expect(internals(client).reconnectTimer).to.equal(null)
    expect(client.reconnecting).to.equal(false)
    // Only one DISCONNECT packet: the forced end must not be issued while the graceful one is in flight
    expect(client.listenerCount('outgoingEmpty')).to.equal(0)
  })

  it('ends a connected client as soon as the socket closes', async () => {
    const { client, stream } = createClient('closing')

    await stopBackgroundClient(client, 3000)

    expect(stream.destroyed).to.equal(true)
    expect(client.disconnecting).to.equal(true)
    expect(internals(client).reconnectTimer).to.equal(null)
  })

  it('does not let a client retry after being stopped while reconnecting', async () => {
    const { client, stream } = createClient('half-open')
    // What a lost link leaves behind: a closed socket and a reconnect timer
    stream.destroy()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(client.reconnecting).to.equal(true)
    expect(internals(client).reconnectTimer).not.to.equal(null)

    await stopBackgroundClient(client)

    expect(client.disconnecting).to.equal(true)
    expect(internals(client).reconnectTimer).to.equal(null)
    expect(client.reconnecting).to.equal(false)
  })

  it('removes the message pipeline so a stopped client stops saving messages', async () => {
    const { client } = createClient('half-open')
    let tornDown = 0
    bindMessagePipeline(client, () => tornDown++)

    await stopBackgroundClient(client, 30)

    expect(tornDown).to.equal(1)
    // Nothing is left behind: tearing down again has nothing to do
    tearDownMessagePipeline(client)
    expect(tornDown).to.equal(1)
  })

  it('resolves for a placeholder entry that never connected', async () => {
    await stopBackgroundClient({ connected: false } as Partial<MqttClient>)
    await stopBackgroundClient({ connected: false, end: undefined } as Partial<MqttClient>)
  })

  it('resolves when end throws', async () => {
    const client = new EventEmitter() as unknown as MqttClient
    Object.assign(client, {
      connected: true,
      disconnecting: false,
      end: () => {
        throw new Error('boom')
      },
    })

    await stopBackgroundClient(client)
    expect(client.disconnecting).to.equal(false)
  })
})

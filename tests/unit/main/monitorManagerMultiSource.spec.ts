import { EventEmitter } from 'events'
import { expect } from 'chai'
import { MonitorManager } from '@/main/monitor/MonitorManager'
import { KeyValueStore, MonitorStore, SecretCodec } from '@/main/monitor/MonitorStore'
import { MonitorRingBuffer } from '@/main/monitor/MonitorRingBuffer'
import { clearMonitorCryptoCache, encryptMonitorPayload } from '@/utils/monitorCrypto'
import { MONITOR_SCHEMA_VERSION, MonitorMetricsPayload } from '@/utils/monitorProtocol'

class FakeMqttClient extends EventEmitter {
  public connected = false
  public reconnecting = false
  public subscribed: string[] = []
  public published: Array<{ topic: string; payload: string }> = []
  public ended = false
  public autoConnect = true

  constructor(autoConnect = true) {
    super()
    this.autoConnect = autoConnect
    if (autoConnect) {
      setTimeout(() => {
        if (!this.ended) {
          this.connected = true
          this.emit('connect')
        }
      }, 5)
    }
  }

  public subscribe(topics: string[], _opts: unknown, cb?: (err?: Error | null) => void) {
    this.subscribed.push(...topics)
    cb?.(null)
  }

  public end(_force?: boolean, cb?: () => void) {
    this.connected = false
    this.ended = true
    cb?.()
  }

  public publish(topic: string, payload: string | Buffer, _opts: unknown, cb?: (err?: Error | null) => void) {
    this.published.push({ topic, payload: payload.toString() })
    cb?.(null)
  }
}

const createMemoryStore = (): KeyValueStore => {
  const map = new Map<string, unknown>()
  return {
    get<T = unknown>(key: string, defaultValue?: T): T {
      return (map.has(key) ? map.get(key) : defaultValue) as T
    },
    set(key: string, value: unknown) {
      map.set(key, value)
    },
  }
}

const fakeCodec: SecretCodec = {
  encrypt: (plain: string) => `enc:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (cipher: string) =>
    cipher.startsWith('enc:') ? Buffer.from(cipher.slice(4), 'base64').toString('utf8') : '',
}

const makeMetrics = (nodeId: string, ts: number, cpu: number): MonitorMetricsPayload => ({
  schemaVersion: MONITOR_SCHEMA_VERSION,
  ts,
  nodeId,
  hostname: `host-${nodeId}`,
  platform: 'darwin',
  osVersion: 'macOS',
  arch: 'arm64',
  source: 'local',
  intervalSec: 3,
  uptimeSec: 100,
  cpu: { usagePercent: cpu, cores: 8 },
  memory: { totalBytes: 100, usedBytes: 50, availableBytes: 50, usagePercent: 50 },
})

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

const setupManager = () => {
  const kvRef = createMemoryStore() as KeyValueStore & { map?: Map<string, unknown> }
  const connMap: Record<string, any> = {
    'conn-A': { id: 'conn-A', name: 'Prod', host: '223.69.161.24', port: 1883 },
    'conn-B': { id: 'conn-B', name: 'Staging', host: '10.0.0.8', port: 1883 },
  }
  const pubClients: FakeMqttClient[] = []
  const subClients: Record<string, FakeMqttClient> = {}

  const fakeConnect = ((record: any, overrides: any) => {
    if (overrides.role === 'pub') {
      const c = new FakeMqttClient(true)
      pubClients.push(c)
      return { client: c as any, url: '', options: {} }
    }
    const c = new FakeMqttClient(true)
    subClients[record.id] = c
    return { client: c as any, url: '', options: {} }
  }) as any

  const store = new MonitorStore(kvRef, fakeCodec)
  const manager = new MonitorManager(store, new MonitorRingBuffer(), undefined, {
    connectClient: fakeConnect,
    getConnectionRecord: async (id) => connMap[id],
  })
  return { manager, store, pubClients, subClients, kvRef }
}

describe('MonitorManager manual sources (no auto cards from producer tasks)', () => {
  afterEach(() => {
    clearMonitorCryptoCache()
  })

  it('NEVER creates auto monitor cards when producer tasks start, and only monitors manually added sources', async () => {
    const { manager, store, subClients, kvRef } = setupManager()
    store.saveProducer({
      id: 'task-A',
      name: 'Task A',
      source: 'local',
      connectionId: 'conn-A',
      topicPrefix: 'telemetry/nodes',
      nodeId: 'mac-shared',
      intervalSec: 60,
      encryptionEnabled: true,
      encryptionKey: 'alpha-key',
      metrics: { cpu: true, memory: true, disks: true, network: true },
    })

    try {
      // Start producer task -> must NOT create any consumer source card automatically!
      await manager.startProducer('task-A')
      await tick(250)
      expect(manager.getState().consumerSources).to.have.lengthOf(0)
      expect(manager.getState().nodes).to.have.lengthOf(0)

      // Also legacy auto cards persisted on disk by an older build get purged on read.
      kvRef.set('monitor.consumerSources', [
        { id: 'auto-old', connectionId: 'conn-A', subscribeTopics: ['t/#'], enabled: true, auto: true },
      ])
      expect(store.getConsumerSources()).to.have.lengthOf(0)

      // Manually add a monitor source -> only then does monitoring start on that source.
      await manager.upsertConsumerSource({
        id: 'manual-1',
        connectionId: 'conn-A',
        subscribeTopics: ['telemetry/nodes/#'],
        decryptEnabled: true,
        decryptKey: 'alpha-key',
        enabled: true,
      })
      await tick(20)
      const st = manager.getState()
      expect(st.consumerSources).to.have.lengthOf(1)
      expect(st.consumerSources![0].id).to.equal('manual-1')

      // Inject an encrypted message through the manually added source.
      subClients['conn-A'].emit(
        'message',
        'telemetry/nodes/mac-shared/metrics',
        Buffer.from(
          JSON.stringify(encryptMonitorPayload(JSON.stringify(makeMetrics('mac-shared', Date.now(), 55)), 'alpha-key')),
        ),
      )
      const afterMsg = manager.getState()
      expect(afterMsg.nodes).to.have.lengthOf(1)
      expect(afterMsg.nodes[0].cpuPercent).to.equal(55)
      expect(afterMsg.nodes[0].decryptState).to.equal('decrypted')

      // Stopping the manual source clears its cached nodes and timeline messages too.
      await manager.stopAllConsumerSources(['manual-1'])
      expect(manager.getState().nodes).to.have.lengthOf(0)
      expect(manager.getWindowMessages(15)).to.have.lengthOf(0)
      await manager.startProducer('task-A')
      await tick(200)
      expect(manager.getState().consumerSources).to.have.lengthOf(1)
      expect(manager.getState().consumerRuntime.status).to.equal('stopped')
    } finally {
      await manager.cleanup()
    }
  })
})

describe('MonitorManager hot decryption key update', () => {
  it('unlocks encrypted messages with a new passphrase without restarting the MQTT client', async () => {
    let connectCount = 0
    let liveClient: FakeMqttClient | null = null
    const fakeConnect = (() => {
      const c = new FakeMqttClient(true)
      liveClient = c
      connectCount += 1
      return { client: c as any, url: '', options: {} }
    }) as any

    const store = new MonitorStore(createMemoryStore(), fakeCodec)
    const manager = new MonitorManager(store, new MonitorRingBuffer(), undefined, {
      connectClient: fakeConnect,
      getConnectionRecord: async (id) =>
        ({ id, name: 'Broker', host: '127.0.0.1', port: 1883 }) as unknown as ConnectionModel,
    })

    try {
      await manager.upsertConsumerSource({
        id: 's1',
        connectionId: 'c1',
        subscribeTopics: ['telemetry/nodes/#'],
        decryptEnabled: true,
        decryptKey: 'initial-pass',
        enabled: true,
      })
      await tick(10)

      const m = makeMetrics('node-h', Date.now(), 66)
      const wire = JSON.stringify(encryptMonitorPayload(JSON.stringify(m), 'rotated-pass'))
      liveClient!.emit('message', 'telemetry/nodes/node-h/metrics', Buffer.from(wire))
      expect(manager.getState().nodes[0].decryptState).to.equal('failed')

      await manager.upsertConsumerSource({
        id: 's1',
        connectionId: 'c1',
        subscribeTopics: ['telemetry/nodes/#'],
        decryptEnabled: true,
        decryptKey: 'rotated-pass',
        enabled: true,
      })

      expect(connectCount).to.equal(1)
      const nodeAfter = manager.getState().nodes[0]
      expect(nodeAfter.decryptState).to.equal('decrypted')
      expect(nodeAfter.cpuPercent).to.equal(66)
    } finally {
      await manager.cleanup()
    }
  })
})

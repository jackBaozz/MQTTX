import { EventEmitter } from 'events'
import { expect } from 'chai'
import { MonitorManager, compactNodeSnapshot } from '@/main/monitor/MonitorManager'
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

  public denied = new Set<string>()
  public subscribe(
    topics: string[],
    _opts: unknown,
    cb?: (err: Error | null, granted: Array<{ topic: string; qos: number }>) => void,
  ) {
    this.subscribed.push(...topics)
    cb?.(
      null,
      topics.map((topic) => ({ topic, qos: this.denied.has(topic) ? 128 : 0 })),
    )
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

describe('monitor source isolation and lifecycle', () => {
  const source = {
    id: 'source',
    connectionId: 'conn-A',
    enabled: true,
    subscribeTopics: ['telemetry/nodes/+/metrics'],
    decryptEnabled: true,
    decryptKey: 'test-key',
  }
  it('ignores mismatched plaintext and encrypted status and metrics before recording, and rejects oversized messages', async () => {
    const { manager, subClients } = setupManager()
    try {
      await manager.upsertConsumerSource(source)
      const client = subClients['conn-A']
      for (const kind of ['metrics', 'status']) {
        const plain = JSON.stringify(
          kind === 'metrics'
            ? makeMetrics('B', Date.now(), 15)
            : { schemaVersion: 1, nodeId: 'B', status: 'online', ts: Date.now(), source: 'local' },
        )
        for (const value of [plain, JSON.stringify(encryptMonitorPayload(plain, source.decryptKey))]) {
          client.emit('message', 'telemetry/nodes/A/' + kind, Buffer.from(value))
        }
      }
      client.emit(
        'message',
        'telemetry/nodes/A/metrics',
        Buffer.from(JSON.stringify({ ...makeMetrics('A', Date.now(), 1), pad: 'x'.repeat(512 * 1024) })),
      )
      expect(manager.getState().nodes).to.be.empty
      expect(manager.getConsumerSourcesRuntime().source.ignoredCount).to.equal(5)
    } finally {
      await manager.cleanup()
    }
  })
  it('clears old snapshots when either a single edit or bulk edit changes scope', async () => {
    const { manager, subClients } = setupManager()
    try {
      await manager.upsertConsumerSource(source)
      const send = (conn: string) =>
        subClients[conn].emit(
          'message',
          'telemetry/nodes/A/metrics',
          Buffer.from(JSON.stringify(makeMetrics('A', Date.now(), 15))),
        )
      send('conn-A')
      expect(manager.getState().nodes).to.have.length(1)
      const next = { ...source, connectionId: 'conn-B' }
      await manager.upsertConsumerSource(next)
      expect(manager.getState().nodes).to.be.empty
      send('conn-B')
      expect(manager.getState().nodes).to.have.length(1)
      expect(manager.getNodeHistory('A', 5, 'other')).to.be.empty
      expect(manager.getNodeMessages('A', 'other')).to.be.empty
      await manager.saveConsumerSources([{ ...next, subscribeTopics: ['other/#'] }])
      expect(manager.getWindowMessages(5)).to.be.empty
      expect(manager.getState().nodes).to.be.empty
    } finally {
      await manager.cleanup()
    }
  })
  it('reports partial SUBACK denial and destroys a stuck transport', async () => {
    const { manager, subClients } = setupManager()
    try {
      await manager.upsertConsumerSource(source)
      const client = subClients['conn-A']
      client.denied.add('telemetry/nodes/+/status')
      client.emit('connect')
      const state = manager.getConsumerSourcesRuntime().source
      expect(state.status).to.equal('error')
      expect(state.lastError).to.include('telemetry/nodes/+/status')
      expect(state.subscribedTopics).to.deep.equal(['telemetry/nodes/+/metrics'])
      client.denied.clear()
      client.emit('connect')
      expect(manager.getConsumerSourcesRuntime().source.status).to.equal('running')
      expect(manager.getConsumerSourcesRuntime().source.subscribedTopics).to.have.length(2)
      let destroyed = false
      Object.assign(client, {
        end: () => {},
        disconnecting: true,
        stream: {
          destroy: () => {
            destroyed = true
          },
        },
      })
      await manager.stopConsumerSource(source.id)
      expect(destroyed).to.equal(true)
    } finally {
      await manager.cleanup()
    }
  })
  for (const outcome of ['success', 'rejected', 'timeout']) {
    it('records offline publish ' + outcome + ' and still closes the client', async () => {
      const { manager, store, pubClients } = setupManager()
      store.saveProducer({
        id: 'p',
        name: 'p',
        nodeId: 'p',
        connectionId: 'conn-A',
        source: 'local',
        topicPrefix: 'test',
        intervalSec: 60,
        metrics: { cpu: true, disks: false, memory: false, network: false },
      })
      try {
        await manager.startProducer('p')
        const client = pubClients[0]
        client.publish = (_topic, _payload, _opts, cb) => {
          if (outcome !== 'timeout') cb?.(outcome === 'rejected' ? new Error('denied') : null)
        }
        await manager.stopProducer('p')
        expect(client.ended).to.equal(true)
        const log = manager
          .getProducerLogs('p')
          .find((item) => item.kind === 'status' && JSON.parse(item.plainPayload).status === 'offline')!
        expect(log.status).to.equal(outcome === 'success' ? 'success' : 'error')
        expect(log.bytes).to.equal(outcome === 'success' ? Buffer.byteLength(log.wirePayload) : 0)
        if (outcome !== 'success') expect(log.error).to.include(outcome === 'rejected' ? 'denied' : '500 ms')
      } finally {
        await manager.cleanup()
      }
    })
  }

  it('replaces a failed producer without duplicating a healthy one', async () => {
    const { manager, store, pubClients } = setupManager()
    store.saveProducer({
      id: 'p',
      name: 'p',
      nodeId: 'p',
      connectionId: 'conn-A',
      source: 'local',
      topicPrefix: 'test',
      intervalSec: 60,
      metrics: { cpu: true, disks: false, memory: false, network: false },
    })
    try {
      await manager.startProducer('p')
      await manager.startProducer('p')
      expect(pubClients).to.have.length(1)
      pubClients[0].connected = false
      pubClients[0].emit('error', new Error('connection refused'))
      await manager.startProducer('p')
      expect(pubClients[0].ended).to.equal(true)
      expect(pubClients).to.have.length(2)
    } finally {
      await manager.cleanup()
    }
  })
})

describe('MonitorManager P0 responsiveness optimizations', () => {
  const createFakeWebContents = (id: number) => {
    const emitter = new EventEmitter()
    const sent: Array<{ channel: string; payload: any }> = []
    let destroyed = false
    const webContents: any = Object.assign(emitter, {
      id,
      isDestroyed: () => destroyed,
      send: (channel: string, payload: any) => {
        sent.push({ channel, payload })
      },
      destroy: () => {
        destroyed = true
        emitter.emit('destroyed')
      },
    })
    return { webContents, sent }
  }

  it('compacts snapshots by stripping decrypted payloads and keeping raw payloads only for locked/failed states', () => {
    const base: any = {
      nodeId: 'n1',
      hostname: 'h1',
      platform: 'linux',
      osVersion: '',
      arch: 'x64',
      source: 'local',
      intervalSec: 3,
      uptimeSec: 1,
      lastSeenTs: 1,
      explicitStatus: 'online',
      status: 'online',
      cpuPercent: 10,
      memPercent: 20,
      memUsedBytes: 1,
      memTotalBytes: 2,
      maxDiskPercent: null,
      gpuCount: 0,
      maxGpuPercent: null,
      portCount: 0,
      rxBytesPerSec: 0,
      txBytesPerSec: 0,
      lastRawPayload: '{"raw":true}',
      lastDecryptedPayload: '{"plain":true}',
    }

    const plain = compactNodeSnapshot({ ...base, decryptState: 'plaintext' })
    expect(plain.lastRawPayload).to.equal(undefined)
    expect(plain.lastDecryptedPayload).to.equal(undefined)

    const decrypted = compactNodeSnapshot({ ...base, decryptState: 'decrypted' })
    expect(decrypted.lastRawPayload).to.equal(undefined)
    expect(decrypted.lastDecryptedPayload).to.equal(undefined)

    const locked = compactNodeSnapshot({ ...base, decryptState: 'locked' })
    expect(locked.lastRawPayload).to.equal('{"raw":true}')
    expect(locked.lastDecryptedPayload).to.equal(undefined)

    const failed = compactNodeSnapshot({ ...base, decryptState: 'failed' })
    expect(failed.lastRawPayload).to.equal('{"raw":true}')
    expect(failed.lastDecryptedPayload).to.equal(undefined)
  })

  it('broadcasts only to subscribed webContents, emits historyDeltas & historyReset, and avoids re-reading store configs on ticks', async () => {
    const { manager, store, subClients } = setupManager()
    let getSourcesCalls = 0
    const origGetSources = store.getConsumerSources.bind(store)
    store.getConsumerSources = () => {
      getSourcesCalls += 1
      return origGetSources()
    }

    const subA = createFakeWebContents(101)
    try {
      await manager.upsertConsumerSource({
        id: 'src-opt',
        connectionId: 'conn-A',
        subscribeTopics: ['telemetry/nodes/+/metrics'],
        enabled: true,
      })
      const client = subClients['conn-A']
      await tick(15)

      // Zero subscribers -> no broadcasts sent even when metrics arrive.
      expect(manager.getSubscriberCount()).to.equal(0)
      client.emit(
        'message',
        'telemetry/nodes/node-1/metrics',
        Buffer.from(JSON.stringify(makeMetrics('node-1', 1000, 10))),
      )
      expect(subA.sent).to.have.length(0)

      // Subscribe with refcount 2 -> single unsubscribe keeps it alive, second removes it.
      manager.subscribeWindow(subA.webContents)
      manager.subscribeWindow(subA.webContents)
      expect(manager.getSubscriberCount()).to.equal(1)

      getSourcesCalls = 0
      const nowTs = Date.now()
      client.emit(
        'message',
        'telemetry/nodes/node-1/metrics',
        Buffer.from(JSON.stringify(makeMetrics('node-1', nowTs, 42))),
      )
      await tick(1050)
      expect(getSourcesCalls).to.equal(0)
      expect(subA.sent.length).to.be.greaterThan(0)
      const deltaEvent = subA.sent.find((item) => item.payload.historyDeltas)
      expect(deltaEvent).to.not.equal(undefined)
      expect(deltaEvent!.payload.consumerSources).to.equal(undefined)
      expect(deltaEvent!.payload.historyDeltas['src-opt::node-1']).to.have.length(1)
      expect(deltaEvent!.payload.historyDeltas['src-opt::node-1'][0].cpuPercent).to.equal(42)
      expect(deltaEvent!.payload.nodes[0].lastRawPayload).to.equal(undefined)
      expect(deltaEvent!.payload.nodes[0].lastDecryptedPayload).to.equal(undefined)

      // Stopping a source triggers historyReset.
      subA.sent.length = 0
      await manager.stopAllConsumerSources(['src-opt'])
      expect(subA.sent.some((item) => item.payload.historyReset === true)).to.equal(true)

      manager.unsubscribeWindow(subA.webContents)
      expect(manager.getSubscriberCount()).to.equal(1)
      manager.unsubscribeWindow(subA.webContents)
      expect(manager.getSubscriberCount()).to.equal(0)

      // did-start-loading also cleans up subscriber entries.
      manager.subscribeWindow(subA.webContents)
      expect(manager.getSubscriberCount()).to.equal(1)
      subA.webContents.emit('did-start-loading')
      expect(manager.getSubscriberCount()).to.equal(0)

      // destroyed cleans up subscriber entries too.
      manager.subscribeWindow(subA.webContents)
      expect(manager.getSubscriberCount()).to.equal(1)
      subA.webContents.destroy()
      expect(manager.getSubscriberCount()).to.equal(0)
    } finally {
      await manager.cleanup()
    }
  })
})

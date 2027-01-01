import { expect } from 'chai'
import {
  buildMonitorClientOptions,
  deriveMonitorClientId,
  getMonitorMqttUrl,
  getMonitorProtocol,
} from '@/utils/monitorMqttOptions'

const makeConnection = (overrides: Partial<ConnectionModel> = {}): ConnectionModel =>
  ({
    id: 'conn-1',
    name: 'Test Broker',
    clientId: 'base-client',
    clean: false,
    host: 'broker.example.com',
    port: 1883,
    keepalive: 45,
    connectTimeout: 8,
    reconnect: true,
    reconnectPeriod: 3000,
    username: 'alice',
    password: 'secret',
    path: '/mqtt',
    protocol: 'mqtt',
    ssl: false,
    mqttVersion: '3.1.1',
    ...overrides,
  }) as ConnectionModel

describe('monitorMqttOptions', () => {
  it('resolves protocol and URL for tcp, tls, and websocket connections', () => {
    expect(getMonitorProtocol({ protocol: undefined, ssl: false })).to.equal('mqtt')
    expect(getMonitorProtocol({ protocol: undefined, ssl: true })).to.equal('mqtts')
    expect(getMonitorMqttUrl({ protocol: 'mqtt', ssl: false, host: '127.0.0.1', port: 1883, path: '' })).to.equal(
      'mqtt://127.0.0.1:1883',
    )
    expect(getMonitorMqttUrl({ protocol: 'ws', ssl: false, host: '127.0.0.1', port: 8083, path: 'mqtt' })).to.equal(
      'ws://127.0.0.1:8083/mqtt',
    )
    expect(getMonitorMqttUrl({ protocol: 'wss', ssl: true, host: '127.0.0.1', port: 8084, path: '/ws' })).to.equal(
      'wss://127.0.0.1:8084/ws',
    )
  })

  it('derives distinct clientIds for monitor publishers and subscribers', () => {
    const pubId = deriveMonitorClientId('base-client', 'pub', 'task:abc/123')
    const subId = deriveMonitorClientId('base-client', 'sub', 'consumer')
    expect(pubId).to.equal('mqttx_mon_pub_taskabc123')
    expect(subId).to.equal('mqttx_mon_sub_consumer')

    const collisionId = deriveMonitorClientId('mqttx_mon_pub_same', 'pub', 'same')
    expect(collisionId).to.not.equal('mqttx_mon_pub_same')
    expect(collisionId.startsWith('mqttx_mon_pub_same_')).to.equal(true)
  })

  it('builds store-free options with clean session, resubscribe, and LWT will', () => {
    const will = {
      topic: 'mqttx/monitor/mac-01/status',
      payload: JSON.stringify({ schemaVersion: 1, status: 'offline' }),
      qos: 1 as const,
      retain: true,
    }
    const opts = buildMonitorClientOptions(makeConnection(), {
      role: 'pub',
      taskKey: 'mac01',
      will,
    })

    expect(opts.clientId).to.equal('mqttx_mon_pub_mac01')
    expect(opts.clean).to.equal(true)
    expect(opts.resubscribe).to.equal(true)
    expect(opts.keepalive).to.equal(45)
    expect(opts.connectTimeout).to.equal(8000)
    expect(opts.reconnectPeriod).to.equal(3000)
    expect(opts.protocolVersion).to.equal(4)
    expect(opts.username).to.equal('alice')
    expect(opts.password).to.equal('secret')
    expect(opts.will).to.deep.equal(will)
  })

  it('handles MQTT 3.1, MQTT 5 properties, disabled reconnect, password-only, and TLS settings', () => {
    const v31 = buildMonitorClientOptions(
      makeConnection({ mqttVersion: '3.1', reconnect: false, username: '', password: 'pw' }),
      { role: 'sub', taskKey: 'v31' },
    )
    expect(v31.resubscribe).to.equal(false)
    expect(v31.protocolVersion).to.equal(3)
    expect(v31.protocolId).to.equal('MQIsdp')
    expect(v31.reconnectPeriod).to.equal(0)
    expect(v31.username).to.equal('')
    expect(v31.password).to.equal('pw')

    const v5 = buildMonitorClientOptions(
      makeConnection({
        mqttVersion: '5.0',
        ssl: true,
        rejectUnauthorized: false,
        ALPNProtocols: 'mqtt, h2',
        properties: { sessionExpiryInterval: 60 },
      }),
      { role: 'sub', taskKey: 'v5' },
    )
    expect(v5.protocolVersion).to.equal(5)
    expect(v5.rejectUnauthorized).to.equal(false)
    expect(v5.ALPNProtocols).to.deep.equal(['mqtt', 'h2'])
    expect(v5.properties).to.be.an('object')
  })

  it('honors disableReconnect and connectTimeoutMs overrides for probe clients', () => {
    const probe = buildMonitorClientOptions(makeConnection({ reconnect: true, reconnectPeriod: 4000 }), {
      role: 'pub',
      taskKey: 'probe',
      clientIdSuffix: 'abcd',
      disableReconnect: true,
      connectTimeoutMs: 5000,
    })
    expect(probe.reconnectPeriod).to.equal(0)
    expect(probe.connectTimeout).to.equal(5000)
    expect(probe.clientId).to.equal('mqttx_mon_pub_probe_abcd')
  })
})

import { expect } from 'chai'
import {
  DEFAULT_PRODUCER_LOG_LIMIT,
  ProducerLogBuffer,
  formatMetricsLogSummary,
} from '@/main/monitor/ProducerLogBuffer'
import { MONITOR_SCHEMA_VERSION, MonitorMetricsPayload, ProducerLogEntry } from '@/utils/monitorProtocol'

const makeEntry = (index: number, overrides: Partial<ProducerLogEntry> = {}): ProducerLogEntry => ({
  id: `log-${index}`,
  ts: 1_700_000_000_000 + index * 1000,
  topic: 'telemetry/nodes/mac-01/metrics',
  kind: 'metrics',
  qos: 0,
  retain: false,
  encrypted: false,
  status: 'success',
  bytes: 120 + index,
  summary: `entry-${index}`,
  wirePayload: `{"i":${index}}`,
  plainPayload: `{"i":${index}}`,
  ...overrides,
})

describe('ProducerLogBuffer', () => {
  it('defaults limit to 10 and returns newest logs first', () => {
    expect(DEFAULT_PRODUCER_LOG_LIMIT).to.equal(10)
    const buffer = new ProducerLogBuffer(15)
    for (let i = 1; i <= 12; i++) {
      buffer.append('task-a', makeEntry(i))
    }

    const recentDefault = buffer.getRecent('task-a')
    expect(recentDefault).to.have.lengthOf(10)
    expect(recentDefault[0].id).to.equal('log-12')
    expect(recentDefault[9].id).to.equal('log-3')

    const recentFive = buffer.getRecent('task-a', 5)
    expect(recentFive.map((e) => e.id)).to.deep.equal(['log-12', 'log-11', 'log-10', 'log-9', 'log-8'])
  })

  it('evicts oldest entries past capacity and isolates/clears per task', () => {
    const buffer = new ProducerLogBuffer(4)
    for (let i = 1; i <= 6; i++) {
      buffer.append('task-a', makeEntry(i))
    }
    buffer.append('task-b', makeEntry(99))

    expect(buffer.getRecent('task-a', 10).map((e) => e.id)).to.deep.equal(['log-6', 'log-5', 'log-4', 'log-3'])
    expect(buffer.getRecent('task-b', 10).map((e) => e.id)).to.deep.equal(['log-99'])

    buffer.clear('task-a')
    expect(buffer.getRecent('task-a')).to.deep.equal([])
    expect(buffer.getRecent('task-b')).to.have.lengthOf(1)

    buffer.deleteTask('task-b')
    expect(buffer.getRecent('task-b')).to.deep.equal([])
    expect(buffer.getRecent('missing')).to.deep.equal([])
  })

  it('formats concise metrics log summaries', () => {
    const payload: MonitorMetricsPayload = {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      ts: 1_700_000_000_000,
      nodeId: 'mac-01',
      hostname: 'Mac.local',
      platform: 'darwin',
      osVersion: 'macOS 15',
      arch: 'arm64',
      source: 'local',
      intervalSec: 3,
      uptimeSec: 120,
      cpu: { usagePercent: 23.4, cores: 10 },
      memory: { totalBytes: 1000, usedBytes: 731, availableBytes: 269, usagePercent: 73.1 },
      disks: [
        { mount: '/', totalBytes: 1000, usedBytes: 200, freeBytes: 800, usagePercent: 20 },
        { mount: '/data', totalBytes: 1000, usedBytes: 735, freeBytes: 265, usagePercent: 73.5 },
      ],
      network: [{ name: 'en0', rxBytesPerSec: 2048, txBytesPerSec: 1024, rxTotalBytes: 10000, txTotalBytes: 5000 }],
    }

    expect(formatMetricsLogSummary(payload)).to.equal('CPU 23.4% · MEM 73.1% · Disk 73.5% · Rx 2 KB/s Tx 1 KB/s')

    const withPorts: MonitorMetricsPayload = {
      ...payload,
      ports: [
        { protocol: 'tcp', address: '0.0.0.0', port: 80, state: 'LISTEN', pid: 100, processName: 'nginx' },
        { protocol: 'tcp', address: '::', port: 80, state: 'LISTEN', pid: 100, processName: 'nginx' },
        { protocol: 'udp', address: '0.0.0.0', port: 53, state: 'UNCONN', pid: 200, processName: 'dnsmasq' },
      ],
    }
    expect(formatMetricsLogSummary(withPorts)).to.equal(
      'CPU 23.4% · MEM 73.1% · Disk 73.5% · Rx 2 KB/s Tx 1 KB/s · Ports 2',
    )
  })
})

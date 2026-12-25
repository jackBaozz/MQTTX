import { expect } from 'chai'
import {
  DEFAULT_INTERVAL_SEC,
  DEFAULT_MONITOR_TOPIC_PREFIX,
  MONITOR_SCHEMA_VERSION,
  buildMetricTopic,
  buildStatusTopic,
  buildSubscribeTopics,
  computeNodeStatus,
  getDefaultConsumerConfig,
  isValidNodeId,
  normalizeTopicPrefix,
  parseMonitorTopic,
  sanitizeNodeId,
  validateMetricsPayload,
  validateStatusPayload,
} from '@/utils/monitorProtocol'

describe('monitorProtocol', () => {
  it('uses updated telemetry/nodes prefix and 3s default interval', () => {
    expect(DEFAULT_MONITOR_TOPIC_PREFIX).to.equal('telemetry/nodes')
    expect(DEFAULT_INTERVAL_SEC).to.equal(3)
    const defaults = getDefaultConsumerConfig()
    expect(defaults.topicPrefix).to.equal('telemetry/nodes')
    expect(defaults.decryptEnabled).to.equal(false)
    expect(defaults.decryptKey).to.equal('')
  })

  describe('nodeId helpers', () => {
    it('validates allowed nodeId characters and rejects wildcards or spaces', () => {
      expect(isValidNodeId('macbook-dev-01')).to.equal(true)
      expect(isValidNodeId('WIN_PROD.2022')).to.equal(true)
      expect(isValidNodeId('')).to.equal(false)
      expect(isValidNodeId('  node-1  ')).to.equal(false)
      expect(isValidNodeId('node 1')).to.equal(false)
      expect(isValidNodeId('node+1')).to.equal(false)
      expect(isValidNodeId('node#1')).to.equal(false)
      expect(isValidNodeId('node/1')).to.equal(false)
      expect(isValidNodeId(123)).to.equal(false)
    })

    it('sanitizes raw hostnames into valid nodeIds', () => {
      expect(sanitizeNodeId('  My MacBook Pro (16").local  ')).to.equal('My-MacBook-Pro-16-.local')
      expect(sanitizeNodeId('---win/node+#1---')).to.equal('win-node-1')
      expect(sanitizeNodeId('   ')).to.equal('')
    })
  })

  describe('topic helpers', () => {
    it('normalizes topic prefixes and rejects MQTT wildcards', () => {
      expect(normalizeTopicPrefix('')).to.equal('telemetry/nodes')
      expect(normalizeTopicPrefix('///factory//edge///')).to.equal('factory/edge')
      expect(() => normalizeTopicPrefix('telemetry/+/nodes')).to.throw(/wildcard/i)
      expect(() => normalizeTopicPrefix('telemetry/#')).to.throw(/wildcard/i)
    })

    it('builds metric, status, and subscribe topics', () => {
      expect(buildMetricTopic('telemetry/nodes/', 'node-01')).to.equal('telemetry/nodes/node-01/metrics')
      expect(buildStatusTopic('/custom/prefix/', 'node-01')).to.equal('custom/prefix/node-01/status')
      expect(buildSubscribeTopics('custom/prefix')).to.deep.equal(['custom/prefix/+/metrics', 'custom/prefix/+/status'])
      expect(buildSubscribeTopics('telemetry/nodes/mac-01/metrics')).to.deep.equal([
        'telemetry/nodes/mac-01/metrics',
        'telemetry/nodes/mac-01/status',
      ])
      expect(buildSubscribeTopics('telemetry/nodes/mac-01/status')).to.deep.equal([
        'telemetry/nodes/mac-01/metrics',
        'telemetry/nodes/mac-01/status',
      ])
      expect(() => buildMetricTopic('telemetry/nodes', 'bad/node')).to.throw(/Invalid nodeId/)
      expect(() => buildStatusTopic('telemetry/nodes', 'bad+node')).to.throw(/Invalid nodeId/)
    })

    it('parses metric and status topics including multi-level prefixes and single-node filters', () => {
      expect(parseMonitorTopic('telemetry/nodes/node-01/metrics', 'telemetry/nodes')).to.deep.equal({
        nodeId: 'node-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('telemetry/nodes/mac-01/metrics', 'telemetry/nodes/mac-01/metrics')).to.deep.equal({
        nodeId: 'mac-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('telemetry/nodes/mac-01/status', 'telemetry/nodes/mac-01/metrics')).to.deep.equal({
        nodeId: 'mac-01',
        kind: 'status',
      })
      expect(parseMonitorTopic('telemetry/nodes/other-02/metrics', 'telemetry/nodes/mac-01/metrics')).to.equal(null)
      expect(parseMonitorTopic('factory/a/b/node_2/status', 'factory/a/b')).to.deep.equal({
        nodeId: 'node_2',
        kind: 'status',
      })
      expect(parseMonitorTopic('/factory/a/b/node_2/metrics')).to.deep.equal({
        nodeId: 'node_2',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('other/prefix/node-01/metrics', 'telemetry/nodes')).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/bad+id/metrics', 'telemetry/nodes')).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/node-01/unknown', 'telemetry/nodes')).to.equal(null)
      expect(parseMonitorTopic('onlyone', 'onlyone')).to.equal(null)
    })
  })

  describe('payload validation', () => {
    const baseMetrics = {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      ts: 1735114500000,
      nodeId: 'mac-01',
      hostname: 'Mac.local',
      platform: 'darwin',
      osVersion: 'macOS 15',
      arch: 'arm64',
      source: 'local',
      intervalSec: 3,
      uptimeSec: 120,
      bootTimeSec: 1735114380,
      kernelVersion: '24.6.0',
      cpu: {
        usagePercent: 120.4,
        cores: 8,
        model: 'Apple M4',
        speedMhz: 2400,
        userPercent: 15.2,
        systemPercent: 5.1,
        idlePercent: 79.7,
        irqPercent: 0,
        perCoreUsagePercent: [10, 120, -2],
      },
      load: { load1: 1.234, load5: 2.345, load15: 3.456, processorQueueLength: 2 },
      memory: {
        totalBytes: 1000,
        usedBytes: 400,
        freeBytes: 100,
        cachedBytes: 200,
        activeBytes: 250,
        wiredBytes: 100,
        compressedBytes: 50,
        swapTotalBytes: 500,
        swapUsedBytes: 125,
        swapFreeBytes: 375,
        swapUsagePercent: 25,
      },
      disks: [
        {
          mount: '/',
          totalBytes: 1000,
          usedBytes: 250,
          fsType: 'apfs',
          inodesTotal: 1000,
          inodesUsed: 100,
          inodesFree: 900,
          inodesUsagePercent: 10,
        },
        { mount: '', totalBytes: 100, usedBytes: 50 },
        { mount: '/bad', totalBytes: -1, usedBytes: 10 },
      ],
      diskIo: [
        { device: 'disk0', readBytesPerSec: 100, writeBytesPerSec: 200, totalBytesPerSec: 300, iops: 12.5 },
        { device: '' },
      ],
      network: [
        {
          name: 'en0',
          ip: '192.168.1.10',
          ipv6: 'fe80::1',
          mac: 'aa:bb:cc:dd:ee:ff',
          rxBytesPerSec: 512,
          txBytesPerSec: 256,
          rxTotalBytes: 10000,
          txTotalBytes: 5000,
          rxPacketsPerSec: 10,
          txPacketsPerSec: 8,
          rxPacketsTotal: 500,
          txPacketsTotal: 400,
          rxErrorsTotal: 1,
          txErrorsTotal: 0,
        },
        { name: 'bad', rxBytesPerSec: -5, txBytesPerSec: 10 },
      ],
      sockets: {
        tcpEstablished: 10,
        tcpListen: 5,
        tcpTimeWait: 2,
        tcpCloseWait: 1,
        tcpSynSent: 0,
        tcpTotal: 18,
      },
      processes: { total: 300, running: 4, blocked: 1, threads: 1200 },
      fileDescriptors: { allocated: 250, maximum: 1000, usagePercent: 25 },
    }

    it('normalizes valid metrics payloads including extended exporter metrics', () => {
      const result = validateMetricsPayload(baseMetrics)
      expect(result).to.not.equal(null)
      expect(result?.bootTimeSec).to.equal(1735114380)
      expect(result?.kernelVersion).to.equal('24.6.0')
      expect(result?.cpu?.usagePercent).to.equal(100)
      expect(result?.cpu?.model).to.equal('Apple M4')
      expect(result?.cpu?.perCoreUsagePercent).to.deep.equal([10, 100, 0])
      expect(result?.load).to.deep.equal({ load1: 1.23, load5: 2.35, load15: 3.46, processorQueueLength: 2 })
      expect(result?.memory?.swapUsagePercent).to.equal(25)
      expect(result?.disks).to.have.lengthOf(1)
      expect(result?.disks?.[0].inodesUsagePercent).to.equal(10)
      expect(result?.diskIo).to.have.lengthOf(1)
      expect(result?.diskIo?.[0].device).to.equal('disk0')
      expect(result?.network).to.have.lengthOf(1)
      expect(result?.network?.[0].mac).to.equal('aa:bb:cc:dd:ee:ff')
      expect(result?.sockets?.tcpEstablished).to.equal(10)
      expect(result?.processes).to.deep.equal({ total: 300, running: 4, blocked: 1, threads: 1200 })
      expect(result?.fileDescriptors).to.deep.equal({ allocated: 250, maximum: 1000, usagePercent: 25 })
    })

    it('rejects malformed metrics payloads', () => {
      expect(validateMetricsPayload(null)).to.equal(null)
      expect(validateMetricsPayload({ ...baseMetrics, schemaVersion: 2 })).to.equal(null)
      expect(validateMetricsPayload({ ...baseMetrics, nodeId: 'bad#id' })).to.equal(null)
      expect(validateMetricsPayload({ ...baseMetrics, ts: 0 })).to.equal(null)
      expect(validateMetricsPayload({ ...baseMetrics, uptimeSec: -1 })).to.equal(null)
      expect(validateMetricsPayload({ ...baseMetrics, cpu: { usagePercent: 'high', cores: 4 } })).to.equal(null)
      expect(validateMetricsPayload({ ...baseMetrics, memory: { totalBytes: -100, usedBytes: 0 } })).to.equal(null)
      expect(validateMetricsPayload({ ...baseMetrics, disks: 'not-an-array' })).to.equal(null)
    })

    it('validates status payloads', () => {
      const ok = validateStatusPayload({
        schemaVersion: MONITOR_SCHEMA_VERSION,
        ts: 1735114500000,
        nodeId: 'win-01',
        status: 'offline',
        source: 'prometheus',
      })
      expect(ok).to.deep.equal({
        schemaVersion: 1,
        ts: 1735114500000,
        nodeId: 'win-01',
        status: 'offline',
        source: 'prometheus',
      })
      expect(validateStatusPayload({ schemaVersion: 1, ts: 1, nodeId: 'win-01', status: 'stale' })).to.equal(null)
      expect(validateStatusPayload({ schemaVersion: 2, ts: 1, nodeId: 'win-01', status: 'online' })).to.equal(null)
      expect(validateStatusPayload({ schemaVersion: 1, ts: 0, nodeId: 'win-01', status: 'online' })).to.equal(null)
    })
  })

  describe('computeNodeStatus', () => {
    const baseTime = 1_000_000

    it('returns online within timeout, stale past timeout, and offline on explicit offline', () => {
      expect(
        computeNodeStatus({ explicitStatus: 'online', lastSeenTs: baseTime, intervalSec: 5 }, baseTime + 29_000),
      ).to.equal('online')
      expect(
        computeNodeStatus({ explicitStatus: 'online', lastSeenTs: baseTime, intervalSec: 5 }, baseTime + 30_001),
      ).to.equal('stale')
      expect(
        computeNodeStatus({ explicitStatus: 'online', lastSeenTs: baseTime, intervalSec: 20 }, baseTime + 59_000),
      ).to.equal('online')
      expect(
        computeNodeStatus({ explicitStatus: 'online', lastSeenTs: baseTime, intervalSec: 20 }, baseTime + 60_001),
      ).to.equal('stale')
      expect(
        computeNodeStatus({ explicitStatus: 'offline', lastSeenTs: baseTime, intervalSec: 5 }, baseTime + 1_000),
      ).to.equal('offline')
    })
  })
})

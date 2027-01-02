import { expect } from 'chai'
import {
  DEFAULT_INTERVAL_SEC,
  DEFAULT_MONITOR_SUBSCRIBE_TOPIC,
  DEFAULT_MONITOR_TOPIC_PREFIX,
  MAX_COLLECTED_PORTS,
  MAX_INTERVAL_SEC,
  MIN_INTERVAL_SEC,
  MONITOR_SCHEMA_VERSION,
  buildMetricTopic,
  buildStatusTopic,
  buildSubscribeTopics,
  computeNodeStatus,
  countActivePorts,
  getDefaultConsumerConfig,
  isValidNodeId,
  mergeNodeHistoryPoints,
  normalizeConsumerTopicFilter,
  normalizeConsumerTopicFilters,
  normalizeCustomTopicList,
  normalizeTopicPrefix,
  parseMonitorTopic,
  pickSystemDisk,
  sanitizeNodeId,
  validateMetricsPayload,
  validateStatusPayload,
} from '@/utils/monitorProtocol'

describe('monitorProtocol', () => {
  it('uses updated telemetry/nodes prefix, wildcard consumer default, and 3s default interval', () => {
    expect(DEFAULT_MONITOR_TOPIC_PREFIX).to.equal('telemetry/nodes')
    expect(DEFAULT_MONITOR_SUBSCRIBE_TOPIC).to.equal('telemetry/nodes/*/metrics')
    expect(DEFAULT_INTERVAL_SEC).to.equal(3)
    expect(MIN_INTERVAL_SEC).to.equal(1)
    expect(MAX_INTERVAL_SEC).to.equal(999)
    const defaults = getDefaultConsumerConfig()
    expect(defaults.topicPrefix).to.equal('telemetry/nodes/*/metrics')
    expect(defaults.subscribeTopics).to.deep.equal(['telemetry/nodes/*/metrics'])
    expect(defaults.customTopics).to.deep.equal([])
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
    it('normalizes topic prefixes and rejects wildcards for producers', () => {
      expect(normalizeTopicPrefix('')).to.equal('telemetry/nodes')
      expect(normalizeTopicPrefix('///factory//edge///')).to.equal('/factory/edge')
      expect(normalizeTopicPrefix('/usr/xxx/')).to.equal('/usr/xxx')
      expect(normalizeTopicPrefix('/')).to.equal('/')
      expect(() => normalizeTopicPrefix('telemetry/+/nodes')).to.throw(/wildcard/i)
      expect(() => normalizeTopicPrefix('telemetry/#')).to.throw(/wildcard/i)
      expect(() => normalizeTopicPrefix('telemetry/*/nodes')).to.throw(/wildcard/i)
    })

    it('normalizes consumer topic filters and rejects invalid wildcard placements', () => {
      expect(normalizeConsumerTopicFilter('')).to.equal('telemetry/nodes/*/metrics')
      expect(normalizeConsumerTopicFilter('///telemetry//nodes/*/metrics///')).to.equal('/telemetry/nodes/*/metrics')
      expect(normalizeConsumerTopicFilter('telemetry/nodes/prod-*/metrics')).to.equal('telemetry/nodes/prod-*/metrics')
      expect(normalizeConsumerTopicFilter('telemetry/nodes/#')).to.equal('telemetry/nodes/#')
      expect(normalizeConsumerTopicFilter('telemetry/nodes/**')).to.equal('telemetry/nodes/**')
      expect(() => normalizeConsumerTopicFilter('telemetry/#/metrics')).to.throw(/wildcard/i)
      expect(() => normalizeConsumerTopicFilter('telemetry/foo+/metrics')).to.throw(/wildcard/i)
      expect(() => normalizeConsumerTopicFilter('telemetry/**/metrics')).to.throw(/wildcard/i)
    })

    it('normalizes multiple consumer topic filters, deduplicates, defaults when empty, and validates wildcards', () => {
      expect(normalizeConsumerTopicFilters()).to.deep.equal(['telemetry/nodes/*/metrics'])
      expect(normalizeConsumerTopicFilters('')).to.deep.equal(['telemetry/nodes/*/metrics'])
      expect(normalizeConsumerTopicFilters('  , ; \n ')).to.deep.equal(['telemetry/nodes/*/metrics'])
      expect(normalizeConsumerTopicFilters([])).to.deep.equal(['telemetry/nodes/*/metrics'])
      expect(normalizeConsumerTopicFilters(['', '   '])).to.deep.equal(['telemetry/nodes/*/metrics'])
      expect(
        normalizeConsumerTopicFilters(
          '///telemetry/nodes/a/metrics///, telemetry/nodes/b/metrics; telemetry/nodes/a/metrics\nfactory/edge/#',
        ),
      ).to.deep.equal([
        '/telemetry/nodes/a/metrics',
        'telemetry/nodes/b/metrics',
        'telemetry/nodes/a/metrics',
        'factory/edge/#',
      ])
      expect(
        normalizeConsumerTopicFilters([
          ' telemetry/nodes/a/metrics , telemetry/nodes/b/metrics ',
          'telemetry/nodes/b/metrics;factory/edge/#\n///ops/nodes/prod-*/metrics///',
        ]),
      ).to.deep.equal([
        'telemetry/nodes/a/metrics',
        'telemetry/nodes/b/metrics',
        'factory/edge/#',
        '/ops/nodes/prod-*/metrics',
      ])
      expect(() => normalizeConsumerTopicFilters('telemetry/nodes/a/metrics, telemetry/#/metrics')).to.throw(
        /wildcard/i,
      )
      expect(() => normalizeConsumerTopicFilters(['telemetry/nodes/a/metrics', 'telemetry/foo+/metrics'])).to.throw(
        /wildcard/i,
      )
    })

    it('normalizes custom topic lists returning empty array when blank and validating wildcards', () => {
      expect(normalizeCustomTopicList()).to.deep.equal([])
      expect(normalizeCustomTopicList('')).to.deep.equal([])
      expect(normalizeCustomTopicList('  , ; \n ')).to.deep.equal([])
      expect(normalizeCustomTopicList([])).to.deep.equal([])
      expect(normalizeCustomTopicList(['', '   '])).to.deep.equal([])
      expect(normalizeCustomTopicList('///a/b/metrics///, c/d/#; a/b/metrics\n ops/prod-*/metrics')).to.deep.equal([
        '/a/b/metrics',
        'c/d/#',
        'a/b/metrics',
        'ops/prod-*/metrics',
      ])
      expect(normalizeCustomTopicList([' a/b/metrics , c/d/# ', 'c/d/#;ops/prod-*/metrics'])).to.deep.equal([
        'a/b/metrics',
        'c/d/#',
        'ops/prod-*/metrics',
      ])
      expect(() => normalizeCustomTopicList('a/b/metrics, telemetry/#/metrics')).to.throw(/wildcard/i)
      expect(() => normalizeCustomTopicList(['telemetry/foo+/metrics'])).to.throw(/wildcard/i)
    })

    it('builds deduplicated subscribe topics across multiple full and wildcard filters', () => {
      expect(
        buildSubscribeTopics([
          'telemetry/nodes/mac-01/metrics',
          'telemetry/nodes/mac-01/status',
          'telemetry/nodes/prod-*/metrics',
          'telemetry/nodes/*/metrics',
          'factory/edge/#',
          'factory/edge/**',
        ]),
      ).to.deep.equal([
        'telemetry/nodes/mac-01/metrics',
        'telemetry/nodes/mac-01/status',
        'telemetry/nodes/+/metrics',
        'telemetry/nodes/+/status',
        'factory/edge/#',
      ])
      expect(buildSubscribeTopics('ops/node-a/metrics, ops/node-b/metrics; ops/node-a/status')).to.deep.equal([
        'ops/node-a/metrics',
        'ops/node-a/status',
        'ops/node-b/metrics',
        'ops/node-b/status',
      ])
    })

    it('parses topics against string[] and comma-separated filter lists', () => {
      const filters = ['telemetry/nodes/mac-01/metrics', 'factory/east/nodes/prod-*/metrics', 'ops/edge/#']
      expect(parseMonitorTopic('telemetry/nodes/mac-01/metrics', filters)).to.deep.equal({
        nodeId: 'mac-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('factory/east/nodes/prod-9/status', filters)).to.deep.equal({
        nodeId: 'prod-9',
        kind: 'status',
      })
      expect(parseMonitorTopic('ops/edge/rack-1/box-2/metrics', filters)).to.deep.equal({
        nodeId: 'box-2',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('factory/east/nodes/dev-9/metrics', filters)).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/mac-02/metrics', filters)).to.equal(null)
      expect(parseMonitorTopic('ops/edge/box-1/metrics', 'telemetry/nodes/mac-01/metrics, ops/edge/#')).to.deep.equal({
        nodeId: 'box-1',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('other/box-1/metrics', 'telemetry/nodes/mac-01/metrics, ops/edge/#')).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/node-01/metrics', ['telemetry/#/metrics'])).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/node-01/metrics', [])).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/node-01/metrics', ['  '])).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/node-01/metrics', undefined)).to.deep.equal({
        nodeId: 'node-01',
        kind: 'metrics',
      })
    })

    it('builds metric, status, and subscribe topics across full, wildcard, glob, and prefix modes', () => {
      expect(buildMetricTopic('telemetry/nodes/', 'node-01')).to.equal('telemetry/nodes/node-01/metrics')
      expect(buildStatusTopic('/custom/prefix/', 'node-01')).to.equal('/custom/prefix/node-01/status')
      expect(buildSubscribeTopics('custom/prefix')).to.deep.equal(['custom/prefix/+/metrics', 'custom/prefix/+/status'])
      expect(buildSubscribeTopics('telemetry/nodes/mac-01/metrics')).to.deep.equal([
        'telemetry/nodes/mac-01/metrics',
        'telemetry/nodes/mac-01/status',
      ])
      expect(buildSubscribeTopics('telemetry/nodes/mac-01/status')).to.deep.equal([
        'telemetry/nodes/mac-01/metrics',
        'telemetry/nodes/mac-01/status',
      ])
      expect(buildSubscribeTopics('telemetry/nodes/*/metrics')).to.deep.equal([
        'telemetry/nodes/+/metrics',
        'telemetry/nodes/+/status',
      ])
      expect(buildSubscribeTopics('telemetry/nodes/prod-*/metrics')).to.deep.equal([
        'telemetry/nodes/+/metrics',
        'telemetry/nodes/+/status',
      ])
      expect(buildSubscribeTopics('telemetry/nodes/+/metrics')).to.deep.equal([
        'telemetry/nodes/+/metrics',
        'telemetry/nodes/+/status',
      ])
      expect(buildSubscribeTopics('telemetry/nodes/*')).to.deep.equal([
        'telemetry/nodes/+/metrics',
        'telemetry/nodes/+/status',
      ])
      expect(buildSubscribeTopics('telemetry/nodes/prod-*')).to.deep.equal([
        'telemetry/nodes/+/metrics',
        'telemetry/nodes/+/status',
      ])
      expect(buildSubscribeTopics('*/metrics')).to.deep.equal(['+/metrics', '+/status'])
      expect(buildSubscribeTopics('*')).to.deep.equal(['+/metrics', '+/status'])
      expect(buildSubscribeTopics('telemetry/nodes/#')).to.deep.equal(['telemetry/nodes/#'])
      expect(buildSubscribeTopics('telemetry/nodes/**')).to.deep.equal(['telemetry/nodes/#'])
      expect(buildSubscribeTopics('#')).to.deep.equal(['#'])
      expect(buildSubscribeTopics('**')).to.deep.equal(['#'])
      expect(buildSubscribeTopics('telemetry/prod-*/#')).to.deep.equal(['telemetry/+/#'])
      expect(buildSubscribeTopics('factory/*/nodes')).to.deep.equal([
        'factory/+/nodes/+/metrics',
        'factory/+/nodes/+/status',
      ])
      expect(() => buildMetricTopic('telemetry/nodes', 'bad/node')).to.throw(/Invalid nodeId/)
      expect(() => buildStatusTopic('telemetry/nodes', 'bad+node')).to.throw(/Invalid nodeId/)
    })

    it('parses metric and status topics including full topics, *, partial globs, +, #, **, and prefixes', () => {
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
      expect(parseMonitorTopic('telemetry/nodes/prod-01/metrics', 'telemetry/nodes/*/metrics')).to.deep.equal({
        nodeId: 'prod-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('telemetry/nodes/prod-01/metrics', 'telemetry/nodes/prod-*/metrics')).to.deep.equal({
        nodeId: 'prod-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('telemetry/nodes/dev-01/metrics', 'telemetry/nodes/prod-*/metrics')).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/prod-01/status', 'telemetry/nodes/prod-*')).to.deep.equal({
        nodeId: 'prod-01',
        kind: 'status',
      })
      expect(parseMonitorTopic('telemetry/nodes/dev-01/status', 'telemetry/nodes/prod-*')).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/edge-mac/metrics', 'telemetry/nodes/*-mac/metrics')).to.deep.equal({
        nodeId: 'edge-mac',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('telemetry/nodes/edge-win/metrics', 'telemetry/nodes/*-mac/metrics')).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/mac-01/metrics', 'telemetry/nodes/+/metrics')).to.deep.equal({
        nodeId: 'mac-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('factory/a/b/node_2/status', 'telemetry/nodes/#')).to.equal(null)
      expect(parseMonitorTopic('telemetry/nodes/a/node_2/status', 'telemetry/nodes/#')).to.deep.equal({
        nodeId: 'node_2',
        kind: 'status',
      })
      expect(parseMonitorTopic('telemetry/nodes/a/node_2/metrics', 'telemetry/nodes/**')).to.deep.equal({
        nodeId: 'node_2',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('any/deep/node_2/metrics', '#')).to.deep.equal({
        nodeId: 'node_2',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('factory/east/nodes/prod-9/metrics', 'factory/*/nodes/prod-*/metrics')).to.deep.equal({
        nodeId: 'prod-9',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('factory/east/nodes/dev-9/metrics', 'factory/*/nodes/prod-*/metrics')).to.equal(null)
      expect(parseMonitorTopic('mac-01/metrics', '*/metrics')).to.deep.equal({
        nodeId: 'mac-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('mac-01/status', '*')).to.deep.equal({
        nodeId: 'mac-01',
        kind: 'status',
      })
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
      expect(parseMonitorTopic('telemetry/nodes/node-01/metrics', 'telemetry/#/metrics')).to.equal(null)
      expect(parseMonitorTopic('onlyone', 'onlyone')).to.equal(null)
    })

    it('supports leading-slash prefixes on publish and subscribe consistently', () => {
      expect(buildMetricTopic('/usr/telemetry/nodes/', 'gateway-01')).to.equal(
        '/usr/telemetry/nodes/gateway-01/metrics',
      )
      expect(buildStatusTopic('/usr/telemetry/nodes', 'gateway-01')).to.equal('/usr/telemetry/nodes/gateway-01/status')

      // Leading slash must be preserved in subscribe topics sent to MQTT.
      expect(buildSubscribeTopics('/usr/telemetry/nodes')).to.deep.equal([
        '/usr/telemetry/nodes/+/metrics',
        '/usr/telemetry/nodes/+/status',
      ])
      expect(buildSubscribeTopics('/usr/telemetry/nodes/#')).to.deep.equal(['/usr/telemetry/nodes/#'])

      // Matching must distinguish "/usr/..." from "usr/..." like MQTT brokers do.
      expect(parseMonitorTopic('/usr/telemetry/nodes/gateway-01/metrics', '/usr/telemetry/nodes')).to.deep.equal({
        nodeId: 'gateway-01',
        kind: 'metrics',
      })
      expect(parseMonitorTopic('usr/telemetry/nodes/gateway-01/metrics', '/usr/telemetry/nodes')).to.equal(null)
      expect(parseMonitorTopic('/usr/telemetry/nodes/gateway-01/metrics', 'usr/telemetry/nodes')).to.equal(null)
      expect(parseMonitorTopic('/usr/telemetry/nodes/gateway-01/status', '/usr/telemetry/nodes/#')).to.deep.equal({
        nodeId: 'gateway-01',
        kind: 'status',
      })
      expect(parseMonitorTopic('/usr/telemetry/nodes/gateway-01/metrics', '#')).to.deep.equal({
        nodeId: 'gateway-01',
        kind: 'metrics',
      })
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
      ip: ' 192.168.1.10 ',
      ips: ['192.168.1.10', '2001:db8::10', '192.168.1.10', ''],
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
          ipv4s: ['192.168.1.10', '192.168.1.10'],
          ipv6: 'fe80::1',
          ipv6s: ['2001:db8::10', 'fe80::1'],
          mac: 'aa:bb:cc:dd:ee:ff',
          netmask: '255.255.255.0',
          cidr: '192.168.1.10/24',
          cidrs: ['192.168.1.10/24', '2001:db8::10/64', '192.168.1.10/24'],
          description: 'Ethernet',
          speedMbps: 1000,
          operStatus: 'up',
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
      expect(result?.ip).to.equal('192.168.1.10')
      expect(result?.ips).to.deep.equal(['192.168.1.10', '2001:db8::10'])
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
      expect(result?.network?.[0].ipv4s).to.deep.equal(['192.168.1.10'])
      expect(result?.network?.[0].ipv6s).to.deep.equal(['2001:db8::10', 'fe80::1'])
      expect(result?.network?.[0].netmask).to.equal('255.255.255.0')
      expect(result?.network?.[0].cidr).to.equal('192.168.1.10/24')
      expect(result?.network?.[0].cidrs).to.deep.equal(['192.168.1.10/24', '2001:db8::10/64'])
      expect(result?.network?.[0].description).to.equal('Ethernet')
      expect(result?.network?.[0].speedMbps).to.equal(1000)
      expect(result?.network?.[0].operStatus).to.equal('up')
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
      expect(validateMetricsPayload({ ...baseMetrics, gpus: 'not-an-array' })).to.equal(null)
    })

    it('validates multi-GPU metrics, derives VRAM usage, clamps percentages, and drops malformed items', () => {
      const result = validateMetricsPayload({
        ...baseMetrics,
        gpus: [
          {
            index: 0,
            name: ' NVIDIA RTX 4090 ',
            vendor: 'NVIDIA',
            usagePercent: 130,
            memoryTotalBytes: 24000,
            memoryUsedBytes: 6000,
            temperatureC: 67.44,
            powerDrawW: 210.56,
            powerLimitW: 450,
            fanSpeedPercent: -5,
            clockGraphicsMhz: 2520.6,
            clockMemoryMhz: 10500.2,
          },
          { index: 1, name: '' },
          null,
          {
            name: 'AMD MI250',
            usagePercent: 80,
            memoryTotalBytes: 64000,
            memoryUsedBytes: 32000,
          },
        ],
      })
      expect(result?.gpus).to.have.lengthOf(2)
      expect(result?.gpus?.[0]).to.deep.equal({
        index: 0,
        name: 'NVIDIA RTX 4090',
        vendor: 'NVIDIA',
        usagePercent: 100,
        memoryTotalBytes: 24000,
        memoryUsedBytes: 6000,
        memoryFreeBytes: 18000,
        memoryUsagePercent: 25,
        temperatureC: 67.4,
        powerDrawW: 210.6,
        powerLimitW: 450,
        fanSpeedPercent: 0,
        clockGraphicsMhz: 2521,
        clockMemoryMhz: 10500,
      })
      expect(result?.gpus?.[1]).to.deep.equal({
        index: 3,
        name: 'AMD MI250',
        usagePercent: 80,
        memoryTotalBytes: 64000,
        memoryUsedBytes: 32000,
        memoryFreeBytes: 32000,
        memoryUsagePercent: 50,
      })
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

  describe('pickSystemDisk', () => {
    it('picks C: on Windows, / on POSIX, and falls back gracefully', () => {
      expect(pickSystemDisk(undefined, 'win32')).to.equal(null)
      expect(pickSystemDisk([], 'darwin')).to.equal(null)

      const winDisks = [
        { mount: 'D:', totalBytes: 100, usedBytes: 80, freeBytes: 20, usagePercent: 80 },
        { mount: 'c:\\', totalBytes: 100, usedBytes: 42, freeBytes: 58, usagePercent: 42 },
      ]
      expect(pickSystemDisk(winDisks, 'win32')).to.deep.equal({ mount: 'c:\\', usagePercent: 42 })

      const winFallback = [{ mount: 'D:', totalBytes: 100, usedBytes: 60, freeBytes: 40, usagePercent: 60 }]
      expect(pickSystemDisk(winFallback, 'win32')).to.deep.equal({ mount: 'D:', usagePercent: 60 })

      const posixDisks = [
        { mount: '/data', totalBytes: 100, usedBytes: 70, freeBytes: 30, usagePercent: 70 },
        { mount: '/', totalBytes: 100, usedBytes: 35, freeBytes: 65, usagePercent: 35 },
      ]
      expect(pickSystemDisk(posixDisks, 'linux')).to.deep.equal({ mount: '/', usagePercent: 35 })
      expect(pickSystemDisk(posixDisks, 'darwin')).to.deep.equal({ mount: '/', usagePercent: 35 })
      expect(pickSystemDisk([posixDisks[0]], 'linux')).to.deep.equal({ mount: '/data', usagePercent: 70 })
    })

    it('counts unique active ports per protocol and validates ports payload field', () => {
      expect(countActivePorts(undefined)).to.deep.equal({ total: 0, tcp: 0, udp: 0, entries: 0 })
      expect(countActivePorts([])).to.deep.equal({ total: 0, tcp: 0, udp: 0, entries: 0 })
      expect(
        countActivePorts([
          { protocol: 'tcp', address: '0.0.0.0', port: 80, state: 'LISTEN', pid: 10 },
          { protocol: 'tcp', address: '::', port: 80, state: 'LISTEN', pid: 10 },
          { protocol: 'tcp', address: '127.0.0.1', port: 53, state: 'LISTEN', pid: 20 },
          { protocol: 'udp', address: '127.0.0.1', port: 53, state: 'UNCONN', pid: 20 },
        ]),
      ).to.deep.equal({ total: 3, tcp: 2, udp: 1, entries: 4 })

      const base = {
        schemaVersion: MONITOR_SCHEMA_VERSION,
        ts: 1_700_000_000_000,
        nodeId: 'win-01',
        hostname: 'WIN-01',
        platform: 'win32',
        osVersion: 'Windows Server 2016',
        arch: 'x64',
        source: 'local',
        intervalSec: 3,
        uptimeSec: 100,
      }

      expect(validateMetricsPayload({ ...base, ports: 'bad' })).to.equal(null)

      const overflow = Array.from({ length: MAX_COLLECTED_PORTS + 10 }, (_, i) => ({
        protocol: 'TCP',
        address: '0.0.0.0',
        port: (i % 60000) + 1,
        state: 'LISTEN',
        pid: i,
        processName: `svc-${i}`,
        processPath: `C:\\Program Files\\Svc\\svc-${i}.exe`,
      }))
      const validated = validateMetricsPayload({
        ...base,
        ports: [
          { protocol: 'tcp', address: '0.0.0.0', port: 0, pid: 1 },
          { protocol: 'tcp', address: '0.0.0.0', port: 70000, pid: 1 },
          { protocol: 'sctp', address: '0.0.0.0', port: 8080, pid: 1 },
          { protocol: ' TCP ', address: '  ', port: 1883, state: ' LISTEN ', pid: -1, processName: '  emqx  ' },
          ...overflow,
        ],
      })
      expect(validated).to.not.equal(null)
      expect(validated?.ports).to.have.lengthOf(MAX_COLLECTED_PORTS)
      expect(validated?.ports?.[0]).to.deep.equal({
        protocol: 'tcp',
        address: '*',
        port: 1883,
        state: 'LISTEN',
        processName: 'emqx',
      })
    })
  })

  describe('mergeNodeHistoryPoints', () => {
    const pt = (ts: number, cpu = 10) => ({
      ts,
      cpuPercent: cpu,
      cpuUserPercent: null,
      cpuSystemPercent: null,
      memPercent: 50,
      memUsedBytes: 100,
      memAvailableBytes: 100,
      swapUsedBytes: null,
      rxBytesPerSec: 0,
      txBytesPerSec: 0,
      maxDiskPercent: null,
      maxGpuPercent: null,
      diskReadBytesPerSec: 0,
      diskWriteBytesPerSec: 0,
      diskTotalBytesPerSec: 0,
      diskIops: 0,
      processCount: null,
      threadCount: null,
      tcpEstablished: null,
      tcpTimeWait: null,
      processorQueueLength: null,
      netErrorsTotal: 0,
    })

    it('appends in-order points, sorts out-of-order points, and caps realtime mode at 60 points', () => {
      const merged = mergeNodeHistoryPoints([pt(1000), pt(2000)], [pt(3000)], 0)
      expect(merged.map((p) => p.ts)).to.deep.equal([1000, 2000, 3000])

      const sorted = mergeNodeHistoryPoints([pt(1000), pt(3000)], [pt(2000)], 0)
      expect(sorted.map((p) => p.ts)).to.deep.equal([1000, 2000, 3000])

      const many = Array.from({ length: 75 }, (_, i) => pt(i * 1000))
      const capped = mergeNodeHistoryPoints(many, [pt(80000)], 0)
      expect(capped).to.have.lengthOf(60)
      expect(capped[0].ts).to.equal(16000)
      expect(capped[59].ts).to.equal(80000)
    })

    it('prunes points outside the time window and honors maxPoints', () => {
      const now = 10 * 60 * 1000
      const oldPt = pt(now - 2 * 60 * 1000)
      const freshPt = pt(now - 30 * 1000)
      const newestPt = pt(now)

      const trimmed = mergeNodeHistoryPoints([oldPt, freshPt], [newestPt], 1, now)
      expect(trimmed.map((p) => p.ts)).to.deep.equal([freshPt.ts, newestPt.ts])

      const maxCapped = mergeNodeHistoryPoints(
        [pt(now - 4000), pt(now - 3000)],
        [pt(now - 2000), pt(now - 1000)],
        5,
        now,
        3,
      )
      expect(maxCapped.map((p) => p.ts)).to.deep.equal([now - 3000, now - 2000, now - 1000])
    })
  })
})

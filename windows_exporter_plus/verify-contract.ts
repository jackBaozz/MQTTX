// Run from the repository root using ts-node -P tsconfig.commonjs.json.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { decryptMonitorPayload, isEncryptedMonitorEnvelope } from '../src/utils/monitorCrypto'
import {
  DEFAULT_MONITOR_SUBSCRIBE_TOPIC,
  parseMonitorTopic,
  validateMetricsPayload,
  validateStatusPayload,
} from '../src/utils/monitorProtocol'

const output = execFileSync('go', ['test', '-v', '-count=1', '-run', '^TestMQTT$', './internal/publisher'], {
  cwd: __dirname,
  encoding: 'utf8',
})
const messages = output.split(/\r?\n/).filter((line) => line.startsWith('CONTRACT '))
assert.equal(messages.length, 8)
const ivs = new Set<string>()
for (const line of messages) {
  const match = /^CONTRACT (\w+) (\S+) (.+)$/.exec(line)
  assert(match)
  const [, kind, topic, raw] = match
  const parsed = parseMonitorTopic(topic, DEFAULT_MONITOR_SUBSCRIBE_TOPIC)
  assert.equal(parsed?.nodeId, 'win-01')
  assert.equal(parsed?.kind, kind === 'metrics' ? 'metrics' : 'status')
  let data = JSON.parse(raw)
  if (isEncryptedMonitorEnvelope(data)) {
    ivs.add(data.iv)
    data = JSON.parse(decryptMonitorPayload(data, 'contract-test'))
  }
  assert.equal(data.nodeId, parsed.nodeId)
  if (kind === 'metrics') {
    const metrics = validateMetricsPayload(data)
    assert.equal(metrics?.platform, 'win32')
    assert.equal(metrics?.hostname, '测试机')
    assert.equal(metrics?.cpu?.usagePercent, 80)
    assert.equal(metrics?.memory?.usedBytes, 700)
    assert.equal(metrics?.ports?.[0]?.port, 1883)
    assert.equal(metrics?.ports?.[0]?.processName, '测试.exe')
    assert.equal(metrics?.ports?.[0]?.processPath, 'C:\\服务\\测试.exe')
    assert.deepEqual(metrics?.diskIo, [
      { device: '0 C:', readBytesPerSec: 4096, writeBytesPerSec: 2048, totalBytesPerSec: 6144, iops: 123.5 },
    ])
    assert.equal(metrics?.load?.processorQueueLength, 2)
    assert.equal(metrics?.cpu?.irqPercent, 0.5)
    assert.deepEqual(metrics?.cpu?.perCoreUsagePercent, [13, 88])
    assert.equal(metrics?.memory?.swapUsagePercent, 25)
    assert.equal(metrics?.network?.[0]?.rxPacketsTotal, 123)
    assert.equal(metrics?.network?.[0]?.cidr, '10.0.0.1/24')
    assert.deepEqual(metrics?.gpus, [
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 4090',
        vendor: 'NVIDIA',
        uuid: 'GPU-1234',
        pciBusId: '00000000:01:00.0',
        driverVersion: '551.86',
        usagePercent: 42.5,
        memoryUtilizationPercent: 30,
        memoryTotalBytes: 24564 * 1024 * 1024,
        memoryUsedBytes: 6141 * 1024 * 1024,
        memoryFreeBytes: 18423 * 1024 * 1024,
        memoryUsagePercent: 25,
        temperatureC: 62.5,
        powerDrawW: 180.5,
        powerLimitW: 450,
        fanSpeedPercent: 45,
        clockGraphicsMhz: 2520,
        clockMemoryMhz: 10501,
      },
    ])
  } else {
    assert.equal(validateStatusPayload(data)?.status, kind)
  }
}
assert.equal(ivs.size, 4)
process.stdout.write('MQTTX accepted 4 plain and 4 encrypted packets.\n')

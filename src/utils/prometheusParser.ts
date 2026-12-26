import {
  DEFAULT_INTERVAL_SEC,
  MONITOR_SCHEMA_VERSION,
  MonitorCpuMetric,
  MonitorDiskMetric,
  MonitorMemoryMetric,
  MonitorMetricsPayload,
  MonitorNetworkMetric,
  MonitorPlatform,
  ProducerMetricToggles,
} from '@/utils/monitorProtocol'

export interface PrometheusSample {
  name: string
  labels: Record<string, string>
  value: number
}

export interface PrometheusBaseline {
  ts: number
  cpuIdle: number
  cpuTotal: number
  netCounters: Record<string, { rx: number; tx: number }>
}

const VIRTUAL_FS_TYPES = new Set([
  'tmpfs',
  'devtmpfs',
  'overlay',
  'squashfs',
  'proc',
  'sysfs',
  'cgroup',
  'cgroup2',
  'autofs',
  'mqueue',
  'debugfs',
  'tracefs',
  'fusectl',
  'pstore',
  'securityfs',
  'nsfs',
  'ramfs',
  'rpc_pipefs',
])

const unescapeLabelValue = (raw: string): string =>
  raw.replace(/\\([\\n"])/g, (_match, ch: string) => {
    if (ch === 'n') return '\n'
    return ch
  })

const parseLabels = (raw: string): Record<string, string> => {
  const labels: Record<string, string> = {}
  const pattern = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(raw)) !== null) {
    labels[match[1]] = unescapeLabelValue(match[2])
  }
  return labels
}

/** Parses Prometheus exposition text format into numeric samples (skips comments, NaN, and ±Inf). */
export const parsePrometheusText = (text: string): PrometheusSample[] => {
  const samples: PrometheusSample[] = []
  if (typeof text !== 'string' || !text) return samples

  const lines = text.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    const match = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+(\S+)(?:\s+\S+)?$/)
    if (!match) continue

    const [, name, labelStr, valueStr] = match
    if (valueStr === 'NaN' || valueStr === '+Inf' || valueStr === '-Inf' || valueStr === 'Inf') {
      continue
    }
    const value = Number(valueStr)
    if (!Number.isFinite(value)) continue

    samples.push({
      name,
      labels: labelStr ? parseLabels(labelStr) : {},
      value,
    })
  }
  return samples
}

const sumByName = (samples: PrometheusSample[], name: string, pred?: (s: PrometheusSample) => boolean): number => {
  let total = 0
  for (const sample of samples) {
    if (sample.name === name && (!pred || pred(sample))) {
      total += sample.value
    }
  }
  return total
}

const firstByName = (samples: PrometheusSample[], name: string): PrometheusSample | undefined =>
  samples.find((s) => s.name === name)

const toPercent = (used: number, total: number): number => {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.min(100, Math.max(0, Number(((used / total) * 100).toFixed(1))))
}

export interface MapPrometheusOptions {
  nodeId: string
  nowMs?: number
  intervalSec?: number
  baseline?: PrometheusBaseline
  toggles?: ProducerMetricToggles
}

/** Normalizes windows_exporter or node_exporter samples into a MonitorMetricsPayload. */
export const mapPrometheusToMetrics = (
  samples: PrometheusSample[],
  options: MapPrometheusOptions,
): { payload: MonitorMetricsPayload; nextBaseline: PrometheusBaseline } => {
  const nowMs = options.nowMs ?? Date.now()
  const intervalSec = options.intervalSec ?? DEFAULT_INTERVAL_SEC
  const toggles: ProducerMetricToggles = options.toggles ?? {
    cpu: true,
    memory: true,
    disks: true,
    network: true,
  }
  const prev = options.baseline
  const elapsedSec = prev && nowMs > prev.ts ? (nowMs - prev.ts) / 1000 : 0

  const isWindows = samples.some((s) => s.name.startsWith('windows_'))
  const platform: MonitorPlatform = isWindows
    ? 'win32'
    : samples.some((s) => s.name.startsWith('node_'))
      ? 'linux'
      : 'unknown'

  let hostname = options.nodeId
  let osVersion = ''
  let arch = ''
  let uptimeSec = 0

  if (isWindows) {
    const csHost = firstByName(samples, 'windows_cs_hostname')
    if (csHost?.labels.hostname) hostname = csHost.labels.hostname
    const osInfo = firstByName(samples, 'windows_os_info')
    if (osInfo?.labels.product) osVersion = osInfo.labels.product
    else if (osInfo?.labels.version) osVersion = `Windows ${osInfo.labels.version}`
    const bootTime = firstByName(samples, 'windows_system_system_up_time')
    if (bootTime) {
      uptimeSec = Math.max(0, Math.floor(nowMs / 1000 - bootTime.value))
    }
  } else {
    const uname = firstByName(samples, 'node_uname_info')
    if (uname?.labels.nodename) hostname = uname.labels.nodename
    if (uname?.labels.machine) arch = uname.labels.machine
    if (uname?.labels.release) osVersion = `${uname.labels.sysname || 'Linux'} ${uname.labels.release}`
    const bootTime = firstByName(samples, 'node_boot_time_seconds')
    if (bootTime) {
      uptimeSec = Math.max(0, Math.floor(nowMs / 1000 - bootTime.value))
    }
  }

  // CPU
  const cpuMetricName = isWindows ? 'windows_cpu_time_total' : 'node_cpu_seconds_total'
  const cpuSamples = samples.filter((s) => s.name === cpuMetricName)
  const coreSet = new Set(cpuSamples.map((s) => s.labels.core ?? s.labels.cpu ?? '').filter(Boolean))
  const cpuTotal = cpuSamples.reduce((sum, s) => sum + s.value, 0)
  const cpuIdle = cpuSamples.filter((s) => s.labels.mode === 'idle').reduce((sum, s) => sum + s.value, 0)

  let cpu: MonitorCpuMetric | undefined
  if (toggles.cpu && cpuSamples.length > 0) {
    let usagePercent = 0
    if (prev && cpuTotal > prev.cpuTotal && cpuIdle >= prev.cpuIdle) {
      const deltaTotal = cpuTotal - prev.cpuTotal
      const deltaIdle = cpuIdle - prev.cpuIdle
      usagePercent = toPercent(Math.max(0, deltaTotal - deltaIdle), deltaTotal)
    }
    cpu = {
      usagePercent,
      cores: coreSet.size || (isWindows ? (firstByName(samples, 'windows_cs_logical_processors')?.value ?? 0) : 0),
    }
  }

  // Memory
  let memory: MonitorMemoryMetric | undefined
  if (toggles.memory) {
    const totalBytes = isWindows
      ? sumByName(samples, 'windows_cs_physical_memory_bytes')
      : sumByName(samples, 'node_memory_MemTotal_bytes')
    const availableBytes = isWindows
      ? sumByName(samples, 'windows_os_physical_memory_free_bytes')
      : sumByName(samples, 'node_memory_MemAvailable_bytes')
    if (totalBytes > 0) {
      const clampedAvail = Math.min(totalBytes, Math.max(0, availableBytes))
      const usedBytes = Math.max(0, totalBytes - clampedAvail)
      memory = {
        totalBytes,
        usedBytes,
        availableBytes: clampedAvail,
        usagePercent: toPercent(usedBytes, totalBytes),
      }
    }
  }

  // Disks
  let disks: MonitorDiskMetric[] | undefined
  if (toggles.disks) {
    const list: MonitorDiskMetric[] = []
    if (isWindows) {
      const sizes = new Map<string, number>()
      const frees = new Map<string, number>()
      for (const s of samples) {
        const vol = s.labels.volume
        if (!vol || vol === '_Total' || vol.startsWith('HarddiskVolume')) continue
        if (s.name === 'windows_logical_disk_size_bytes') sizes.set(vol, s.value)
        if (s.name === 'windows_logical_disk_free_bytes') frees.set(vol, s.value)
      }
      for (const [mount, totalBytes] of sizes.entries()) {
        if (totalBytes <= 0) continue
        const freeBytes = Math.min(totalBytes, Math.max(0, frees.get(mount) ?? 0))
        const usedBytes = Math.max(0, totalBytes - freeBytes)
        list.push({
          mount,
          totalBytes,
          usedBytes,
          freeBytes,
          usagePercent: toPercent(usedBytes, totalBytes),
        })
      }
    } else {
      const sizes = new Map<string, { total: number; fsType?: string }>()
      const avails = new Map<string, number>()
      for (const s of samples) {
        const mount = s.labels.mountpoint
        const fsType = s.labels.fstype ?? ''
        if (!mount || VIRTUAL_FS_TYPES.has(fsType)) continue
        if (s.name === 'node_filesystem_size_bytes') sizes.set(mount, { total: s.value, fsType: fsType || undefined })
        if (s.name === 'node_filesystem_avail_bytes') avails.set(mount, s.value)
      }
      for (const [mount, info] of sizes.entries()) {
        if (info.total <= 0) continue
        const freeBytes = Math.min(info.total, Math.max(0, avails.get(mount) ?? 0))
        const usedBytes = Math.max(0, info.total - freeBytes)
        list.push({
          mount,
          ...(info.fsType ? { fsType: info.fsType } : {}),
          totalBytes: info.total,
          usedBytes,
          freeBytes,
          usagePercent: toPercent(usedBytes, info.total),
        })
      }
    }
    disks = list
  }

  // Network
  const nextNetCounters: Record<string, { rx: number; tx: number }> = {}
  const rxMap = new Map<string, number>()
  const txMap = new Map<string, number>()
  if (isWindows) {
    for (const s of samples) {
      const nic = s.labels.nic
      if (!nic) continue
      if (s.name === 'windows_net_bytes_received_total') rxMap.set(nic, s.value)
      if (s.name === 'windows_net_bytes_sent_total') txMap.set(nic, s.value)
    }
  } else {
    for (const s of samples) {
      const dev = s.labels.device
      if (!dev || dev === 'lo') continue
      if (s.name === 'node_network_receive_bytes_total') rxMap.set(dev, s.value)
      if (s.name === 'node_network_transmit_bytes_total') txMap.set(dev, s.value)
    }
  }

  const nicNames = new Set([...rxMap.keys(), ...txMap.keys()])
  const networkList: MonitorNetworkMetric[] = []
  for (const name of nicNames) {
    const rxTotalBytes = rxMap.get(name) ?? 0
    const txTotalBytes = txMap.get(name) ?? 0
    nextNetCounters[name] = { rx: rxTotalBytes, tx: txTotalBytes }

    const prevNic = prev?.netCounters[name]
    const rxBytesPerSec =
      prevNic && elapsedSec > 0 && rxTotalBytes >= prevNic.rx ? Math.round((rxTotalBytes - prevNic.rx) / elapsedSec) : 0
    const txBytesPerSec =
      prevNic && elapsedSec > 0 && txTotalBytes >= prevNic.tx ? Math.round((txTotalBytes - prevNic.tx) / elapsedSec) : 0

    networkList.push({
      name,
      rxBytesPerSec,
      txBytesPerSec,
      rxTotalBytes,
      txTotalBytes,
    })
  }

  const payload: MonitorMetricsPayload = {
    schemaVersion: MONITOR_SCHEMA_VERSION,
    ts: nowMs,
    nodeId: options.nodeId,
    hostname,
    platform,
    osVersion,
    arch,
    source: 'prometheus',
    intervalSec,
    uptimeSec,
    ...(cpu ? { cpu } : {}),
    ...(memory ? { memory } : {}),
    ...(disks !== undefined ? { disks } : {}),
    ...(toggles.network ? { network: networkList } : {}),
  }

  return {
    payload,
    nextBaseline: {
      ts: nowMs,
      cpuIdle,
      cpuTotal,
      netCounters: nextNetCounters,
    },
  }
}

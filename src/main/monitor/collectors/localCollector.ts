import { execFile } from 'child_process'
import os from 'os'
import {
  DEFAULT_INTERVAL_SEC,
  MONITOR_SCHEMA_VERSION,
  MonitorCpuMetric,
  MonitorDiskIoMetric,
  MonitorDiskMetric,
  MonitorFileDescriptorMetric,
  MonitorLoadMetric,
  MonitorMemoryMetric,
  MonitorMetricsPayload,
  MonitorNetworkMetric,
  MonitorPlatform,
  MonitorProcessMetric,
  MonitorSocketMetric,
  ProducerMetricToggles,
} from '@/utils/monitorProtocol'

export interface RawNetCounterSample {
  name: string
  ip?: string
  ipv6?: string
  mac?: string
  rxTotalBytes: number
  txTotalBytes: number
  rxPacketsTotal?: number
  txPacketsTotal?: number
  rxErrorsTotal?: number
  txErrorsTotal?: number
}

export interface InterfaceMeta {
  ip?: string
  ipv6?: string
  mac?: string
}

export interface RawDiskIoSample {
  device: string
  xfrs: number
  totalBytes: number
}

const COMMAND_TIMEOUT_MS = 4500
const COMMAND_MAX_BUFFER = 4 * 1024 * 1024

const MAC_EXCLUDED_MOUNTS = new Set([
  '/dev',
  '/System/Volumes/VM',
  '/System/Volumes/Preboot',
  '/System/Volumes/Update',
  '/System/Volumes/xarts',
  '/System/Volumes/iSCPreboot',
  '/System/Volumes/Hardware',
])

const WINDOWS_COMBINED_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
  '$ErrorActionPreference = "SilentlyContinue"',
  '$disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID, FileSystem, Size, FreeSpace)',
  '$diskIo = @(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -ne "_Total" } | Select-Object Name, DiskReadBytesPersec, DiskWriteBytesPersec, DiskBytesPersec, DiskTransfersPersec)',
  '$net = @(Get-NetAdapterStatistics | Select-Object Name, ReceivedBytes, SentBytes, ReceivedUnicastPackets, SentUnicastPackets, ReceivedPacketErrors, OutboundPacketErrors)',
  'if ($net.Count -eq 0) { $net = @(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface | Select-Object Name, BytesReceivedPersec, BytesSentPersec, PacketsReceivedPersec, PacketsSentPersec, PacketsReceivedErrors, PacketsOutboundErrors) }',
  '$swap = @(Get-CimInstance Win32_PageFileUsage | Select-Object AllocatedBaseSize, CurrentUsage)',
  '$osInfo = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1 NumberOfProcesses',
  '$perfSys = Get-CimInstance Win32_PerfFormattedData_PerfOS_System | Select-Object -First 1 Threads, ProcessorQueueLength',
  '$sockets = @(Get-NetTCPConnection | Group-Object State | Select-Object Name, Count)',
  '@{ disks = $disks; diskIo = $diskIo; network = $net; swap = $swap; system = @{ processes = $osInfo.NumberOfProcesses; threads = $perfSys.Threads; queue = $perfSys.ProcessorQueueLength }; sockets = $sockets } | ConvertTo-Json -Depth 5 -Compress',
].join('; ')

const clampPercent = (used: number, total: number): number => {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.min(100, Math.max(0, Number(((used / total) * 100).toFixed(1))))
}

const round2 = (value: number): number => (Number.isFinite(value) ? Math.max(0, Number(value.toFixed(2))) : 0)

const execFileAsync = (file: string, args: string[], options: { timeout?: number; windowsHide?: boolean } = {}) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
        maxBuffer: COMMAND_MAX_BUFFER,
        windowsHide: options.windowsHide ?? true,
      },
      (err, stdout) => {
        if (err) return reject(err)
        resolve(String(stdout ?? ''))
      },
    )
  })

/** Computes rich CPU metrics (overall breakdown, model, speed, and per-core utilization). */
export const computeCpuMetrics = (prev: os.CpuInfo[] | null, curr: os.CpuInfo[]): MonitorCpuMetric => {
  const first = curr[0]
  const base: MonitorCpuMetric = {
    usagePercent: 0,
    cores: curr.length,
    ...(first?.model ? { model: first.model.trim() } : {}),
    ...(first?.speed ? { speedMhz: first.speed } : {}),
  }
  if (!prev || prev.length === 0 || curr.length === 0) {
    return base
  }
  const count = Math.min(prev.length, curr.length)
  let deltaUser = 0
  let deltaSys = 0
  let deltaIdle = 0
  let deltaIrq = 0
  let deltaTotal = 0
  const perCoreUsagePercent: number[] = []

  for (let i = 0; i < count; i++) {
    const p = prev[i].times
    const c = curr[i].times
    const pTotal = p.user + p.nice + p.sys + p.idle + p.irq
    const cTotal = c.user + c.nice + c.sys + c.idle + c.irq
    if (cTotal < pTotal || c.idle < p.idle) {
      perCoreUsagePercent.push(0)
      continue
    }
    const coreTotal = cTotal - pTotal
    const coreIdle = c.idle - p.idle
    perCoreUsagePercent.push(coreTotal > 0 ? clampPercent(Math.max(0, coreTotal - coreIdle), coreTotal) : 0)

    deltaUser += Math.max(0, c.user - p.user + (c.nice - p.nice))
    deltaSys += Math.max(0, c.sys - p.sys)
    deltaIdle += Math.max(0, coreIdle)
    deltaIrq += Math.max(0, c.irq - p.irq)
    deltaTotal += coreTotal
  }

  if (deltaTotal <= 0) {
    return { ...base, perCoreUsagePercent }
  }

  return {
    ...base,
    usagePercent: clampPercent(Math.max(0, deltaTotal - deltaIdle), deltaTotal),
    userPercent: clampPercent(deltaUser, deltaTotal),
    systemPercent: clampPercent(deltaSys, deltaTotal),
    idlePercent: clampPercent(deltaIdle, deltaTotal),
    irqPercent: clampPercent(deltaIrq, deltaTotal),
    perCoreUsagePercent,
  }
}

/** Computes CPU utilization percentage from two snapshots of `os.cpus()`. */
export const computeCpuUsagePercent = (prev: os.CpuInfo[] | null, curr: os.CpuInfo[]): number =>
  computeCpuMetrics(prev, curr).usagePercent

/** Parses macOS `vm_stat` output using the reported page size (16384 on Apple Silicon, 4096 on Intel). */
export const parseMacVmStat = (output: string, totalBytes: number): MonitorMemoryMetric => {
  const safeTotal = Math.max(0, Number.isFinite(totalBytes) ? totalBytes : 0)
  const pageSizeMatch = output.match(/page size of (\d+) bytes/i)
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096

  const readPages = (label: string): number => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = output.match(new RegExp(`${escaped}:\\s+(\\d+)`, 'i'))
    return match ? Number(match[1]) : 0
  }

  const freeBytes = readPages('Pages free') * pageSize
  const activeBytes = readPages('Pages active') * pageSize
  const wiredBytes = readPages('Pages wired down') * pageSize
  const compressedBytes = readPages('Pages occupied by compressor') * pageSize
  const cachedBytes = readPages('File-backed pages') * pageSize

  const usedBytes = Math.min(safeTotal, Math.max(0, activeBytes + wiredBytes + compressedBytes))
  const availableBytes = Math.max(0, safeTotal - usedBytes)

  return {
    totalBytes: safeTotal,
    usedBytes,
    availableBytes,
    usagePercent: clampPercent(usedBytes, safeTotal),
    freeBytes,
    cachedBytes,
    activeBytes,
    wiredBytes,
    compressedBytes,
  }
}

const parseUnitBytes = (valueStr: string, unit: string): number => {
  const value = Number(valueStr)
  if (!Number.isFinite(value) || value < 0) return 0
  const u = unit.toUpperCase()
  if (u === 'K') return Math.round(value * 1024)
  if (u === 'M') return Math.round(value * 1024 * 1024)
  if (u === 'G') return Math.round(value * 1024 * 1024 * 1024)
  if (u === 'T') return Math.round(value * 1024 * 1024 * 1024 * 1024)
  return Math.round(value)
}

/** Parses macOS `sysctl -n vm.swapusage` output into byte counts and usage percentage. */
export const parseMacSwapUsage = (
  output: string,
): Pick<MonitorMemoryMetric, 'swapTotalBytes' | 'swapUsedBytes' | 'swapFreeBytes' | 'swapUsagePercent'> | null => {
  if (!output || typeof output !== 'string') return null
  const totalMatch = output.match(/total\s*=\s*([0-9.]+)([KMGT]?)/i)
  const usedMatch = output.match(/used\s*=\s*([0-9.]+)([KMGT]?)/i)
  const freeMatch = output.match(/free\s*=\s*([0-9.]+)([KMGT]?)/i)
  if (!totalMatch) return null

  const swapTotalBytes = parseUnitBytes(totalMatch[1], totalMatch[2])
  const swapUsedBytes = usedMatch ? parseUnitBytes(usedMatch[1], usedMatch[2]) : 0
  const swapFreeBytes = freeMatch
    ? parseUnitBytes(freeMatch[1], freeMatch[2])
    : Math.max(0, swapTotalBytes - swapUsedBytes)
  return {
    swapTotalBytes,
    swapUsedBytes,
    swapFreeBytes,
    swapUsagePercent: clampPercent(swapUsedBytes, swapTotalBytes),
  }
}

/** Parses POSIX `df -kP` (6-column) or macOS `df -kPi` (9-column with inodes), filtering pseudo/utility volumes. */
export const parseDfPosix = (output: string): MonitorDiskMetric[] => {
  const lines = output.split(/\r?\n/).slice(1)
  const disks: MonitorDiskMetric[] = []
  const seenMounts = new Set<string>()

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    const inodeMatch = line.match(/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/)
    const basicMatch = inodeMatch ? null : line.match(/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/)
    const match = inodeMatch || basicMatch
    if (!match) continue

    const filesystem = match[1]
    const blocksKbStr = match[2]
    const usedKbStr = match[3]
    const availKbStr = match[4]
    const mount = inodeMatch ? match[7] : match[5]
    if (!filesystem.startsWith('/dev/')) continue
    if (MAC_EXCLUDED_MOUNTS.has(mount)) continue
    if (seenMounts.has(mount)) continue
    seenMounts.add(mount)

    const totalBytes = Number(blocksKbStr) * 1024
    const usedBytes = Number(usedKbStr) * 1024
    const freeBytes = Number(availKbStr) * 1024
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue

    const disk: MonitorDiskMetric = {
      mount,
      totalBytes,
      usedBytes,
      freeBytes,
      usagePercent: clampPercent(usedBytes, totalBytes),
    }

    if (inodeMatch) {
      const inodesUsed = Number(inodeMatch[5])
      const inodesFree = Number(inodeMatch[6])
      if (Number.isFinite(inodesUsed) && Number.isFinite(inodesFree)) {
        const inodesTotal = inodesUsed + inodesFree
        disk.inodesUsed = inodesUsed
        disk.inodesFree = inodesFree
        disk.inodesTotal = inodesTotal
        disk.inodesUsagePercent = clampPercent(inodesUsed, inodesTotal)
      }
    }

    disks.push(disk)
  }
  return disks
}

/** Parses macOS `iostat -d -I -c 1` cumulative disk transfer counters. */
export const parseMacIostat = (output: string): RawDiskIoSample[] => {
  if (!output || typeof output !== 'string') return []
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length < 3) return []

  const devices = lines[0].split(/\s+/).filter(Boolean)
  const values = lines[2].split(/\s+/).filter(Boolean)
  const samples: RawDiskIoSample[] = []
  for (let i = 0; i < devices.length; i++) {
    const baseIdx = i * 3
    if (baseIdx + 2 >= values.length) break
    const xfrs = Number(values[baseIdx + 1])
    const mb = Number(values[baseIdx + 2])
    if (!Number.isFinite(xfrs) || !Number.isFinite(mb) || xfrs < 0 || mb < 0) continue
    samples.push({
      device: devices[i],
      xfrs,
      totalBytes: Math.round(mb * 1024 * 1024),
    })
  }
  return samples
}

/** Converts cumulative macOS disk I/O counters into throughput and IOPS rates (0 on first sample or wrap). */
export const computeDiskIoRates = (
  samples: RawDiskIoSample[],
  prevCounters: Record<string, { xfrs: number; totalBytes: number }>,
  elapsedSec: number,
): { metrics: MonitorDiskIoMetric[]; nextCounters: Record<string, { xfrs: number; totalBytes: number }> } => {
  const nextCounters: Record<string, { xfrs: number; totalBytes: number }> = {}
  const metrics: MonitorDiskIoMetric[] = samples.map((sample) => {
    nextCounters[sample.device] = { xfrs: sample.xfrs, totalBytes: sample.totalBytes }
    const prev = prevCounters[sample.device]
    const totalBytesPerSec =
      prev && elapsedSec > 0 && sample.totalBytes >= prev.totalBytes
        ? Math.round((sample.totalBytes - prev.totalBytes) / elapsedSec)
        : 0
    const iops = prev && elapsedSec > 0 && sample.xfrs >= prev.xfrs ? round2((sample.xfrs - prev.xfrs) / elapsedSec) : 0
    return {
      device: sample.device,
      totalBytesPerSec,
      iops,
    }
  })
  return { metrics, nextCounters }
}

/** Parses macOS `netstat -ibn` `<Link#>` rows (handles both 10-column and 11-column rows). */
export const parseMacNetstat = (
  output: string,
  ipMap: Record<string, string>,
  ifaceMetaMap?: Record<string, InterfaceMeta>,
): RawNetCounterSample[] => {
  const lines = output.split(/\r?\n/).slice(1)
  const result: RawNetCounterSample[] = []
  const seen = new Set<string>()

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || !line.includes('<Link#')) continue
    const tokens = line.split(/\s+/)
    if (tokens.length < 10) continue

    const name = tokens[0]
    if (!name || name === 'lo0' || name.endsWith('*') || seen.has(name)) continue
    seen.add(name)

    const rxPacketsTotal = Number(tokens[tokens.length - 7])
    const rxErrorsTotal = Number(tokens[tokens.length - 6])
    const rxTotalBytes = Number(tokens[tokens.length - 5])
    const txPacketsTotal = Number(tokens[tokens.length - 4])
    const txErrorsTotal = Number(tokens[tokens.length - 3])
    const txTotalBytes = Number(tokens[tokens.length - 2])
    if (!Number.isFinite(rxTotalBytes) || !Number.isFinite(txTotalBytes)) continue

    const meta = ifaceMetaMap?.[name]
    const ip = ipMap[name] ?? meta?.ip
    if (!ip && rxTotalBytes === 0 && txTotalBytes === 0) continue

    result.push({
      name,
      ...(ip ? { ip } : {}),
      ...(meta?.ipv6 ? { ipv6: meta.ipv6 } : {}),
      ...(meta?.mac ? { mac: meta.mac } : {}),
      rxTotalBytes,
      txTotalBytes,
      ...(Number.isFinite(rxPacketsTotal) && rxPacketsTotal >= 0 ? { rxPacketsTotal } : {}),
      ...(Number.isFinite(txPacketsTotal) && txPacketsTotal >= 0 ? { txPacketsTotal } : {}),
      ...(Number.isFinite(rxErrorsTotal) && rxErrorsTotal >= 0 ? { rxErrorsTotal } : {}),
      ...(Number.isFinite(txErrorsTotal) && txErrorsTotal >= 0 ? { txErrorsTotal } : {}),
    })
  }
  return result
}

/** Parses macOS `netstat -an -p tcp` output into TCP socket state counts. */
export const parseMacTcpStates = (output: string): MonitorSocketMetric => {
  const counts: MonitorSocketMetric = {
    tcpEstablished: 0,
    tcpListen: 0,
    tcpTimeWait: 0,
    tcpCloseWait: 0,
    tcpSynSent: 0,
    tcpTotal: 0,
  }
  if (!output || typeof output !== 'string') return counts
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('tcp')) continue
    const tokens = line.split(/\s+/)
    const state = tokens[tokens.length - 1]
    counts.tcpTotal += 1
    if (state === 'ESTABLISHED') counts.tcpEstablished += 1
    else if (state === 'LISTEN') counts.tcpListen += 1
    else if (state === 'TIME_WAIT') counts.tcpTimeWait += 1
    else if (state === 'CLOSE_WAIT') counts.tcpCloseWait += 1
    else if (state === 'SYN_SENT') counts.tcpSynSent += 1
  }
  return counts
}

/** Parses macOS `ps -A -o stat=` output into process counts. */
export const parseMacProcesses = (output: string): MonitorProcessMetric => {
  let total = 0
  let running = 0
  let blocked = 0
  if (output && typeof output === 'string') {
    for (const rawLine of output.split(/\r?\n/)) {
      const state = rawLine.trim()
      if (!state) continue
      total += 1
      if (state.startsWith('R')) running += 1
      else if (state.startsWith('U')) blocked += 1
    }
  }
  return { total, running, blocked }
}

/** Parses macOS `sysctl -n kern.num_files kern.maxfiles` output. */
export const parseMacFileDescriptors = (output: string): MonitorFileDescriptorMetric | null => {
  if (!output || typeof output !== 'string') return null
  const numbers = output
    .trim()
    .split(/\s+/)
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
  if (numbers.length < 2) return null
  const [allocated, maximum] = numbers
  return {
    allocated: Math.floor(allocated),
    maximum: Math.floor(maximum),
    usagePercent: clampPercent(allocated, maximum),
  }
}

const toArray = <T>(value: T | T[] | null | undefined): T[] => {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

const toFiniteNumber = (value: unknown): number => {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : 0
}

const hasFiniteNumber = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0

export interface ParsedWindowsSystem {
  disks: MonitorDiskMetric[]
  diskIo: MonitorDiskIoMetric[]
  network: RawNetCounterSample[]
  swap: Pick<MonitorMemoryMetric, 'swapTotalBytes' | 'swapUsedBytes' | 'swapFreeBytes' | 'swapUsagePercent'> | null
  processes: MonitorProcessMetric | null
  processorQueueLength?: number
  sockets: MonitorSocketMetric | null
}

/** Parses the UTF-8 JSON emitted by the combined Windows PowerShell CIM/NetAdapter query. */
export const parseWindowsSystemJson = (
  rawJson: string,
  ipMap: Record<string, string>,
  ifaceMetaMap?: Record<string, InterfaceMeta>,
): ParsedWindowsSystem => {
  const empty: ParsedWindowsSystem = {
    disks: [],
    diskIo: [],
    network: [],
    swap: null,
    processes: null,
    sockets: null,
  }
  const cleaned = rawJson.replace(/^\uFEFF/, '').trim()
  if (!cleaned) return empty

  const parsed = JSON.parse(cleaned) as {
    disks?: Record<string, unknown> | Array<Record<string, unknown>>
    diskIo?: Record<string, unknown> | Array<Record<string, unknown>>
    network?: Record<string, unknown> | Array<Record<string, unknown>>
    swap?: Record<string, unknown> | Array<Record<string, unknown>>
    system?: Record<string, unknown>
    sockets?: Record<string, unknown> | Array<Record<string, unknown>>
  }

  const disks: MonitorDiskMetric[] = []
  for (const item of toArray(parsed?.disks)) {
    const mount = typeof item?.DeviceID === 'string' ? item.DeviceID.trim() : ''
    const totalBytes = toFiniteNumber(item?.Size)
    const freeBytes = Math.min(totalBytes, toFiniteNumber(item?.FreeSpace))
    if (!mount || totalBytes <= 0) continue
    const usedBytes = Math.max(0, totalBytes - freeBytes)
    const fsType = typeof item?.FileSystem === 'string' && item.FileSystem.trim() ? item.FileSystem.trim() : undefined
    disks.push({
      mount,
      ...(fsType ? { fsType } : {}),
      totalBytes,
      usedBytes,
      freeBytes,
      usagePercent: clampPercent(usedBytes, totalBytes),
    })
  }

  const diskIo: MonitorDiskIoMetric[] = []
  for (const item of toArray(parsed?.diskIo)) {
    const device = typeof item?.Name === 'string' ? item.Name.trim() : ''
    if (!device || device === '_Total') continue
    const readBytesPerSec = toFiniteNumber(item.DiskReadBytesPersec)
    const writeBytesPerSec = toFiniteNumber(item.DiskWriteBytesPersec)
    const totalBytesPerSec = hasFiniteNumber(item.DiskBytesPersec)
      ? toFiniteNumber(item.DiskBytesPersec)
      : readBytesPerSec + writeBytesPerSec
    const iops = toFiniteNumber(item.DiskTransfersPersec)
    diskIo.push({
      device,
      readBytesPerSec,
      writeBytesPerSec,
      totalBytesPerSec,
      iops,
    })
  }

  const network: RawNetCounterSample[] = []
  for (const item of toArray(parsed?.network)) {
    const name = typeof item?.Name === 'string' ? item.Name.trim() : ''
    if (!name) continue
    const rxTotalBytes = toFiniteNumber(item.ReceivedBytes ?? item.BytesReceivedPersec)
    const txTotalBytes = toFiniteNumber(item.SentBytes ?? item.BytesSentPersec)
    const rxPacketsTotal = hasFiniteNumber(item.ReceivedUnicastPackets ?? item.PacketsReceivedPersec)
      ? toFiniteNumber(item.ReceivedUnicastPackets ?? item.PacketsReceivedPersec)
      : undefined
    const txPacketsTotal = hasFiniteNumber(item.SentUnicastPackets ?? item.PacketsSentPersec)
      ? toFiniteNumber(item.SentUnicastPackets ?? item.PacketsSentPersec)
      : undefined
    const rxErrorsTotal = hasFiniteNumber(item.ReceivedPacketErrors ?? item.PacketsReceivedErrors)
      ? toFiniteNumber(item.ReceivedPacketErrors ?? item.PacketsReceivedErrors)
      : undefined
    const txErrorsTotal = hasFiniteNumber(item.OutboundPacketErrors ?? item.PacketsOutboundErrors)
      ? toFiniteNumber(item.OutboundPacketErrors ?? item.PacketsOutboundErrors)
      : undefined
    const meta = ifaceMetaMap?.[name]
    const ip = ipMap[name] ?? meta?.ip
    if (!ip && rxTotalBytes === 0 && txTotalBytes === 0) continue
    network.push({
      name,
      ...(ip ? { ip } : {}),
      ...(meta?.ipv6 ? { ipv6: meta.ipv6 } : {}),
      ...(meta?.mac ? { mac: meta.mac } : {}),
      rxTotalBytes,
      txTotalBytes,
      ...(rxPacketsTotal !== undefined ? { rxPacketsTotal } : {}),
      ...(txPacketsTotal !== undefined ? { txPacketsTotal } : {}),
      ...(rxErrorsTotal !== undefined ? { rxErrorsTotal } : {}),
      ...(txErrorsTotal !== undefined ? { txErrorsTotal } : {}),
    })
  }

  let swap: ParsedWindowsSystem['swap'] = null
  const swapRows = toArray(parsed?.swap)
  if (swapRows.length > 0) {
    let totalMb = 0
    let usedMb = 0
    for (const row of swapRows) {
      totalMb += toFiniteNumber(row.AllocatedBaseSize)
      usedMb += toFiniteNumber(row.CurrentUsage)
    }
    if (totalMb > 0) {
      const swapTotalBytes = Math.round(totalMb * 1024 * 1024)
      const swapUsedBytes = Math.min(swapTotalBytes, Math.round(usedMb * 1024 * 1024))
      const swapFreeBytes = Math.max(0, swapTotalBytes - swapUsedBytes)
      swap = {
        swapTotalBytes,
        swapUsedBytes,
        swapFreeBytes,
        swapUsagePercent: clampPercent(swapUsedBytes, swapTotalBytes),
      }
    }
  }

  let processes: MonitorProcessMetric | null = null
  let processorQueueLength: number | undefined
  if (parsed?.system && typeof parsed.system === 'object') {
    const procCount = parsed.system.processes
    const threadCount = parsed.system.threads
    const queue = parsed.system.queue
    if (hasFiniteNumber(procCount)) {
      processes = {
        total: Math.floor(toFiniteNumber(procCount)),
        ...(hasFiniteNumber(threadCount) ? { threads: Math.floor(toFiniteNumber(threadCount)) } : {}),
      }
    }
    if (hasFiniteNumber(queue)) {
      processorQueueLength = Math.floor(toFiniteNumber(queue))
    }
  }

  let sockets: MonitorSocketMetric | null = null
  const socketRows = toArray(parsed?.sockets)
  if (socketRows.length > 0) {
    sockets = {
      tcpEstablished: 0,
      tcpListen: 0,
      tcpTimeWait: 0,
      tcpCloseWait: 0,
      tcpSynSent: 0,
      tcpTotal: 0,
    }
    for (const row of socketRows) {
      const stateName = typeof row?.Name === 'string' ? row.Name.trim().toLowerCase() : ''
      const count = Math.floor(toFiniteNumber(row?.Count))
      sockets.tcpTotal += count
      if (stateName === 'established') sockets.tcpEstablished += count
      else if (stateName === 'listen') sockets.tcpListen += count
      else if (stateName === 'timewait') sockets.tcpTimeWait += count
      else if (stateName === 'closewait') sockets.tcpCloseWait += count
      else if (stateName === 'synsent') sockets.tcpSynSent += count
    }
  }

  return { disks, diskIo, network, swap, processes, processorQueueLength, sockets }
}

/** Backwards-compatible helper exposing disks and network counters from Windows PowerShell JSON. */
export const parseWindowsDiskAndNetJson = (
  rawJson: string,
  ipMap: Record<string, string>,
): { disks: MonitorDiskMetric[]; network: RawNetCounterSample[] } => {
  const full = parseWindowsSystemJson(rawJson, ipMap)
  return { disks: full.disks, network: full.network }
}

export interface NetCounterState {
  rx: number
  tx: number
  rxPackets?: number
  txPackets?: number
}

/** Converts cumulative network byte & packet counters into per-second rates (counter wraps yield 0). */
export const computeNetworkRates = (
  samples: RawNetCounterSample[],
  prevCounters: Record<string, NetCounterState>,
  elapsedSec: number,
): { metrics: MonitorNetworkMetric[]; nextCounters: Record<string, NetCounterState> } => {
  const nextCounters: Record<string, NetCounterState> = {}
  const metrics: MonitorNetworkMetric[] = samples.map((sample) => {
    nextCounters[sample.name] = {
      rx: sample.rxTotalBytes,
      tx: sample.txTotalBytes,
      rxPackets: sample.rxPacketsTotal,
      txPackets: sample.txPacketsTotal,
    }
    const prev = prevCounters[sample.name]
    const rxBytesPerSec =
      prev && elapsedSec > 0 && sample.rxTotalBytes >= prev.rx
        ? Math.round((sample.rxTotalBytes - prev.rx) / elapsedSec)
        : 0
    const txBytesPerSec =
      prev && elapsedSec > 0 && sample.txTotalBytes >= prev.tx
        ? Math.round((sample.txTotalBytes - prev.tx) / elapsedSec)
        : 0
    const rxPacketsPerSec =
      sample.rxPacketsTotal !== undefined &&
      prev?.rxPackets !== undefined &&
      elapsedSec > 0 &&
      sample.rxPacketsTotal >= prev.rxPackets
        ? Math.round((sample.rxPacketsTotal - prev.rxPackets) / elapsedSec)
        : sample.rxPacketsTotal !== undefined
          ? 0
          : undefined
    const txPacketsPerSec =
      sample.txPacketsTotal !== undefined &&
      prev?.txPackets !== undefined &&
      elapsedSec > 0 &&
      sample.txPacketsTotal >= prev.txPackets
        ? Math.round((sample.txPacketsTotal - prev.txPackets) / elapsedSec)
        : sample.txPacketsTotal !== undefined
          ? 0
          : undefined
    return {
      name: sample.name,
      ...(sample.ip ? { ip: sample.ip } : {}),
      ...(sample.ipv6 ? { ipv6: sample.ipv6 } : {}),
      ...(sample.mac ? { mac: sample.mac } : {}),
      rxBytesPerSec,
      txBytesPerSec,
      rxTotalBytes: sample.rxTotalBytes,
      txTotalBytes: sample.txTotalBytes,
      ...(rxPacketsPerSec !== undefined ? { rxPacketsPerSec } : {}),
      ...(txPacketsPerSec !== undefined ? { txPacketsPerSec } : {}),
      ...(sample.rxPacketsTotal !== undefined ? { rxPacketsTotal: sample.rxPacketsTotal } : {}),
      ...(sample.txPacketsTotal !== undefined ? { txPacketsTotal: sample.txPacketsTotal } : {}),
      ...(sample.rxErrorsTotal !== undefined ? { rxErrorsTotal: sample.rxErrorsTotal } : {}),
      ...(sample.txErrorsTotal !== undefined ? { txErrorsTotal: sample.txErrorsTotal } : {}),
    }
  })
  return { metrics, nextCounters }
}

const collectInterfaceMaps = (): { ipMap: Record<string, string>; metaMap: Record<string, InterfaceMeta> } => {
  const ipMap: Record<string, string> = {}
  const metaMap: Record<string, InterfaceMeta> = {}
  const interfaces = os.networkInterfaces()
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!addresses) continue
    const ipv4 = addresses.find((addr) => addr.family === 'IPv4' && !addr.internal)
    const ipv6 = addresses.find((addr) => addr.family === 'IPv6' && !addr.internal)
    const mac = addresses.find((addr) => addr.mac && addr.mac !== '00:00:00:00:00:00')?.mac
    if (ipv4?.address) ipMap[name] = ipv4.address
    metaMap[name] = {
      ...(ipv4?.address ? { ip: ipv4.address } : {}),
      ...(ipv6?.address ? { ipv6: ipv6.address } : {}),
      ...(mac ? { mac } : {}),
    }
  }
  return { ipMap, metaMap }
}

const readOsVersion = (): string => {
  const maybeVersion = (os as unknown as { version?: () => string }).version
  if (typeof maybeVersion === 'function') {
    const version = maybeVersion()
    if (version) return version
  }
  return `${os.type()} ${os.release()}`
}

export interface LocalCollectOptions {
  nodeId: string
  intervalSec?: number
  toggles?: ProducerMetricToggles
}

/** Collects full host metrics on macOS and Windows (Win10+ / Server 2016+) without native C++ addons. */
export class LocalCollector {
  private prevCpus: os.CpuInfo[] | null = null
  private prevNetCounters: Record<string, NetCounterState> = {}
  private prevDiskIoCounters: Record<string, { xfrs: number; totalBytes: number }> = {}
  private prevTs = 0
  private cachedOsVersion = ''

  public async collect(options: LocalCollectOptions): Promise<MonitorMetricsPayload> {
    const now = Date.now()
    const elapsedSec = this.prevTs > 0 && now > this.prevTs ? (now - this.prevTs) / 1000 : 0
    const toggles: ProducerMetricToggles = options.toggles ?? {
      cpu: true,
      memory: true,
      disks: true,
      network: true,
    }
    const platform: MonitorPlatform =
      process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'unknown'

    if (!this.cachedOsVersion) {
      this.cachedOsVersion = readOsVersion()
    }

    const uptimeSec = Math.floor(os.uptime())
    const bootTimeSec = Math.max(0, Math.floor(now / 1000 - uptimeSec))
    const kernelVersion = os.release()

    const cpus = os.cpus()
    const cpu: MonitorCpuMetric | undefined = toggles.cpu ? computeCpuMetrics(this.prevCpus, cpus) : undefined
    this.prevCpus = cpus

    const totalMem = os.totalmem()
    let memory: MonitorMemoryMetric | undefined
    let disks: MonitorDiskMetric[] | undefined
    let diskIo: MonitorDiskIoMetric[] | undefined
    let rawNet: RawNetCounterSample[] = []
    let load: MonitorLoadMetric | undefined
    let sockets: MonitorSocketMetric | undefined
    let processes: MonitorProcessMetric | undefined
    let fileDescriptors: MonitorFileDescriptorMetric | undefined

    const { ipMap, metaMap } = toggles.network ? collectInterfaceMaps() : { ipMap: {}, metaMap: {} }

    if (platform === 'darwin') {
      const [load1, load5, load15] = os.loadavg()
      load = {
        load1: round2(load1),
        load5: round2(load5),
        load15: round2(load15),
      }
      const [vmStatOut, swapOut, dfOut, iostatOut, netstatOut, tcpOut, psOut, fdOut] = await Promise.all([
        toggles.memory ? execFileAsync('vm_stat', []).catch(() => '') : Promise.resolve(''),
        toggles.memory ? execFileAsync('sysctl', ['-n', 'vm.swapusage']).catch(() => '') : Promise.resolve(''),
        toggles.disks ? execFileAsync('df', ['-kPi']).catch(() => '') : Promise.resolve(''),
        toggles.disks ? execFileAsync('iostat', ['-d', '-I', '-c', '1']).catch(() => '') : Promise.resolve(''),
        toggles.network ? execFileAsync('netstat', ['-ibn']).catch(() => '') : Promise.resolve(''),
        toggles.network ? execFileAsync('netstat', ['-an', '-p', 'tcp']).catch(() => '') : Promise.resolve(''),
        execFileAsync('ps', ['-A', '-o', 'stat=']).catch(() => ''),
        execFileAsync('sysctl', ['-n', 'kern.num_files', 'kern.maxfiles']).catch(() => ''),
      ])
      if (toggles.memory) {
        if (vmStatOut) {
          memory = parseMacVmStat(vmStatOut, totalMem)
        } else {
          const freeBytes = os.freemem()
          const usedBytes = Math.max(0, totalMem - freeBytes)
          memory = {
            totalBytes: totalMem,
            usedBytes,
            availableBytes: freeBytes,
            freeBytes,
            usagePercent: clampPercent(usedBytes, totalMem),
          }
        }
        const swap = parseMacSwapUsage(swapOut)
        if (swap) {
          memory = { ...memory, ...swap }
        }
      }
      if (toggles.disks) {
        disks = dfOut ? parseDfPosix(dfOut) : []
        const rawIo = iostatOut ? parseMacIostat(iostatOut) : []
        if (rawIo.length > 0) {
          const ratedIo = computeDiskIoRates(rawIo, this.prevDiskIoCounters, elapsedSec)
          diskIo = ratedIo.metrics
          this.prevDiskIoCounters = ratedIo.nextCounters
        }
      }
      if (toggles.network) {
        rawNet = netstatOut ? parseMacNetstat(netstatOut, ipMap, metaMap) : []
        if (tcpOut) {
          sockets = parseMacTcpStates(tcpOut)
        }
      }
      if (psOut) {
        processes = parseMacProcesses(psOut)
      }
      const fd = parseMacFileDescriptors(fdOut)
      if (fd) {
        fileDescriptors = fd
      }
    } else if (platform === 'win32') {
      if (toggles.memory) {
        const freeBytes = os.freemem()
        const usedBytes = Math.max(0, totalMem - freeBytes)
        memory = {
          totalBytes: totalMem,
          usedBytes,
          availableBytes: freeBytes,
          freeBytes,
          usagePercent: clampPercent(usedBytes, totalMem),
        }
      }
      try {
        const jsonOut = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_COMBINED_SCRIPT],
          { windowsHide: true, timeout: COMMAND_TIMEOUT_MS },
        )
        const parsed = parseWindowsSystemJson(jsonOut, ipMap, metaMap)
        if (toggles.disks) {
          disks = parsed.disks
          if (parsed.diskIo.length > 0) diskIo = parsed.diskIo
        }
        if (toggles.network) {
          rawNet = parsed.network
          if (parsed.sockets) sockets = parsed.sockets
        }
        if (toggles.memory && parsed.swap && memory) {
          memory = { ...memory, ...parsed.swap }
        }
        if (parsed.processes) processes = parsed.processes
        if (parsed.processorQueueLength !== undefined) {
          load = {
            load1: 0,
            load5: 0,
            load15: 0,
            processorQueueLength: parsed.processorQueueLength,
          }
        }
      } catch {
        if (toggles.disks) disks = []
        rawNet = []
      }
    } else if (toggles.memory) {
      const freeBytes = os.freemem()
      const usedBytes = Math.max(0, totalMem - freeBytes)
      memory = {
        totalBytes: totalMem,
        usedBytes,
        availableBytes: freeBytes,
        freeBytes,
        usagePercent: clampPercent(usedBytes, totalMem),
      }
    }

    let network: MonitorNetworkMetric[] | undefined
    if (toggles.network) {
      const rated = computeNetworkRates(rawNet, this.prevNetCounters, elapsedSec)
      network = rated.metrics
      this.prevNetCounters = rated.nextCounters
    }
    this.prevTs = now

    return {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      ts: now,
      nodeId: options.nodeId,
      hostname: os.hostname(),
      platform,
      osVersion: this.cachedOsVersion,
      arch: os.arch(),
      source: 'local',
      intervalSec: options.intervalSec ?? DEFAULT_INTERVAL_SEC,
      uptimeSec,
      bootTimeSec,
      kernelVersion,
      ...(cpu ? { cpu } : {}),
      ...(load ? { load } : {}),
      ...(memory ? { memory } : {}),
      ...(disks !== undefined ? { disks } : {}),
      ...(diskIo !== undefined ? { diskIo } : {}),
      ...(network !== undefined ? { network } : {}),
      ...(sockets ? { sockets } : {}),
      ...(processes ? { processes } : {}),
      ...(fileDescriptors ? { fileDescriptors } : {}),
    }
  }
}

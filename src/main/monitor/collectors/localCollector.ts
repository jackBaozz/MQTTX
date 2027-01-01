import { ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process'
import * as fs from 'fs'
import os from 'os'
import path from 'path'
import {
  DEFAULT_INTERVAL_SEC,
  DEFAULT_PRODUCER_METRIC_TOGGLES,
  MONITOR_SCHEMA_VERSION,
  MonitorCpuMetric,
  MonitorDiskIoMetric,
  MonitorDiskMetric,
  MonitorFileDescriptorMetric,
  MonitorGpuMetric,
  MonitorLoadMetric,
  MonitorMemoryMetric,
  MonitorMetricsPayload,
  MonitorNetworkMetric,
  MonitorPlatform,
  MonitorPortMetric,
  MonitorProcessMetric,
  MonitorSocketMetric,
  ProducerMetricToggles,
  isLinkLocalIpv6,
  isPreferredIpv4,
  stripIpv6Scope,
} from '@/utils/monitorProtocol'
import { PORTS_CACHE_TTL_MS, collectLinuxPorts, collectMacPorts, collectWindowsPorts } from './portCollector'

export { isLinkLocalIpv6, isPreferredIpv4, stripIpv6Scope }
export {
  attachProcessInfoToPorts,
  buildWindowsProcessLookupScript,
  collectLinuxPorts,
  collectMacPorts,
  collectWindowsPorts,
  normalizeAndDedupePorts,
  parseLinuxProcNetPorts,
  parseLinuxSsPorts,
  parseMacNetstatPorts,
  parseMacPsCommMap,
  parseWindowsNetstatPorts,
  parseWindowsPortsJson,
  parseWindowsProcessMapJson,
  type ProcessLookupInfo,
} from './portCollector'

export interface RawNetCounterSample {
  name: string
  ip?: string
  ipv4s?: string[]
  ipv6?: string
  ipv6s?: string[]
  mac?: string
  netmask?: string
  cidr?: string
  cidrs?: string[]
  description?: string
  speedMbps?: number
  operStatus?: 'up' | 'down' | 'unknown'
  rxTotalBytes: number
  txTotalBytes: number
  rxPacketsTotal?: number
  txPacketsTotal?: number
  rxErrorsTotal?: number
  txErrorsTotal?: number
}

export interface InterfaceMeta {
  ip?: string
  ipv4s?: string[]
  ipv6?: string
  ipv6s?: string[]
  mac?: string
  netmask?: string
  cidr?: string
  cidrs?: string[]
  description?: string
  speedMbps?: number
  operStatus?: 'up' | 'down' | 'unknown'
}

export interface RawDiskIoSample {
  device: string
  xfrs: number
  totalBytes: number
}

export interface RawLinuxDiskstatSample {
  device: string
  readSectors: number
  writeSectors: number
  ios: number
}

export interface LinuxDiskIoState {
  readSectors: number
  writeSectors: number
  ios: number
}

const COMMAND_TIMEOUT_MS = 4500
const WINDOWS_COLD_TIMEOUT_MS = 12000
const WINDOWS_WARM_TIMEOUT_MS = 6000
const COMMAND_MAX_BUFFER = 4 * 1024 * 1024
const LINUX_SECTOR_BYTES = 512
const WINDOWS_MAX_VALID_BPS = 1e15
const MIB_BYTES = 1024 * 1024
const NVIDIA_SMI_RETRY_COOLDOWN_MS = 60_000
const NVIDIA_SMI_ARGS = [
  '--query-gpu=index,uuid,pci.bus_id,name,driver_version,utilization.gpu,utilization.memory,memory.total,memory.used,memory.free,temperature.gpu,power.draw,power.limit,fan.speed,clocks.current.graphics,clocks.current.memory',
  '--format=csv,noheader,nounits',
]

const LINUX_VIRTUAL_DRM_DRIVERS = new Set([
  'ast',
  'mgag200',
  'bochs',
  'cirrus',
  'qxl',
  'virtio_gpu',
  'vmwgfx',
  'simpledrm',
  'vgem',
  'vkms',
  'udl',
  'hyperv_fb',
  'vboxvideo',
])

const PCI_VENDOR_NAMES: Record<string, string> = {
  '0x1002': 'AMD',
  '0x10de': 'NVIDIA',
  '0x8086': 'Intel',
  '0x1ed5': 'Moore Threads',
  '0x19e5': 'Huawei',
}

const VIRTUAL_ADAPTER_PATTERNS = [
  'microsoft basic display',
  'microsoft remote display',
  'hyper-v video',
  'vmware svga',
  'virtualbox',
  'citrix',
  'parsec',
  'aspeed',
  'matrox',
  'qxl',
  'red hat',
  'standard vga',
  'rdpdd',
  'orayidddriver',
  'iddsampledriver',
  'luminoncore',
  'bochs',
  'cirrus',
]

const MAC_EXCLUDED_MOUNTS = new Set([
  '/dev',
  '/System/Volumes/VM',
  '/System/Volumes/Preboot',
  '/System/Volumes/Update',
  '/System/Volumes/xarts',
  '/System/Volumes/iSCPreboot',
  '/System/Volumes/Hardware',
])

const LINUX_VIRTUAL_FS_TYPES = new Set([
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
  'devpts',
  'hugetlbfs',
  'efivarfs',
  'binfmt_misc',
])

const WINDOWS_DRIVE_LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('')

// Pure-.NET-first query for PowerShell 5.1+ / Windows Server 2016+ (avoids slow NetAdapter/NetTCPIP module imports).
// Optional CIM perf queries are isolated in individual try/catch blocks so failures never drop disks or NICs.
const WINDOWS_COMBINED_SCRIPT = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '$disks = @()',
  'foreach ($d in [System.IO.DriveInfo]::GetDrives()) { try { if ($d.DriveType -eq [System.IO.DriveType]::Fixed -and $d.IsReady) { $disks += [pscustomobject]@{ DeviceID = ($d.Name.TrimEnd("\\")); FileSystem = $d.DriveFormat; Size = [int64]$d.TotalSize; FreeSpace = [int64]$d.AvailableFreeSpace; VolumeLabel = $d.VolumeLabel } } } catch {} }',
  'if ($disks.Count -eq 0) { try { $disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID, FileSystem, Size, FreeSpace) } catch {} }',
  '$net = @()',
  'try { foreach ($ni in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) { try { if ($ni.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) { continue }; $st = $ni.OperationalStatus.ToString(); $v4 = @(); $v6 = @(); $cidrs = @(); $netmask = ""; $props = $null; try { $props = $ni.GetIPProperties() } catch {}; if ($props) { foreach ($ua in $props.UnicastAddresses) { $addr = $ua.Address; $pl = $null; try { $pl = $ua.PrefixLength } catch {}; if ($addr.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork) { $ipStr = $addr.IPAddressToString; $v4 += $ipStr; if ($pl -ne $null -and $pl -ge 0) { $cidrs += ("{0}/{1}" -f $ipStr, $pl) }; if (-not $netmask -and $ua.IPv4Mask) { try { $netmask = $ua.IPv4Mask.IPAddressToString } catch {} } } elseif ($addr.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetworkV6) { $ipStr = ($addr.IPAddressToString -replace "%.*$", ""); $v6 += $ipStr; if ($pl -ne $null -and $pl -ge 0) { $cidrs += ("{0}/{1}" -f $ipStr, $pl) } } } }; $desc = if ($ni.Description) { $ni.Description } else { "" }; $isPseudo = ($ni.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Tunnel) -or ($ni.Name -match "(?i)(isatap|teredo)") -or ($desc -match "(?i)(isatap|teredo)"); $macBytes = $null; try { $macBytes = $ni.GetPhysicalAddress().GetAddressBytes() } catch {}; $mac = if ($macBytes -and $macBytes.Length -eq 6) { ($macBytes | ForEach-Object { "{0:x2}" -f $_ }) -join ":" } else { "" }; $rx = 0L; $tx = 0L; $rxP = $null; $txP = $null; $rxE = $null; $txE = $null; $stats = $null; try { $stats = $ni.GetIPStatistics() } catch { try { $stats = $ni.GetIPv4Statistics() } catch {} }; if ($stats) { $rx = [int64]$stats.BytesReceived; $tx = [int64]$stats.BytesSent; $rxP = [int64]$stats.UnicastPacketsReceived; $txP = [int64]$stats.UnicastPacketsSent; $rxE = [int64]$stats.IncomingPacketsWithErrors; $txE = [int64]$stats.OutgoingPacketsWithErrors }; if ($isPseudo -and $v4.Count -eq 0 -and $v6.Count -eq 0 -and $rx -eq 0 -and $tx -eq 0) { continue }; $net += [pscustomobject]@{ Name = $ni.Name; Description = $desc; Status = $st; Speed = [int64]$ni.Speed; Mac = $mac; Netmask = $netmask; IPv4 = $v4; IPv6 = $v6; CIDRs = $cidrs; ReceivedBytes = $rx; SentBytes = $tx; ReceivedUnicastPackets = $rxP; SentUnicastPackets = $txP; ReceivedPacketErrors = $rxE; OutboundPacketErrors = $txE } } catch {} } } catch {}',
  'if ($net.Count -eq 0) { try { $net = @(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface | Select-Object Name, BytesReceivedPersec, BytesSentPersec, PacketsReceivedPersec, PacketsSentPersec, PacketsReceivedErrors, PacketsOutboundErrors) } catch {} }',
  '$sockets = @()',
  'try { $gp = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties(); $sc = @{}; foreach ($c in $gp.GetActiveTcpConnections()) { $k = $c.State.ToString(); $sc[$k] = [int]$sc[$k] + 1 }; $lsn = @($gp.GetActiveTcpListeners()).Count; if ($lsn -gt 0) { $sc["Listen"] = [int]$sc["Listen"] + $lsn }; foreach ($key in $sc.Keys) { $sockets += [pscustomobject]@{ Name = $key; Count = $sc[$key] } } } catch {}',
  '$procCount = $null; $threadCount = 0; $hasThreads = $false',
  'try { $procs = [System.Diagnostics.Process]::GetProcesses(); $procCount = $procs.Length; foreach ($p in $procs) { try { $threadCount += $p.Threads.Count; $hasThreads = $true } catch {} finally { try { $p.Dispose() } catch {} } } } catch {}',
  '$diskIo = @()',
  'try { $diskIo = @(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -ne "_Total" } | Select-Object Name, DiskReadBytesPersec, DiskWriteBytesPersec, DiskBytesPersec, DiskTransfersPersec) } catch {}',
  '$swap = @()',
  'try { $swap = @(Get-CimInstance Win32_PageFileUsage | Select-Object AllocatedBaseSize, CurrentUsage) } catch {}',
  '$queue = $null',
  'try { $psObj = Get-CimInstance Win32_PerfFormattedData_PerfOS_System | Select-Object -First 1 ProcessorQueueLength; if ($psObj) { $queue = $psObj.ProcessorQueueLength } } catch {}',
  '$sys = @{ processes = $procCount; threads = if ($hasThreads) { $threadCount } else { $null }; queue = $queue }',
  '$gpus = @(); $vram64 = @{}',
  'try { Get-ItemProperty "HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\00*" -ErrorAction SilentlyContinue | ForEach-Object { $desc = $_."DriverDesc"; $qw = $_."HardwareInformation.qwMemorySize"; if ($desc -and $qw -ne $null) { $bytes = 0L; if ($qw -is [byte[]] -and $qw.Length -ge 8) { $bytes = [System.BitConverter]::ToInt64($qw, 0) } elseif ($qw -is [valueType]) { $bytes = [int64]$qw }; if ($bytes -gt 0) { $vram64[$desc.ToString().Trim().ToLower()] = $bytes } } } } catch {}',
  'try { foreach ($vc in @(Get-CimInstance Win32_VideoController)) { $vName = if ($vc.Name) { $vc.Name.ToString().Trim() } else { "" }; if (-not $vName) { continue }; $vRam = if ($vc.AdapterRAM -ne $null) { [int64]$vc.AdapterRAM } else { $null }; $key = $vName.ToLower(); if ($vram64.ContainsKey($key) -and $vram64[$key] -gt 0) { $vRam = $vram64[$key] }; $gpus += [pscustomobject]@{ Name = $vName; Vendor = if ($vc.AdapterCompatibility) { $vc.AdapterCompatibility.ToString().Trim() } else { "" }; DriverVersion = if ($vc.DriverVersion) { $vc.DriverVersion.ToString().Trim() } else { "" }; AdapterRAM = $vRam; PNPDeviceID = if ($vc.PNPDeviceID) { $vc.PNPDeviceID.ToString().Trim() } else { "" }; Status = if ($vc.Status) { $vc.Status.ToString().Trim() } else { "" } } } } catch {}',
  '$hasNonNvidiaGpu = $false; foreach ($g in $gpus) { $gn = ($g.Name + " " + $g.Vendor).ToLower(); if ($gn -notmatch "nvidia|microsoft basic display|microsoft remote display|hyper-v video|vmware svga|virtualbox|citrix|parsec|aspeed|matrox|qxl|red hat|standard vga|rdpdd|orayidddriver|iddsampledriver|luminoncore|bochs|cirrus") { $hasNonNvidiaGpu = $true; break } }',
  '$gpuPerf = @()',
  'if ($hasNonNvidiaGpu) { try { $engByLuid = @{}; foreach ($e in @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)) { if ($e.Name -match "luid_(0x[0-9a-fA-F]+_0x[0-9a-fA-F]+).*engtype_([A-Za-z0-9]+)") { $luid = $matches[1].ToLower(); $etype = $matches[2].ToLower(); $k = "$luid|$etype"; $engByLuid[$k] = [double]$engByLuid[$k] + [double]$e.UtilizationPercentage } }; $utilMap = @{}; foreach ($k in $engByLuid.Keys) { $luid = $k.Split("|")[0]; $u = [math]::Min(100, $engByLuid[$k]); if (-not $utilMap.ContainsKey($luid) -or $u -gt $utilMap[$luid]) { $utilMap[$luid] = $u } }; $memMap = @{}; foreach ($m in @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory)) { if ($m.Name -match "luid_(0x[0-9a-fA-F]+_0x[0-9a-fA-F]+)") { $luid = $matches[1].ToLower(); $memMap[$luid] = [int64]$m.DedicatedUsage } }; $luids = @($utilMap.Keys + $memMap.Keys | Select-Object -Unique); foreach ($luid in $luids) { $gpuPerf += [pscustomobject]@{ Luid = $luid; Utilization = if ($utilMap.ContainsKey($luid)) { $utilMap[$luid] } else { $null }; DedicatedUsed = if ($memMap.ContainsKey($luid)) { $memMap[$luid] } else { $null } } } } catch {} }',
  '@{ disks = $disks; diskIo = $diskIo; network = $net; swap = $swap; system = $sys; sockets = $sockets; gpus = $gpus; gpuPerf = $gpuPerf } | ConvertTo-Json -Depth 5 -Compress',
].join('; ')

const clampPercent = (used: number, total: number): number => {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.min(100, Math.max(0, Number(((used / total) * 100).toFixed(1))))
}

const round2 = (value: number): number => (Number.isFinite(value) ? Math.max(0, Number(value.toFixed(2))) : 0)

const uniqueStrings = (values: Array<string | undefined>): string[] => {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out
}

export const normalizeMac = (mac?: string): string | undefined => {
  if (!mac || typeof mac !== 'string') return undefined
  const normalized = mac.trim().toLowerCase().replace(/-/g, ':')
  if (!normalized || normalized === '00:00:00:00:00:00') return undefined
  return normalized
}

const sortIpv4s = (addrs: string[]): string[] =>
  uniqueStrings(addrs).sort((a, b) => Number(isPreferredIpv4(b)) - Number(isPreferredIpv4(a)))

const sortIpv6s = (addrs: string[]): string[] =>
  uniqueStrings(addrs.map(stripIpv6Scope)).sort((a, b) => Number(isLinkLocalIpv6(a)) - Number(isLinkLocalIpv6(b)))

const normalizeOperStatus = (raw: unknown): 'up' | 'down' | 'unknown' | undefined => {
  if (typeof raw !== 'string') return undefined
  const value = raw.trim().toLowerCase()
  if (!value) return undefined
  if (value === 'up') return 'up'
  if (value === 'down' || value === 'dormant' || value === 'lowerlayerdown' || value === 'notpresent') return 'down'
  return 'unknown'
}

const normalizeSpeedMbps = (rawBps: unknown): number | undefined => {
  const num = Number(rawBps)
  if (!Number.isFinite(num) || num <= 0 || num >= WINDOWS_MAX_VALID_BPS) return undefined
  return round2(num / 1_000_000)
}

const execFileAsync = (
  file: string,
  args: string[],
  options: { timeout?: number; windowsHide?: boolean; env?: NodeJS.ProcessEnv } = {},
) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
        maxBuffer: COMMAND_MAX_BUFFER,
        windowsHide: options.windowsHide ?? true,
        ...(options.env ? { env: options.env } : {}),
      },
      (err, stdout) => {
        if (err) return reject(err)
        resolve(String(stdout ?? ''))
      },
    )
  })

const resolvePowerShellExe = (): string => {
  const sysRoot = process.env.SystemRoot
  if (sysRoot) {
    const candidate = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // Fall through to PATH lookup.
    }
  }
  return 'powershell.exe'
}

/** Keeps a single PowerShell 5.1+ process warm across Windows collection ticks to avoid cold-start timeouts. */
class WindowsPowerShellSession {
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private seq = 0
  private initialized = false
  private pending: {
    sentinel: string
    resolve: (value: string) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  } | null = null
  private chain: Promise<void> = Promise.resolve()

  public run(script: string, minTimeoutMs?: number): Promise<string> {
    const execute = () => this.executeOnce(script, minTimeoutMs)
    const result = this.chain.then(execute, execute)
    this.chain = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  public dispose(): void {
    const pending = this.pending
    this.pending = null
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('PowerShell session disposed'))
    }
    const child = this.child
    this.child = null
    this.buffer = ''
    this.initialized = false
    if (child && !child.killed) {
      try {
        child.stdin.end()
      } catch {
        // Ignore broken pipe on shutdown.
      }
      try {
        child.kill()
      } catch {
        // Process already exited.
      }
    }
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child
    }
    this.buffer = ''
    this.initialized = false
    const exe = resolvePowerShellExe()
    const child = spawn(
      exe,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.handleStdout(chunk))
    child.stderr.on('data', () => {
      // Errors are isolated inside the script via try/catch; drain stderr to prevent pipe backpressure.
    })
    child.on('error', (err) => {
      if (this.child === child) this.child = null
      this.initialized = false
      this.failPending(err instanceof Error ? err : new Error(String(err)))
    })
    child.on('exit', (code) => {
      if (this.child === child) this.child = null
      this.initialized = false
      this.failPending(new Error(`PowerShell exited with code ${code ?? 'unknown'}`))
    })
    this.child = child
    return child
  }

  private handleStdout(chunk: string): void {
    this.buffer += chunk
    const pending = this.pending
    if (!pending) return
    const idx = this.buffer.indexOf(pending.sentinel)
    if (idx === -1) return
    const payload = this.buffer.slice(0, idx).trim()
    this.buffer = this.buffer.slice(idx + pending.sentinel.length).replace(/^\r?\n/, '')
    this.pending = null
    clearTimeout(pending.timer)
    pending.resolve(payload)
  }

  private failPending(err: Error): void {
    const pending = this.pending
    this.pending = null
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(err)
    }
  }

  private executeOnce(script: string, minTimeoutMs?: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams
      try {
        child = this.ensureProcess()
      } catch (err) {
        return reject(err instanceof Error ? err : new Error(String(err)))
      }
      const isCold = !this.initialized
      const timeoutMs = Math.max(isCold ? WINDOWS_COLD_TIMEOUT_MS : WINDOWS_WARM_TIMEOUT_MS, minTimeoutMs ?? 0)
      this.seq += 1
      const sentinel = `__MQTTX_MON_END_${this.seq}__`
      this.buffer = ''

      const timer = setTimeout(() => {
        this.dispose()
        reject(new Error(`PowerShell collection timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pending = {
        sentinel,
        resolve: (value) => {
          this.initialized = true
          resolve(value)
        },
        reject,
        timer,
      }

      const initPrefix = isCold
        ? '[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n'
        : ''
      const command = `${initPrefix}${script}\nWrite-Output "${sentinel}"\n`
      try {
        child.stdin.write(command, 'utf8')
      } catch (err) {
        this.dispose()
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }
}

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
    if (!ip && !hasRoutableIp(meta ?? {}) && rxTotalBytes === 0 && txTotalBytes === 0) continue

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

/** Parses macOS `netstat -an -p tcp` or `netstat -anv -p tcp` output into TCP socket state counts. */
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
    if (tokens.length < 6) continue
    const state = tokens[5]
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

/** Parses Linux `/proc/meminfo` into memory and swap metrics. */
export const parseLinuxMeminfo = (output: string, fallbackTotal: number): MonitorMemoryMetric => {
  const safeFallback = Math.max(0, Number.isFinite(fallbackTotal) ? fallbackTotal : 0)
  const kbMap = new Map<string, number>()
  for (const rawLine of output.split(/\r?\n/)) {
    const match = rawLine.match(/^([A-Za-z0-9_()]+):\s+(\d+)\s*kB/i)
    if (match) {
      kbMap.set(match[1], Number(match[2]) * 1024)
    }
  }
  const totalBytes = kbMap.get('MemTotal') ?? safeFallback
  const freeBytes = kbMap.get('MemFree') ?? 0
  const buffers = kbMap.get('Buffers') ?? 0
  const cached = kbMap.get('Cached') ?? 0
  const sReclaimable = kbMap.get('SReclaimable') ?? 0
  const availableBytes = Math.min(
    totalBytes,
    kbMap.get('MemAvailable') ?? Math.max(0, freeBytes + buffers + cached + sReclaimable),
  )
  const usedBytes = Math.min(totalBytes, Math.max(0, totalBytes - availableBytes))

  const metric: MonitorMemoryMetric = {
    totalBytes,
    usedBytes,
    availableBytes,
    usagePercent: clampPercent(usedBytes, totalBytes),
    freeBytes,
    cachedBytes: cached + sReclaimable,
  }
  if (kbMap.has('Active')) metric.activeBytes = kbMap.get('Active')
  const swapTotalBytes = kbMap.get('SwapTotal') ?? 0
  if (swapTotalBytes > 0) {
    const swapFreeBytes = Math.min(swapTotalBytes, kbMap.get('SwapFree') ?? 0)
    const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes)
    metric.swapTotalBytes = swapTotalBytes
    metric.swapUsedBytes = swapUsedBytes
    metric.swapFreeBytes = swapFreeBytes
    metric.swapUsagePercent = clampPercent(swapUsedBytes, swapTotalBytes)
  }
  return metric
}

/** Parses Linux `df -kPT` (7-column POSIX output with filesystem type), skipping virtual filesystems. */
export const parseLinuxDf = (output: string): MonitorDiskMetric[] => {
  const lines = output.split(/\r?\n/).slice(1)
  const disks: MonitorDiskMetric[] = []
  const seenMounts = new Set<string>()
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/)
    if (!match) continue
    const fsType = match[2]
    const mount = match[6]
    if (LINUX_VIRTUAL_FS_TYPES.has(fsType.toLowerCase())) continue
    if (seenMounts.has(mount)) continue
    const totalBytes = Number(match[3]) * 1024
    const usedBytes = Number(match[4]) * 1024
    const freeBytes = Number(match[5]) * 1024
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue
    seenMounts.add(mount)
    disks.push({
      mount,
      fsType,
      totalBytes,
      usedBytes,
      freeBytes,
      usagePercent: clampPercent(usedBytes, totalBytes),
    })
  }
  return disks
}

/** Parses Linux `/proc/diskstats` cumulative counters, filtering loop/ram devices. */
export const parseLinuxDiskstats = (output: string): RawLinuxDiskstatSample[] => {
  const samples: RawLinuxDiskstatSample[] = []
  if (!output || typeof output !== 'string') return samples
  for (const rawLine of output.split(/\r?\n/)) {
    const tokens = rawLine.trim().split(/\s+/)
    if (tokens.length < 14) continue
    const device = tokens[2]
    if (!device || device.startsWith('loop') || device.startsWith('ram')) continue
    const readsCompleted = Number(tokens[3])
    const readSectors = Number(tokens[5])
    const writesCompleted = Number(tokens[7])
    const writeSectors = Number(tokens[9])
    if (
      !Number.isFinite(readsCompleted) ||
      !Number.isFinite(readSectors) ||
      !Number.isFinite(writesCompleted) ||
      !Number.isFinite(writeSectors)
    ) {
      continue
    }
    if (readsCompleted === 0 && writesCompleted === 0 && readSectors === 0 && writeSectors === 0) continue
    samples.push({
      device,
      readSectors,
      writeSectors,
      ios: readsCompleted + writesCompleted,
    })
  }
  return samples
}

/** Converts cumulative Linux `/proc/diskstats` sector counts into read/write/total byte rates and IOPS. */
export const computeLinuxDiskIoRates = (
  samples: RawLinuxDiskstatSample[],
  prevCounters: Record<string, LinuxDiskIoState>,
  elapsedSec: number,
): { metrics: MonitorDiskIoMetric[]; nextCounters: Record<string, LinuxDiskIoState> } => {
  const nextCounters: Record<string, LinuxDiskIoState> = {}
  const metrics: MonitorDiskIoMetric[] = samples.map((sample) => {
    nextCounters[sample.device] = {
      readSectors: sample.readSectors,
      writeSectors: sample.writeSectors,
      ios: sample.ios,
    }
    const prev = prevCounters[sample.device]
    const readBytesPerSec =
      prev && elapsedSec > 0 && sample.readSectors >= prev.readSectors
        ? Math.round(((sample.readSectors - prev.readSectors) * LINUX_SECTOR_BYTES) / elapsedSec)
        : 0
    const writeBytesPerSec =
      prev && elapsedSec > 0 && sample.writeSectors >= prev.writeSectors
        ? Math.round(((sample.writeSectors - prev.writeSectors) * LINUX_SECTOR_BYTES) / elapsedSec)
        : 0
    const iops = prev && elapsedSec > 0 && sample.ios >= prev.ios ? round2((sample.ios - prev.ios) / elapsedSec) : 0
    return {
      device: sample.device,
      readBytesPerSec,
      writeBytesPerSec,
      totalBytesPerSec: readBytesPerSec + writeBytesPerSec,
      iops,
      readBytesTotal: sample.readSectors * LINUX_SECTOR_BYTES,
      writeBytesTotal: sample.writeSectors * LINUX_SECTOR_BYTES,
    }
  })
  return { metrics, nextCounters }
}

/** Parses Linux `/proc/net/dev` cumulative interface counters, skipping loopback. */
export const parseLinuxNetDev = (
  output: string,
  ipMap: Record<string, string>,
  ifaceMetaMap?: Record<string, InterfaceMeta>,
): RawNetCounterSample[] => {
  const result: RawNetCounterSample[] = []
  if (!output || typeof output !== 'string') return result
  for (const rawLine of output.split(/\r?\n/).slice(2)) {
    const colonIdx = rawLine.indexOf(':')
    if (colonIdx === -1) continue
    const name = rawLine.slice(0, colonIdx).trim()
    if (!name || name === 'lo') continue
    const values = rawLine
      .slice(colonIdx + 1)
      .trim()
      .split(/\s+/)
    if (values.length < 11) continue
    const rxTotalBytes = Number(values[0])
    const rxPacketsTotal = Number(values[1])
    const rxErrorsTotal = Number(values[2])
    const txTotalBytes = Number(values[8])
    const txPacketsTotal = Number(values[9])
    const txErrorsTotal = Number(values[10])
    if (!Number.isFinite(rxTotalBytes) || !Number.isFinite(txTotalBytes)) continue
    const meta = ifaceMetaMap?.[name]
    const ip = ipMap[name] ?? meta?.ip
    result.push({
      name,
      ...(ip ? { ip } : {}),
      ...(meta?.ipv4s ? { ipv4s: meta.ipv4s } : {}),
      ...(meta?.ipv6 ? { ipv6: meta.ipv6 } : {}),
      ...(meta?.ipv6s ? { ipv6s: meta.ipv6s } : {}),
      ...(meta?.mac ? { mac: meta.mac } : {}),
      ...(meta?.netmask ? { netmask: meta.netmask } : {}),
      ...(meta?.cidr ? { cidr: meta.cidr } : {}),
      ...(meta?.cidrs && meta.cidrs.length > 0 ? { cidrs: meta.cidrs } : {}),
      ...(meta?.description ? { description: meta.description } : {}),
      ...(meta?.speedMbps !== undefined ? { speedMbps: meta.speedMbps } : {}),
      ...(meta?.operStatus ? { operStatus: meta.operStatus } : {}),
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

/** Parses Linux `/proc/net/tcp` and `/proc/net/tcp6` hex state codes into TCP socket counts. */
export const parseLinuxTcpStates = (tcpText: string, tcp6Text = ''): MonitorSocketMetric => {
  const counts: MonitorSocketMetric = {
    tcpEstablished: 0,
    tcpListen: 0,
    tcpTimeWait: 0,
    tcpCloseWait: 0,
    tcpSynSent: 0,
    tcpTotal: 0,
  }
  for (const content of [tcpText, tcp6Text]) {
    if (!content) continue
    for (const rawLine of content.split(/\r?\n/).slice(1)) {
      const tokens = rawLine.trim().split(/\s+/)
      if (tokens.length < 4) continue
      const state = tokens[3].toUpperCase()
      counts.tcpTotal += 1
      if (state === '01') counts.tcpEstablished += 1
      else if (state === '0A') counts.tcpListen += 1
      else if (state === '06') counts.tcpTimeWait += 1
      else if (state === '08') counts.tcpCloseWait += 1
      else if (state === '02') counts.tcpSynSent += 1
    }
  }
  return counts
}

/** Parses Linux `/proc/sys/fs/file-nr` (`allocated free max`). */
export const parseLinuxFileNr = (output: string): MonitorFileDescriptorMetric | null => {
  if (!output || typeof output !== 'string') return null
  const tokens = output.trim().split(/\s+/)
  if (tokens.length < 3) return null
  const allocated = Number(tokens[0])
  const maximum = Number(tokens[2])
  if (!Number.isFinite(allocated) || !Number.isFinite(maximum) || allocated < 0 || maximum <= 0) return null
  return {
    allocated: Math.floor(allocated),
    maximum: Math.floor(maximum),
    usagePercent: clampPercent(allocated, maximum),
  }
}

/** Parses Linux `/proc/stat` process counters alongside `/proc` PID directory count. */
export const parseLinuxProcesses = (statText: string, pidCount: number): MonitorProcessMetric => {
  let running: number | undefined
  let blocked: number | undefined
  if (statText && typeof statText === 'string') {
    const runMatch = statText.match(/^procs_running\s+(\d+)/m)
    const blockMatch = statText.match(/^procs_blocked\s+(\d+)/m)
    if (runMatch) running = Number(runMatch[1])
    if (blockMatch) blocked = Number(blockMatch[1])
  }
  return {
    total: Math.max(0, Math.floor(pidCount)),
    ...(running !== undefined && Number.isFinite(running) ? { running } : {}),
    ...(blocked !== undefined && Number.isFinite(blocked) ? { blocked } : {}),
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

export const normalizePciBusId = (raw?: string): string | undefined => {
  if (!raw || typeof raw !== 'string') return undefined
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return undefined
  const match = trimmed.match(/^([0-9a-f]+):([0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f])$/)
  if (!match) return trimmed
  const domain = match[1].replace(/^0+/, '') || '0'
  return `${domain}:${match[2]}`
}

export const isVirtualDisplayAdapter = (name: string, vendor?: string): boolean => {
  const combined = `${name} ${vendor ?? ''}`.toLowerCase()
  return VIRTUAL_ADAPTER_PATTERNS.some((pattern) => combined.includes(pattern))
}

const normalizeGpuVendor = (raw?: string, name = ''): string | undefined => {
  const text = `${raw ?? ''} ${name}`.toLowerCase()
  if (!text.trim()) return undefined
  if (text.includes('nvidia') || text.includes('0x10de')) return 'NVIDIA'
  if (
    text.includes('amd') ||
    text.includes('advanced micro devices') ||
    text.includes('ati ') ||
    text.includes('radeon') ||
    text.includes('0x1002')
  ) {
    return 'AMD'
  }
  if (text.includes('intel') || text.includes('0x8086')) return 'Intel'
  if (text.includes('apple')) return 'Apple'
  if (text.includes('moore threads') || text.includes('0x1ed5')) return 'Moore Threads'
  if (text.includes('huawei') || text.includes('ascend') || text.includes('0x19e5')) return 'Huawei'
  const cleaned = (raw ?? '').trim()
  return cleaned || undefined
}

const parseOptionalGpuNumber = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  if (
    lower === '[n/a]' ||
    lower === 'n/a' ||
    lower === '[not supported]' ||
    lower === 'not supported' ||
    lower === '[unknown error]' ||
    lower === 'err!'
  ) {
    return undefined
  }
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : undefined
}

const parseOptionalGpuString = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  if (
    lower === '[n/a]' ||
    lower === 'n/a' ||
    lower === '[not supported]' ||
    lower === 'not supported' ||
    lower === '[unknown error]' ||
    lower === 'err!'
  ) {
    return undefined
  }
  return trimmed
}

const isNvidiaGpu = (gpu: MonitorGpuMetric): boolean =>
  (gpu.vendor ?? '').toLowerCase() === 'nvidia' || gpu.name.toLowerCase().includes('nvidia')

/** Parses multi-GPU CSV output from `nvidia-smi --query-gpu=... --format=csv,noheader,nounits`. */
export const parseNvidiaSmiCsv = (output: string): MonitorGpuMetric[] => {
  if (!output || typeof output !== 'string') return []
  const gpus: MonitorGpuMetric[] = []
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^nvidia-smi/i.test(line)) continue
    const cols = line.split(',').map((col) => col.trim())
    if (cols.length < 4) continue
    const indexNum = parseOptionalGpuNumber(cols[0])
    const name = parseOptionalGpuString(cols[3])
    if (indexNum === undefined || indexNum < 0 || !name) continue

    const gpu: MonitorGpuMetric = {
      index: Math.floor(indexNum),
      name,
      vendor: 'NVIDIA',
    }
    const uuid = parseOptionalGpuString(cols[1])
    const pciBusId = parseOptionalGpuString(cols[2])
    const driverVersion = parseOptionalGpuString(cols[4])
    if (uuid) gpu.uuid = uuid
    if (pciBusId) gpu.pciBusId = pciBusId
    if (driverVersion) gpu.driverVersion = driverVersion

    const utilGpu = parseOptionalGpuNumber(cols[5])
    const utilMem = parseOptionalGpuNumber(cols[6])
    const memTotalMib = parseOptionalGpuNumber(cols[7])
    const memUsedMib = parseOptionalGpuNumber(cols[8])
    const memFreeMib = parseOptionalGpuNumber(cols[9])
    const tempC = parseOptionalGpuNumber(cols[10])
    const powerDrawW = parseOptionalGpuNumber(cols[11])
    const powerLimitW = parseOptionalGpuNumber(cols[12])
    const fanSpeed = parseOptionalGpuNumber(cols[13])
    const clockGraphics = parseOptionalGpuNumber(cols[14])
    const clockMemory = parseOptionalGpuNumber(cols[15])

    if (utilGpu !== undefined) gpu.usagePercent = Math.min(100, Math.max(0, Number(utilGpu.toFixed(1))))
    if (utilMem !== undefined) gpu.memoryUtilizationPercent = Math.min(100, Math.max(0, Number(utilMem.toFixed(1))))
    if (memTotalMib !== undefined && memTotalMib >= 0) gpu.memoryTotalBytes = Math.round(memTotalMib * MIB_BYTES)
    if (memUsedMib !== undefined && memUsedMib >= 0) gpu.memoryUsedBytes = Math.round(memUsedMib * MIB_BYTES)
    if (memFreeMib !== undefined && memFreeMib >= 0) gpu.memoryFreeBytes = Math.round(memFreeMib * MIB_BYTES)
    if (gpu.memoryTotalBytes !== undefined && gpu.memoryTotalBytes > 0 && gpu.memoryUsedBytes !== undefined) {
      if (gpu.memoryFreeBytes === undefined) {
        gpu.memoryFreeBytes = Math.max(0, gpu.memoryTotalBytes - gpu.memoryUsedBytes)
      }
      gpu.memoryUsagePercent = clampPercent(gpu.memoryUsedBytes, gpu.memoryTotalBytes)
    }
    if (tempC !== undefined && tempC >= -50 && tempC <= 200) gpu.temperatureC = Number(tempC.toFixed(1))
    if (powerDrawW !== undefined && powerDrawW >= 0) gpu.powerDrawW = Number(powerDrawW.toFixed(1))
    if (powerLimitW !== undefined && powerLimitW >= 0) gpu.powerLimitW = Number(powerLimitW.toFixed(1))
    if (fanSpeed !== undefined) gpu.fanSpeedPercent = Math.min(100, Math.max(0, Number(fanSpeed.toFixed(1))))
    if (clockGraphics !== undefined && clockGraphics >= 0) gpu.clockGraphicsMhz = Math.round(clockGraphics)
    if (clockMemory !== undefined && clockMemory >= 0) gpu.clockMemoryMhz = Math.round(clockMemory)

    gpus.push(gpu)
  }
  return gpus.sort((a, b) => a.index - b.index)
}

export interface LinuxDrmCardInput {
  cardName: string
  vendorId?: string
  deviceId?: string
  productName?: string
  uevent?: string
  gpuBusyPercent?: string
  vramTotalBytes?: string
  vramUsedBytes?: string
  tempMillidegC?: string
  powerMicrowatts?: string
  powerCapMicrowatts?: string
  pwm?: string
  pwmMax?: string
}

/** Parses a single Linux `/sys/class/drm/card*` device descriptor into a normalized GPU metric. */
export const parseLinuxDrmGpuCard = (input: LinuxDrmCardInput, index: number): MonitorGpuMetric | null => {
  const vendorHex = (input.vendorId ?? '').trim().toLowerCase()
  const deviceHex = (input.deviceId ?? '').trim().toLowerCase()
  const uevent = input.uevent ?? ''
  const driverMatch = uevent.match(/^DRIVER=(.+)$/m)
  const pciMatch = uevent.match(/^PCI_SLOT_NAME=(.+)$/m)
  const driver = driverMatch ? driverMatch[1].trim() : ''
  const pciBusId = pciMatch ? pciMatch[1].trim() : undefined

  if (driver && LINUX_VIRTUAL_DRM_DRIVERS.has(driver.toLowerCase())) return null

  const vendor = PCI_VENDOR_NAMES[vendorHex]
  const busyNum = parseOptionalGpuNumber(input.gpuBusyPercent)
  const vramTotalNum = parseOptionalGpuNumber(input.vramTotalBytes)
  const vramUsedNum = parseOptionalGpuNumber(input.vramUsedBytes)

  if (!vendor && busyNum === undefined && !(vramTotalNum !== undefined && vramTotalNum > 0)) {
    return null
  }

  const productName = (input.productName ?? '').trim()
  const name = productName || `${vendor || 'GPU'} ${driver || deviceHex || input.cardName}`.trim()
  if (isVirtualDisplayAdapter(name, vendor)) return null

  const gpu: MonitorGpuMetric = {
    index,
    name,
    ...(vendor ? { vendor } : {}),
    ...(pciBusId ? { pciBusId } : {}),
  }
  if (busyNum !== undefined && busyNum >= 0) {
    gpu.usagePercent = Math.min(100, Math.max(0, Number(busyNum.toFixed(1))))
  }
  if (vramTotalNum !== undefined && vramTotalNum >= 0) gpu.memoryTotalBytes = Math.round(vramTotalNum)
  if (vramUsedNum !== undefined && vramUsedNum >= 0) gpu.memoryUsedBytes = Math.round(vramUsedNum)
  if (gpu.memoryTotalBytes !== undefined && gpu.memoryTotalBytes > 0 && gpu.memoryUsedBytes !== undefined) {
    gpu.memoryFreeBytes = Math.max(0, gpu.memoryTotalBytes - gpu.memoryUsedBytes)
    gpu.memoryUsagePercent = clampPercent(gpu.memoryUsedBytes, gpu.memoryTotalBytes)
  }

  const tempMilli = parseOptionalGpuNumber(input.tempMillidegC)
  if (tempMilli !== undefined) {
    const tempC = tempMilli / 1000
    if (tempC >= -50 && tempC <= 200) gpu.temperatureC = Number(tempC.toFixed(1))
  }
  const powerMicro = parseOptionalGpuNumber(input.powerMicrowatts)
  if (powerMicro !== undefined && powerMicro >= 0) gpu.powerDrawW = Number((powerMicro / 1_000_000).toFixed(1))
  const powerCapMicro = parseOptionalGpuNumber(input.powerCapMicrowatts)
  if (powerCapMicro !== undefined && powerCapMicro >= 0) {
    gpu.powerLimitW = Number((powerCapMicro / 1_000_000).toFixed(1))
  }
  const pwm = parseOptionalGpuNumber(input.pwm)
  const pwmMax = parseOptionalGpuNumber(input.pwmMax)
  if (pwm !== undefined && pwm >= 0) {
    const maxVal = pwmMax !== undefined && pwmMax > 0 ? pwmMax : 255
    gpu.fanSpeedPercent = clampPercent(pwm, maxVal)
  }
  return gpu
}

const parseVramSizeText = (raw: unknown): number | undefined => {
  if (typeof raw !== 'string') return undefined
  const match = raw.trim().match(/^([0-9.]+)\s*(B|KB|K|MB|M|GB|G|TB|T)\b/i)
  if (!match) return undefined
  const num = Number(match[1])
  if (!Number.isFinite(num) || num <= 0) return undefined
  const unit = match[2].toUpperCase()
  if (unit === 'B') return Math.round(num)
  if (unit === 'K' || unit === 'KB') return Math.round(num * 1024)
  if (unit === 'M' || unit === 'MB') return Math.round(num * 1024 * 1024)
  if (unit === 'G' || unit === 'GB') return Math.round(num * 1024 * 1024 * 1024)
  if (unit === 'T' || unit === 'TB') return Math.round(num * 1024 * 1024 * 1024 * 1024)
  return undefined
}

/** Parses macOS `system_profiler SPDisplaysDataType -json` output into static GPU descriptors. */
export const parseMacDisplaysJson = (rawJson: string): MonitorGpuMetric[] => tryParseMacDisplays(rawJson) ?? []

export const tryParseMacDisplays = (rawJson: string): MonitorGpuMetric[] | null => {
  const cleaned = rawJson.trim()
  if (!cleaned) return null
  try {
    const parsed = JSON.parse(cleaned) as { SPDisplaysDataType?: Array<Record<string, unknown>> }
    if (!Array.isArray(parsed?.SPDisplaysDataType)) return null
    const rows = parsed.SPDisplaysDataType
    const gpus: MonitorGpuMetric[] = []
    for (const row of rows) {
      const name = String(row.sppci_model ?? row._name ?? '').trim()
      if (!name) continue
      const vendor = normalizeGpuVendor(
        typeof row.spdisplays_vendor === 'string' ? row.spdisplays_vendor : undefined,
        name,
      )
      if (isVirtualDisplayAdapter(name, vendor)) continue
      const vramBytes = parseVramSizeText(row.spdisplays_vram ?? row.spdisplays_vram_shared)
      const gpu: MonitorGpuMetric = {
        index: gpus.length,
        name,
        ...(vendor ? { vendor } : {}),
        ...(vramBytes !== undefined ? { memoryTotalBytes: vramBytes } : {}),
      }
      gpus.push(gpu)
    }
    return gpus
  } catch {
    return null
  }
}

export interface MacIoregGpuStat {
  model?: string
  usagePercent?: number
  memoryUsedBytes?: number
  memoryFreeBytes?: number
  temperatureC?: number
  fanSpeedPercent?: number
}

/** Parses live GPU utilization and memory statistics from `ioreg -r -d 1 -w 0 -c IOAccelerator`. */
export const parseMacIoregGpuStats = (output: string): MacIoregGpuStat[] => {
  if (!output || typeof output !== 'string') return []
  const blocks = output.split(/^\+-o\s+/m)
  const stats: MacIoregGpuStat[] = []
  for (const block of blocks) {
    if (!block.includes('"PerformanceStatistics"')) continue
    const modelMatch = block.match(/"model"\s*=\s*"([^"]+)"/)
    const perfMatch = block.match(/"PerformanceStatistics"\s*=\s*\{([^}]*)\}/)
    const perfText = perfMatch ? perfMatch[1] : block

    const readNum = (keys: string[]): number | undefined => {
      for (const key of keys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const m = perfText.match(new RegExp(`"${escaped}"\\s*=\\s*(-?[0-9.]+)`))
        if (m) {
          const n = Number(m[1])
          if (Number.isFinite(n)) return n
        }
      }
      return undefined
    }

    const util = readNum(['Device Utilization %', 'GPU Activity(%)'])
    const memUsed = readNum(['vramUsedBytes', 'In use system memory'])
    const memFree = readNum(['vramFreeBytes'])
    const tempC = readNum(['Temperature(C)'])
    const fanSpeed = readNum(['Fan Speed(%)'])
    const entry: MacIoregGpuStat = {
      ...(modelMatch ? { model: modelMatch[1].trim() } : {}),
      ...(util !== undefined ? { usagePercent: Math.min(100, Math.max(0, Number(util.toFixed(1)))) } : {}),
      ...(memUsed !== undefined && memUsed >= 0 ? { memoryUsedBytes: Math.round(memUsed) } : {}),
      ...(memFree !== undefined && memFree >= 0 ? { memoryFreeBytes: Math.round(memFree) } : {}),
      ...(tempC !== undefined && tempC >= -50 && tempC <= 200 ? { temperatureC: Number(tempC.toFixed(1)) } : {}),
      ...(fanSpeed !== undefined ? { fanSpeedPercent: Math.min(100, Math.max(0, Number(fanSpeed.toFixed(1)))) } : {}),
    }
    stats.push(entry)
  }
  return stats
}

/** Merges cached macOS `system_profiler` GPU descriptors with live `ioreg` samples. */
export const mergeMacGpus = (staticGpus: MonitorGpuMetric[], liveStats: MacIoregGpuStat[]): MonitorGpuMetric[] => {
  if (staticGpus.length === 0) {
    return liveStats
      .filter((s) => Boolean(s.model))
      .map((s, idx) => ({
        index: idx,
        name: s.model as string,
        ...(normalizeGpuVendor(undefined, s.model) ? { vendor: normalizeGpuVendor(undefined, s.model) } : {}),
        ...(s.usagePercent !== undefined ? { usagePercent: s.usagePercent } : {}),
        ...(s.memoryUsedBytes !== undefined ? { memoryUsedBytes: s.memoryUsedBytes } : {}),
        ...(s.memoryFreeBytes !== undefined ? { memoryFreeBytes: s.memoryFreeBytes } : {}),
        ...(s.temperatureC !== undefined ? { temperatureC: s.temperatureC } : {}),
        ...(s.fanSpeedPercent !== undefined ? { fanSpeedPercent: s.fanSpeedPercent } : {}),
      }))
  }

  const remaining = liveStats.map((stat, idx) => ({ stat, idx, used: false }))
  return staticGpus.map((base, idx) => {
    const baseModel = base.name.toLowerCase()
    let matched = remaining.find((item) => !item.used && item.stat.model?.toLowerCase() === baseModel)
    if (!matched) {
      matched = remaining.find((item) => !item.used && item.idx === idx)
    }
    const merged: MonitorGpuMetric = { ...base, index: idx }
    if (matched) {
      matched.used = true
      const live = matched.stat
      if (live.usagePercent !== undefined) merged.usagePercent = live.usagePercent
      if (live.memoryUsedBytes !== undefined) merged.memoryUsedBytes = live.memoryUsedBytes
      if (live.memoryFreeBytes !== undefined) merged.memoryFreeBytes = live.memoryFreeBytes
      if (live.temperatureC !== undefined) merged.temperatureC = live.temperatureC
      if (live.fanSpeedPercent !== undefined) merged.fanSpeedPercent = live.fanSpeedPercent
    }
    if (merged.memoryTotalBytes !== undefined && merged.memoryTotalBytes > 0 && merged.memoryUsedBytes !== undefined) {
      if (merged.memoryFreeBytes === undefined) {
        merged.memoryFreeBytes = Math.max(0, merged.memoryTotalBytes - merged.memoryUsedBytes)
      }
      merged.memoryUsagePercent = clampPercent(merged.memoryUsedBytes, merged.memoryTotalBytes)
    }
    return merged
  })
}

/** Merges primary GPU telemetry (e.g. `nvidia-smi`) with secondary fallback GPUs without duplicating cards. */
export const mergeGpuLists = (
  primary: MonitorGpuMetric[],
  secondary: MonitorGpuMetric[],
  opts: { skipSecondaryNvidia?: boolean } = {},
): MonitorGpuMetric[] => {
  const result: MonitorGpuMetric[] = primary.map((gpu) => ({ ...gpu }))
  const seenBusIds = new Set<string>()
  const usedIndices = new Set<number>()
  for (const gpu of result) {
    usedIndices.add(gpu.index)
    const bus = normalizePciBusId(gpu.pciBusId)
    if (bus) seenBusIds.add(bus)
  }

  let nextIndex = 0
  const allocIndex = (preferred: number): number => {
    if (!usedIndices.has(preferred)) {
      usedIndices.add(preferred)
      return preferred
    }
    while (usedIndices.has(nextIndex)) nextIndex += 1
    usedIndices.add(nextIndex)
    return nextIndex
  }

  for (const gpu of secondary) {
    if (opts.skipSecondaryNvidia && primary.length > 0 && isNvidiaGpu(gpu)) continue
    const bus = normalizePciBusId(gpu.pciBusId)
    if (bus && seenBusIds.has(bus)) continue
    if (bus) seenBusIds.add(bus)
    result.push({
      ...gpu,
      index: allocIndex(gpu.index),
    })
  }
  return result
}

export interface ParsedWindowsSystem {
  disks: MonitorDiskMetric[]
  diskIo: MonitorDiskIoMetric[]
  network: RawNetCounterSample[]
  swap: Pick<MonitorMemoryMetric, 'swapTotalBytes' | 'swapUsedBytes' | 'swapFreeBytes' | 'swapUsagePercent'> | null
  processes: MonitorProcessMetric | null
  processorQueueLength?: number
  sockets: MonitorSocketMetric | null
  gpus: MonitorGpuMetric[]
}

/** Parses UTF-8 JSON emitted by Windows .NET/CIM PowerShell queries (backwards-compatible with older CIM shapes). */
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
    gpus: [],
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
    gpus?: Record<string, unknown> | Array<Record<string, unknown>>
    gpuPerf?: Record<string, unknown> | Array<Record<string, unknown>>
  }

  const disks: MonitorDiskMetric[] = []
  for (const item of toArray(parsed?.disks)) {
    const rawMount = typeof item?.DeviceID === 'string' ? item.DeviceID.trim() : ''
    const mount = rawMount.replace(/\\+$/, '')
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
    const rawIpv4s = toArray(item.IPv4 as string | string[] | undefined).filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    )
    const rawIpv6s = toArray(item.IPv6 as string | string[] | undefined).filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    )
    const rawCidrs = toArray(item.CIDRs as string | string[] | undefined)
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map(stripIpv6Scope)
    const ipv4s = sortIpv4s([...rawIpv4s, ...(meta?.ipv4s ?? []), ipMap[name], meta?.ip].filter(Boolean) as string[])
    const ipv6s = sortIpv6s([...rawIpv6s, ...(meta?.ipv6s ?? []), meta?.ipv6].filter(Boolean) as string[])
    const cidrs = uniqueStrings([...rawCidrs, ...(meta?.cidrs ?? []), meta?.cidr].filter(Boolean) as string[])
    const ip = ipv4s[0]
    const ipv6 = ipv6s[0]
    const mac = normalizeMac(typeof item.Mac === 'string' ? item.Mac : undefined) ?? normalizeMac(meta?.mac)
    const netmask =
      (typeof item.Netmask === 'string' && item.Netmask.trim() ? item.Netmask.trim() : undefined) ?? meta?.netmask
    const cidr = cidrs[0] ?? meta?.cidr
    const description =
      typeof item.Description === 'string' && item.Description.trim() ? item.Description.trim() : undefined
    const speedMbps = normalizeSpeedMbps(item.Speed)
    const operStatus = normalizeOperStatus(item.Status)
    if (!ip && !ipv6 && rxTotalBytes === 0 && txTotalBytes === 0 && operStatus !== 'up') continue
    network.push({
      name,
      ...(ip ? { ip } : {}),
      ...(ipv4s.length > 0 ? { ipv4s } : {}),
      ...(ipv6 ? { ipv6 } : {}),
      ...(ipv6s.length > 0 ? { ipv6s } : {}),
      ...(mac ? { mac } : {}),
      ...(netmask ? { netmask } : {}),
      ...(cidr ? { cidr } : {}),
      ...(cidrs.length > 0 ? { cidrs } : {}),
      ...(description ? { description } : {}),
      ...(speedMbps !== undefined ? { speedMbps } : {}),
      ...(operStatus ? { operStatus } : {}),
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

  const gpuPerfRows = toArray(parsed?.gpuPerf)
  const gpus: MonitorGpuMetric[] = []
  for (const item of toArray(parsed?.gpus)) {
    const name = typeof item?.Name === 'string' ? item.Name.trim() : ''
    if (!name) continue
    const rawVendor = typeof item?.Vendor === 'string' ? item.Vendor.trim() : undefined
    const vendor = normalizeGpuVendor(rawVendor, name)
    if (isVirtualDisplayAdapter(name, vendor)) continue
    const driverVersion =
      typeof item?.DriverVersion === 'string' && item.DriverVersion.trim() ? item.DriverVersion.trim() : undefined
    const totalBytes = hasFiniteNumber(item?.AdapterRAM) ? Math.round(toFiniteNumber(item.AdapterRAM)) : undefined
    gpus.push({
      index: gpus.length,
      name,
      ...(vendor ? { vendor } : {}),
      ...(driverVersion ? { driverVersion } : {}),
      ...(totalBytes !== undefined && totalBytes > 0 ? { memoryTotalBytes: totalBytes } : {}),
    })
  }
  // Only attach WDDM perf counters when a single non-NVIDIA GPU can be mapped unambiguously.
  if (gpus.length === 1 && !isNvidiaGpu(gpus[0]) && gpuPerfRows.length > 0) {
    let matchedPerf: Record<string, unknown> | undefined
    if (gpuPerfRows.length === 1) {
      matchedPerf = gpuPerfRows[0]
    } else {
      const dedicatedRows = gpuPerfRows.filter((row) => toFiniteNumber(row?.DedicatedUsed) > 0)
      if (dedicatedRows.length === 1) matchedPerf = dedicatedRows[0]
    }
    if (matchedPerf) {
      const gpu = gpus[0]
      if (hasFiniteNumber(matchedPerf.Utilization)) {
        gpu.usagePercent = Math.min(100, Math.max(0, Number(toFiniteNumber(matchedPerf.Utilization).toFixed(1))))
      }
      if (hasFiniteNumber(matchedPerf.DedicatedUsed)) {
        gpu.memoryUsedBytes = Math.round(toFiniteNumber(matchedPerf.DedicatedUsed))
      }
      if (gpu.memoryTotalBytes !== undefined && gpu.memoryTotalBytes > 0 && gpu.memoryUsedBytes !== undefined) {
        gpu.memoryFreeBytes = Math.max(0, gpu.memoryTotalBytes - gpu.memoryUsedBytes)
        gpu.memoryUsagePercent = clampPercent(gpu.memoryUsedBytes, gpu.memoryTotalBytes)
      }
    }
  }

  return { disks, diskIo, network, swap, processes, processorQueueLength, sockets, gpus }
}

/** Backwards-compatible helper exposing disks and network counters from Windows PowerShell JSON. */
export const parseWindowsDiskAndNetJson = (
  rawJson: string,
  ipMap: Record<string, string>,
): { disks: MonitorDiskMetric[]; network: RawNetCounterSample[] } => {
  const full = parseWindowsSystemJson(rawJson, ipMap)
  return { disks: full.disks, network: full.network }
}

/** Pure-Node fallback probing Windows drive letters C:..Z: via `fs.promises.statfs` when PowerShell fails. */
export const collectWindowsDisksFallback = async (
  statfsFn: typeof fs.promises.statfs = fs.promises.statfs,
): Promise<MonitorDiskMetric[]> => {
  if (typeof statfsFn !== 'function') return []
  const results = await Promise.all(
    WINDOWS_DRIVE_LETTERS.map(async (letter): Promise<MonitorDiskMetric | null> => {
      const drivePath = `${letter}:\\`
      try {
        const stats = await statfsFn(drivePath)
        const bsize = Number(stats.bsize)
        const blocks = Number(stats.blocks)
        const bavail = Number(stats.bavail)
        if (!Number.isFinite(bsize) || !Number.isFinite(blocks) || bsize <= 0 || blocks <= 0) return null
        const totalBytes = Math.round(bsize * blocks)
        const freeBytes = Math.min(totalBytes, Math.max(0, Math.round(bsize * (Number.isFinite(bavail) ? bavail : 0))))
        const usedBytes = Math.max(0, totalBytes - freeBytes)
        return {
          mount: `${letter}:`,
          totalBytes,
          usedBytes,
          freeBytes,
          usagePercent: clampPercent(usedBytes, totalBytes),
        }
      } catch {
        return null
      }
    }),
  )
  return results.filter((item): item is MonitorDiskMetric => item !== null)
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
      ...(sample.ipv4s && sample.ipv4s.length > 0 ? { ipv4s: sample.ipv4s } : {}),
      ...(sample.ipv6 ? { ipv6: sample.ipv6 } : {}),
      ...(sample.ipv6s && sample.ipv6s.length > 0 ? { ipv6s: sample.ipv6s } : {}),
      ...(sample.mac ? { mac: sample.mac } : {}),
      ...(sample.netmask ? { netmask: sample.netmask } : {}),
      ...(sample.cidr ? { cidr: sample.cidr } : {}),
      ...(sample.cidrs && sample.cidrs.length > 0 ? { cidrs: sample.cidrs } : {}),
      ...(sample.description ? { description: sample.description } : {}),
      ...(sample.speedMbps !== undefined ? { speedMbps: sample.speedMbps } : {}),
      ...(sample.operStatus ? { operStatus: sample.operStatus } : {}),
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

/** Collects non-internal IPv4/IPv6/netmask/CIDR/MAC metadata per interface from `os.networkInterfaces()`. */
export const collectInterfaceMaps = (
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): { ipMap: Record<string, string>; metaMap: Record<string, InterfaceMeta> } => {
  const ipMap: Record<string, string> = {}
  const metaMap: Record<string, InterfaceMeta> = {}
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!addresses) continue
    const nonInternal = addresses.filter((addr) => !addr.internal)
    if (nonInternal.length === 0) continue

    const v4Infos = nonInternal
      .filter((addr) => addr.family === 'IPv4' && addr.address)
      .sort((a, b) => Number(isPreferredIpv4(b.address)) - Number(isPreferredIpv4(a.address)))
    const v6Infos = nonInternal
      .filter((addr) => addr.family === 'IPv6' && addr.address)
      .sort((a, b) => Number(isLinkLocalIpv6(a.address)) - Number(isLinkLocalIpv6(b.address)))

    const ipv4s = sortIpv4s(v4Infos.map((info) => info.address))
    const ipv6s = sortIpv6s(v6Infos.map((info) => info.address))
    const cidrs = uniqueStrings([
      ...v4Infos.map((info) => (info.cidr ? info.cidr.trim() : undefined)),
      ...v6Infos
        .filter((info) => !isLinkLocalIpv6(info.address))
        .map((info) => (info.cidr ? stripIpv6Scope(info.cidr) : undefined)),
    ])
    const primaryInfo = v4Infos[0] ?? v6Infos[0]
    const mac = normalizeMac(nonInternal.find((addr) => normalizeMac(addr.mac))?.mac)

    if (ipv4s[0]) ipMap[name] = ipv4s[0]
    metaMap[name] = {
      ...(ipv4s[0] ? { ip: ipv4s[0] } : {}),
      ...(ipv4s.length > 0 ? { ipv4s } : {}),
      ...(ipv6s[0] ? { ipv6: ipv6s[0] } : {}),
      ...(ipv6s.length > 0 ? { ipv6s } : {}),
      ...(mac ? { mac } : {}),
      ...(primaryInfo?.netmask ? { netmask: primaryInfo.netmask } : {}),
      ...(primaryInfo?.cidr ? { cidr: stripIpv6Scope(primaryInfo.cidr) } : {}),
      ...(cidrs.length > 0 ? { cidrs } : {}),
    }
  }
  return { ipMap, metaMap }
}

const findMatchingMeta = (
  sample: RawNetCounterSample,
  metaMap: Record<string, InterfaceMeta>,
  lowerMap: Map<string, [string, InterfaceMeta]>,
  macMap: Map<string, [string, InterfaceMeta]>,
): [string, InterfaceMeta] | undefined => {
  if (metaMap[sample.name]) return [sample.name, metaMap[sample.name]]
  const byLower = lowerMap.get(sample.name.toLowerCase())
  if (byLower) return byLower
  const sampleMac = normalizeMac(sample.mac)
  if (sampleMac) {
    const byMac = macMap.get(sampleMac)
    if (byMac) return byMac
  }
  return undefined
}

const hasRoutableIp = (sample: { ip?: string; ipv4s?: string[]; ipv6?: string; ipv6s?: string[] }): boolean => {
  if (sample.ip || (sample.ipv4s && sample.ipv4s.length > 0)) return true
  const v6List = sample.ipv6s?.length ? sample.ipv6s : sample.ipv6 ? [sample.ipv6] : []
  return v6List.some((addr) => !isLinkLocalIpv6(addr))
}

const rankNetworkSample = (sample: RawNetCounterSample): number => {
  const v4 = sample.ipv4s ?? (sample.ip ? [sample.ip] : [])
  if (v4.some((addr) => isPreferredIpv4(addr))) return 0
  if (v4.length > 0) return 1
  if (hasRoutableIp(sample)) return 2
  if (sample.rxTotalBytes > 0 || sample.txTotalBytes > 0) return 3
  return 4
}

/** Merges OS byte/packet counter samples with `os.networkInterfaces()` metadata so NICs/IPs are never lost. */
export const mergeNetworkWithOsInterfaces = (
  samples: RawNetCounterSample[],
  metaMap: Record<string, InterfaceMeta>,
): RawNetCounterSample[] => {
  const lowerMap = new Map<string, [string, InterfaceMeta]>()
  const macCounts = new Map<string, number>()
  const macMap = new Map<string, [string, InterfaceMeta]>()
  for (const [name, meta] of Object.entries(metaMap)) {
    lowerMap.set(name.toLowerCase(), [name, meta])
    const mac = normalizeMac(meta.mac)
    if (mac) {
      macCounts.set(mac, (macCounts.get(mac) ?? 0) + 1)
    }
  }
  // Only allow MAC fallback matching when the MAC uniquely identifies one interface (safe for VLAN/team/vSwitch).
  for (const [name, meta] of Object.entries(metaMap)) {
    const mac = normalizeMac(meta.mac)
    if (mac && macCounts.get(mac) === 1) {
      macMap.set(mac, [name, meta])
    }
  }

  const matchedMetaNames = new Set<string>()
  const merged: RawNetCounterSample[] = []

  for (const sample of samples) {
    const match = findMatchingMeta(sample, metaMap, lowerMap, macMap)
    const meta = match?.[1]
    if (match) matchedMetaNames.add(match[0])

    const ipv4s = sortIpv4s(
      [...(sample.ipv4s ?? []), sample.ip, ...(meta?.ipv4s ?? []), meta?.ip].filter(Boolean) as string[],
    )
    const ipv6s = sortIpv6s(
      [...(sample.ipv6s ?? []), sample.ipv6, ...(meta?.ipv6s ?? []), meta?.ipv6].filter(Boolean) as string[],
    )
    const cidrs = uniqueStrings(
      [...(sample.cidrs ?? []), sample.cidr, ...(meta?.cidrs ?? []), meta?.cidr].filter(Boolean) as string[],
    )
    const ip = ipv4s[0]
    const ipv6 = ipv6s[0]
    const mac = normalizeMac(sample.mac) ?? normalizeMac(meta?.mac)
    const netmask = sample.netmask ?? meta?.netmask
    const cidr = cidrs[0] ?? sample.cidr ?? meta?.cidr
    const description = sample.description ?? meta?.description
    const speedMbps = sample.speedMbps ?? meta?.speedMbps
    const operStatus = sample.operStatus ?? meta?.operStatus

    const item: RawNetCounterSample = {
      ...sample,
      ...(ip ? { ip } : {}),
      ...(ipv4s.length > 0 ? { ipv4s } : {}),
      ...(ipv6 ? { ipv6 } : {}),
      ...(ipv6s.length > 0 ? { ipv6s } : {}),
      ...(mac ? { mac } : {}),
      ...(netmask ? { netmask } : {}),
      ...(cidr ? { cidr } : {}),
      ...(cidrs.length > 0 ? { cidrs } : {}),
      ...(description ? { description } : {}),
      ...(speedMbps !== undefined ? { speedMbps } : {}),
      ...(operStatus ? { operStatus } : {}),
    }
    if (!hasRoutableIp(item) && item.rxTotalBytes === 0 && item.txTotalBytes === 0 && item.operStatus !== 'up') {
      continue
    }
    merged.push(item)
  }

  const hadCounterSamples = samples.length > 0
  for (const [name, meta] of Object.entries(metaMap)) {
    if (matchedMetaNames.has(name)) continue
    const includeFallback = hadCounterSamples ? hasRoutableIp(meta) : Boolean(meta.ip || meta.ipv6 || meta.mac)
    if (!includeFallback) continue
    merged.push({
      name,
      ...(meta.ip ? { ip: meta.ip } : {}),
      ...(meta.ipv4s && meta.ipv4s.length > 0 ? { ipv4s: meta.ipv4s } : {}),
      ...(meta.ipv6 ? { ipv6: meta.ipv6 } : {}),
      ...(meta.ipv6s && meta.ipv6s.length > 0 ? { ipv6s: meta.ipv6s } : {}),
      ...(meta.mac ? { mac: meta.mac } : {}),
      ...(meta.netmask ? { netmask: meta.netmask } : {}),
      ...(meta.cidr ? { cidr: meta.cidr } : {}),
      ...(meta.cidrs && meta.cidrs.length > 0 ? { cidrs: meta.cidrs } : {}),
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.speedMbps !== undefined ? { speedMbps: meta.speedMbps } : {}),
      ...(meta.operStatus ? { operStatus: meta.operStatus } : {}),
      rxTotalBytes: 0,
      txTotalBytes: 0,
    })
  }

  return merged.sort((a, b) => rankNetworkSample(a) - rankNetworkSample(b) || a.name.localeCompare(b.name))
}

/** Derives primary host IP and deduplicated list of routable IPv4 and non-link-local IPv6 addresses across all NICs. */
export const deriveHostIps = (
  network: RawNetCounterSample[],
  metaMap: Record<string, InterfaceMeta>,
): { ip?: string; ips: string[] } => {
  const allV4: string[] = []
  const allV6: string[] = []
  for (const item of network) {
    if (item.ipv4s) allV4.push(...item.ipv4s)
    if (item.ip) allV4.push(item.ip)
    if (item.ipv6s) allV6.push(...item.ipv6s)
    if (item.ipv6) allV6.push(item.ipv6)
  }
  for (const meta of Object.values(metaMap)) {
    if (meta.ipv4s) allV4.push(...meta.ipv4s)
    if (meta.ip) allV4.push(meta.ip)
    if (meta.ipv6s) allV6.push(...meta.ipv6s)
    if (meta.ipv6) allV6.push(meta.ipv6)
  }
  const uniqueV4 = uniqueStrings(allV4).filter((addr) => !addr.startsWith('127.') && !addr.startsWith('0.'))
  const preferredV4 = uniqueV4.filter(isPreferredIpv4)
  const fallbackV4 = uniqueV4.filter((addr) => addr.startsWith('169.254.'))
  const globalV6 = sortIpv6s(allV6).filter((addr) => !isLinkLocalIpv6(addr) && addr !== '::1')
  const ips = preferredV4.length > 0 || globalV6.length > 0 ? [...preferredV4, ...globalV6] : fallbackV4
  return { ...(ips[0] ? { ip: ips[0] } : {}), ips }
}

const readOsVersion = (): string => {
  const maybeVersion = (os as unknown as { version?: () => string }).version
  if (typeof maybeVersion === 'function') {
    const version = maybeVersion()
    if (version) return version
  }
  return `${os.type()} ${os.release()}`
}

const readFileQuiet = (filePath: string): Promise<string> => fs.promises.readFile(filePath, 'utf8').catch(() => '')

const enrichLinuxSysNetMeta = async (metaMap: Record<string, InterfaceMeta>): Promise<void> => {
  const names = Object.keys(metaMap)
  await Promise.all(
    names.map(async (name) => {
      const base = path.join('/sys/class/net', name)
      const [operRaw, speedRaw] = await Promise.all([
        readFileQuiet(path.join(base, 'operstate')),
        readFileQuiet(path.join(base, 'speed')),
      ])
      const operStatus = normalizeOperStatus(operRaw)
      if (operStatus) metaMap[name].operStatus = operStatus
      const speedNum = Number(speedRaw.trim())
      if (Number.isFinite(speedNum) && speedNum > 0) metaMap[name].speedMbps = round2(speedNum)
    }),
  )
}

export interface LocalCollectOptions {
  nodeId: string
  intervalSec?: number
  toggles?: ProducerMetricToggles
}

/** Collects full host metrics on macOS, Linux, and Windows (Win10+ / Server 2016+) without native C++ addons. */
export class LocalCollector {
  private prevCpus: os.CpuInfo[] | null = null
  private prevNetCounters: Record<string, NetCounterState> = {}
  private prevDiskIoCounters: Record<string, { xfrs: number; totalBytes: number }> = {}
  private prevLinuxDiskIoCounters: Record<string, LinuxDiskIoState> = {}
  private prevTs = 0
  private cachedOsVersion = ''
  private winPsSession: WindowsPowerShellSession | null = null
  private nvidiaSmiExe: string | null | undefined = undefined
  private nvidiaSmiRetryAfterTs = 0
  private macDisplaysExpireAt = 0
  private cachedMacDisplayGpus: MonitorGpuMetric[] | null = null
  private cachedPorts: MonitorPortMetric[] | null = null
  private lastPortsCollectTs = 0
  private winPortsInitialized = false

  public dispose(): void {
    this.winPortsInitialized = false
    if (this.winPsSession) {
      this.winPsSession.dispose()
      this.winPsSession = null
    }
  }

  private async collectWindowsPortsSafe(): Promise<MonitorPortMetric[] | null> {
    if (!this.winPsSession) {
      this.winPsSession = new WindowsPowerShellSession()
    }
    const result = await collectWindowsPorts({
      execFn: execFileAsync,
      runPs: (script, minTimeoutMs) => this.winPsSession!.run(script, minTimeoutMs),
      initialized: this.winPortsInitialized,
      coldTimeoutMs: WINDOWS_COLD_TIMEOUT_MS,
      commandTimeoutMs: COMMAND_TIMEOUT_MS,
    })
    if (result.initialized) this.winPortsInitialized = true
    return result.ports
  }

  private resolveNvidiaSmiCandidates(platform: MonitorPlatform): string[] {
    if (platform === 'win32') {
      const candidates: string[] = []
      const sysRoot = process.env.SystemRoot
      if (sysRoot) candidates.push(path.join(sysRoot, 'System32', 'nvidia-smi.exe'))
      const programFiles = process.env.ProgramFiles
      if (programFiles) {
        candidates.push(path.join(programFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'))
      }
      const existing = candidates.find((candidate) => {
        try {
          return fs.existsSync(candidate)
        } catch {
          return false
        }
      })
      return existing ? [existing] : ['nvidia-smi.exe']
    }
    if (platform === 'linux') {
      const candidates = ['/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi']
      const existing = candidates.find((candidate) => {
        try {
          return fs.existsSync(candidate)
        } catch {
          return false
        }
      })
      return existing ? [existing] : ['nvidia-smi']
    }
    return []
  }

  private async collectNvidiaSmiGpus(platform: MonitorPlatform): Promise<MonitorGpuMetric[]> {
    if (platform !== 'win32' && platform !== 'linux') return []
    if (this.nvidiaSmiExe === null) return []
    if (Date.now() < this.nvidiaSmiRetryAfterTs) return []

    const exe = this.nvidiaSmiExe ?? this.resolveNvidiaSmiCandidates(platform)[0]
    if (!exe) {
      this.nvidiaSmiExe = null
      return []
    }
    try {
      const out = await execFileAsync(exe, NVIDIA_SMI_ARGS, { timeout: COMMAND_TIMEOUT_MS, windowsHide: true })
      this.nvidiaSmiExe = exe
      this.nvidiaSmiRetryAfterTs = 0
      return parseNvidiaSmiCsv(out)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.nvidiaSmiExe = null
      } else {
        this.nvidiaSmiRetryAfterTs = Date.now() + NVIDIA_SMI_RETRY_COOLDOWN_MS
      }
      return []
    }
  }

  private async collectLinuxDrmGpus(nvidiaGpus: MonitorGpuMetric[]): Promise<MonitorGpuMetric[]> {
    const entries = await fs.promises.readdir('/sys/class/drm').catch(() => [] as string[])
    const cardNames = entries.filter((name) => /^card\d+$/.test(name)).sort()
    if (cardNames.length === 0) return nvidiaGpus

    const parsedCards = await Promise.all(
      cardNames.map(async (cardName, idx): Promise<MonitorGpuMetric | null> => {
        const deviceDir = path.join('/sys/class/drm', cardName, 'device')
        const [vendorId, deviceId, productName, uevent, gpuBusyPercent, vramTotalBytes, vramUsedBytes, hwmonEntries] =
          await Promise.all([
            readFileQuiet(path.join(deviceDir, 'vendor')),
            readFileQuiet(path.join(deviceDir, 'device')),
            readFileQuiet(path.join(deviceDir, 'product_name')),
            readFileQuiet(path.join(deviceDir, 'uevent')),
            readFileQuiet(path.join(deviceDir, 'gpu_busy_percent')),
            readFileQuiet(path.join(deviceDir, 'mem_info_vram_total')),
            readFileQuiet(path.join(deviceDir, 'mem_info_vram_used')),
            fs.promises.readdir(path.join(deviceDir, 'hwmon')).catch(() => [] as string[]),
          ])
        let tempMillidegC = ''
        let powerMicrowatts = ''
        let powerCapMicrowatts = ''
        let pwm = ''
        let pwmMax = ''
        const hwmonName = hwmonEntries.find((name) => name.startsWith('hwmon'))
        if (hwmonName) {
          const hwmonDir = path.join(deviceDir, 'hwmon', hwmonName)
          const [t1, pAvg, pIn, pCap, pwmVal, pwmMaxVal] = await Promise.all([
            readFileQuiet(path.join(hwmonDir, 'temp1_input')),
            readFileQuiet(path.join(hwmonDir, 'power1_average')),
            readFileQuiet(path.join(hwmonDir, 'power1_input')),
            readFileQuiet(path.join(hwmonDir, 'power1_cap')),
            readFileQuiet(path.join(hwmonDir, 'pwm1')),
            readFileQuiet(path.join(hwmonDir, 'pwm1_max')),
          ])
          tempMillidegC = t1
          powerMicrowatts = pAvg || pIn
          powerCapMicrowatts = pCap
          pwm = pwmVal
          pwmMax = pwmMaxVal
        }
        return parseLinuxDrmGpuCard(
          {
            cardName,
            vendorId,
            deviceId,
            productName,
            uevent,
            gpuBusyPercent,
            vramTotalBytes,
            vramUsedBytes,
            tempMillidegC,
            powerMicrowatts,
            powerCapMicrowatts,
            pwm,
            pwmMax,
          },
          idx,
        )
      }),
    )

    const drmGpus = parsedCards.filter((gpu): gpu is MonitorGpuMetric => gpu !== null)
    return mergeGpuLists(nvidiaGpus, drmGpus, { skipSecondaryNvidia: nvidiaGpus.length > 0 })
  }

  public async collect(options: LocalCollectOptions): Promise<MonitorMetricsPayload> {
    const now = Date.now()
    const elapsedSec = this.prevTs > 0 && now > this.prevTs ? (now - this.prevTs) / 1000 : 0
    const toggles: ProducerMetricToggles = options.toggles ?? { ...DEFAULT_PRODUCER_METRIC_TOGGLES }
    const collectGpus = toggles.gpus !== false
    const collectPorts = toggles.ports !== false
    const needRefreshPorts =
      collectPorts && (this.cachedPorts === null || now - this.lastPortsCollectTs >= PORTS_CACHE_TTL_MS)
    const platform: MonitorPlatform =
      process.platform === 'darwin'
        ? 'darwin'
        : process.platform === 'win32'
          ? 'win32'
          : process.platform === 'linux'
            ? 'linux'
            : 'unknown'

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
    let ports: MonitorPortMetric[] | undefined
    let processes: MonitorProcessMetric | undefined
    let fileDescriptors: MonitorFileDescriptorMetric | undefined
    let gpus: MonitorGpuMetric[] | undefined

    const { ipMap, metaMap } = collectInterfaceMaps()

    if (platform === 'darwin') {
      const [load1, load5, load15] = os.loadavg()
      load = {
        load1: round2(load1),
        load5: round2(load5),
        load15: round2(load15),
      }
      const needMacDisplayCache = collectGpus && now >= this.macDisplaysExpireAt
      const [
        vmStatOut,
        swapOut,
        dfOut,
        iostatOut,
        netstatOut,
        tcpRes,
        udpRes,
        psOut,
        fdOut,
        macDisplaysOut,
        ioregGpuOut,
      ] = await Promise.all([
        toggles.memory ? execFileAsync('vm_stat', []).catch(() => '') : Promise.resolve(''),
        toggles.memory ? execFileAsync('sysctl', ['-n', 'vm.swapusage']).catch(() => '') : Promise.resolve(''),
        toggles.disks ? execFileAsync('df', ['-kPi']).catch(() => '') : Promise.resolve(''),
        toggles.disks ? execFileAsync('iostat', ['-d', '-I', '-c', '1']).catch(() => '') : Promise.resolve(''),
        toggles.network ? execFileAsync('netstat', ['-ibn']).catch(() => '') : Promise.resolve(''),
        toggles.network || needRefreshPorts
          ? execFileAsync('netstat', ['-anv', '-p', 'tcp']).then(
              (out) => ({ ok: true, out }),
              () => ({ ok: false, out: '' }),
            )
          : Promise.resolve({ ok: false, out: '' }),
        needRefreshPorts
          ? execFileAsync('netstat', ['-anv', '-p', 'udp']).then(
              (out) => ({ ok: true, out }),
              () => ({ ok: false, out: '' }),
            )
          : Promise.resolve({ ok: false, out: '' }),
        execFileAsync('ps', ['-A', '-o', 'stat=']).catch(() => ''),
        execFileAsync('sysctl', ['-n', 'kern.num_files', 'kern.maxfiles']).catch(() => ''),
        needMacDisplayCache
          ? execFileAsync('system_profiler', ['SPDisplaysDataType', '-json']).catch(() => '')
          : Promise.resolve(''),
        collectGpus
          ? execFileAsync('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']).catch(() => '')
          : Promise.resolve(''),
      ])
      const tcpOut = tcpRes.out
      if (needRefreshPorts) {
        const nextPorts = await collectMacPorts(execFileAsync, {
          tcpOut: tcpRes.out,
          udpOut: udpRes.out,
          tcpOk: tcpRes.ok,
          udpOk: udpRes.ok,
          commandTimeoutMs: COMMAND_TIMEOUT_MS,
        }).catch(() => null)
        if (nextPorts !== null) {
          this.cachedPorts = nextPorts
          this.lastPortsCollectTs = now
        }
      }
      if (collectPorts && this.cachedPorts !== null) {
        ports = this.cachedPorts
      }
      if (needMacDisplayCache) {
        const displays = tryParseMacDisplays(macDisplaysOut)
        if (displays !== null) {
          this.cachedMacDisplayGpus = displays
          this.macDisplaysExpireAt = now + 5 * 60_000
        }
      }
      if (collectGpus) {
        const merged = mergeMacGpus(this.cachedMacDisplayGpus ?? [], parseMacIoregGpuStats(ioregGpuOut))
        if (merged.length > 0) gpus = merged
      }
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
    } else if (platform === 'linux') {
      const [load1, load5, load15] = os.loadavg()
      load = {
        load1: round2(load1),
        load5: round2(load5),
        load15: round2(load15),
      }
      const [meminfoOut, dfOut, diskstatsOut, netDevOut, tcpOut, tcp6Out, statOut, fileNrOut, procEntries, nvidiaGpus] =
        await Promise.all([
          toggles.memory ? readFileQuiet('/proc/meminfo') : Promise.resolve(''),
          toggles.disks ? execFileAsync('df', ['-kPT']).catch(() => '') : Promise.resolve(''),
          toggles.disks ? readFileQuiet('/proc/diskstats') : Promise.resolve(''),
          toggles.network ? readFileQuiet('/proc/net/dev') : Promise.resolve(''),
          toggles.network ? readFileQuiet('/proc/net/tcp') : Promise.resolve(''),
          toggles.network ? readFileQuiet('/proc/net/tcp6') : Promise.resolve(''),
          readFileQuiet('/proc/stat'),
          readFileQuiet('/proc/sys/fs/file-nr'),
          fs.promises.readdir('/proc').catch(() => [] as string[]),
          collectGpus ? this.collectNvidiaSmiGpus('linux') : Promise.resolve([] as MonitorGpuMetric[]),
          toggles.network ? enrichLinuxSysNetMeta(metaMap) : Promise.resolve(),
        ])
      if (collectGpus) {
        const merged = await this.collectLinuxDrmGpus(nvidiaGpus)
        if (merged.length > 0) gpus = merged
      }
      if (toggles.memory) {
        if (meminfoOut) {
          memory = parseLinuxMeminfo(meminfoOut, totalMem)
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
      }
      if (toggles.disks) {
        disks = dfOut ? parseLinuxDf(dfOut) : []
        const rawIo = diskstatsOut ? parseLinuxDiskstats(diskstatsOut) : []
        if (rawIo.length > 0) {
          const ratedIo = computeLinuxDiskIoRates(rawIo, this.prevLinuxDiskIoCounters, elapsedSec)
          diskIo = ratedIo.metrics
          this.prevLinuxDiskIoCounters = ratedIo.nextCounters
        }
      }
      if (toggles.network) {
        rawNet = netDevOut ? parseLinuxNetDev(netDevOut, ipMap, metaMap) : []
        if (tcpOut || tcp6Out) {
          sockets = parseLinuxTcpStates(tcpOut, tcp6Out)
        }
      }
      if (needRefreshPorts) {
        const nextPorts = await collectLinuxPorts(
          execFileAsync,
          tcpOut,
          tcp6Out,
          procEntries,
          COMMAND_TIMEOUT_MS,
        ).catch(() => null)
        if (nextPorts !== null) {
          this.cachedPorts = nextPorts
          this.lastPortsCollectTs = now
        }
      }
      if (collectPorts && this.cachedPorts !== null) {
        ports = this.cachedPorts
      }
      const pidCount = procEntries.filter((entry) => /^\d+$/.test(entry)).length
      if (pidCount > 0 || statOut) {
        processes = parseLinuxProcesses(statOut, pidCount)
      }
      const fd = parseLinuxFileNr(fileNrOut)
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
      if (!this.winPsSession) {
        this.winPsSession = new WindowsPowerShellSession()
      }
      const nvidiaGpusPromise = collectGpus
        ? this.collectNvidiaSmiGpus('win32')
        : Promise.resolve([] as MonitorGpuMetric[])
      try {
        const [jsonOut, nvidiaGpus] = await Promise.all([
          this.winPsSession.run(WINDOWS_COMBINED_SCRIPT),
          nvidiaGpusPromise,
        ])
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
        if (collectGpus) {
          const merged = mergeGpuLists(nvidiaGpus, parsed.gpus, { skipSecondaryNvidia: nvidiaGpus.length > 0 })
          if (merged.length > 0) gpus = merged
        }
      } catch {
        if (toggles.disks) disks = []
        rawNet = []
        if (collectGpus) {
          const nvidiaGpus = await nvidiaGpusPromise.catch(() => [] as MonitorGpuMetric[])
          if (nvidiaGpus.length > 0) gpus = nvidiaGpus
        }
      }
      if (toggles.disks && (!disks || disks.length === 0)) {
        disks = await collectWindowsDisksFallback()
      }
      if (needRefreshPorts) {
        const nextPorts = await this.collectWindowsPortsSafe().catch(() => null)
        if (nextPorts !== null) {
          this.cachedPorts = nextPorts
          this.lastPortsCollectTs = now
        }
      }
      if (collectPorts && this.cachedPorts !== null) {
        ports = this.cachedPorts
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
    let mergedRawNet: RawNetCounterSample[] = []
    if (toggles.network) {
      mergedRawNet = mergeNetworkWithOsInterfaces(rawNet, metaMap)
      const rated = computeNetworkRates(mergedRawNet, this.prevNetCounters, elapsedSec)
      network = rated.metrics
      this.prevNetCounters = rated.nextCounters
    }
    const hostIps = deriveHostIps(mergedRawNet, metaMap)
    this.prevTs = now

    return {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      ts: now,
      nodeId: options.nodeId,
      hostname: os.hostname(),
      platform,
      osVersion: this.cachedOsVersion,
      arch: os.arch(),
      ...(hostIps.ip ? { ip: hostIps.ip } : {}),
      ...(hostIps.ips.length > 0 ? { ips: hostIps.ips } : {}),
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
      ...(ports !== undefined ? { ports } : {}),
      ...(processes ? { processes } : {}),
      ...(fileDescriptors ? { fileDescriptors } : {}),
      ...(gpus && gpus.length > 0 ? { gpus } : {}),
    }
  }
}

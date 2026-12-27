import * as fs from 'fs'
import path from 'path'
import { MAX_COLLECTED_PORTS, MonitorPortMetric, stripIpv6Scope } from '@/utils/monitorProtocol'

export const PORTS_CACHE_TTL_MS = 5000

const DEFAULT_COMMAND_TIMEOUT_MS = 4500

export type ExecFileFn = (
  file: string,
  args: string[],
  options?: { timeout?: number; windowsHide?: boolean; env?: NodeJS.ProcessEnv },
) => Promise<string>

export interface ProcessLookupInfo {
  name?: string
  path?: string
}

// Locale-independent Windows port + owning process lookup (PowerShell 5.1+ / Windows Server 2016+).
// Tracks TCP and UDP status independently so partial failure falls back to `netstat.exe -ano`.
export const WINDOWS_PORTS_SCRIPT = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '$tcpOk = $false; $udpOk = $false; $ports = New-Object System.Collections.ArrayList; $wanted = @{}',
  'try { foreach ($c in @(Get-NetTCPConnection -State Listen -ErrorAction Stop)) { $id = if ($c.OwningProcess -ne $null) { [int]$c.OwningProcess } else { $null }; [void]$ports.Add([pscustomobject]@{ protocol = "tcp"; address = [string]$c.LocalAddress; port = [int]$c.LocalPort; state = "LISTEN"; pid = $id }); if ($id -ne $null -and $id -ge 0) { $wanted[$id] = $true } }; $tcpOk = $true } catch {}',
  'try { foreach ($u in @(Get-NetUDPEndpoint -ErrorAction Stop)) { $id = if ($u.OwningProcess -ne $null) { [int]$u.OwningProcess } else { $null }; [void]$ports.Add([pscustomobject]@{ protocol = "udp"; address = [string]$u.LocalAddress; port = [int]$u.LocalPort; state = "UNCONN"; pid = $id }); if ($id -ne $null -and $id -ge 0) { $wanted[$id] = $true } }; $udpOk = $true } catch {}',
  '$map = @{}',
  'if ($wanted.Count -gt 0) { try { foreach ($p in @(Get-CimInstance Win32_Process -Property ProcessId, Name, ExecutablePath)) { $id = [int]$p.ProcessId; if ($wanted.ContainsKey($id)) { $map["$id"] = @{ name = if ($p.Name) { [string]$p.Name } else { "" }; path = if ($p.ExecutablePath) { [string]$p.ExecutablePath } else { "" } } } } } catch {} }',
  'foreach ($id in @($wanted.Keys)) { $k = "$id"; $cur = $map[$k]; $hasName = $cur -and $cur.name; $hasPath = $cur -and $cur.path; if (-not $hasName -or -not $hasPath) { $proc = $null; try { $proc = [System.Diagnostics.Process]::GetProcessById([int]$id); $nm = if ($hasName) { $cur.name } else { [string]$proc.ProcessName }; $fp = if ($hasPath) { $cur.path } else { try { [string]$proc.MainModule.FileName } catch { "" } }; $map[$k] = @{ name = $nm; path = $fp } } catch {} finally { if ($proc) { try { $proc.Dispose() } catch {} } } } }',
  '@{ ok = ($tcpOk -and $udpOk); tcpOk = $tcpOk; udpOk = $udpOk; ports = $ports; procs = $map } | ConvertTo-Json -Depth 4 -Compress',
].join('; ')

const WINDOWS_NON_LISTENING_TCP_STATES = new Set([
  'ESTABLISHED',
  'TIME_WAIT',
  'CLOSE_WAIT',
  'FIN_WAIT_1',
  'FIN_WAIT_2',
  'SYN_SENT',
  'SYN_RECEIVED',
  'LAST_ACK',
  'CLOSING',
])

const toArray = <T>(value: T | T[] | null | undefined): T[] => {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

const isValidPortNumber = (port: number): boolean => Number.isInteger(port) && port >= 1 && port <= 65535

const parseOptionalPid = (value: unknown, allowZero = true): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined
  const pidNum = Number(value)
  if (!Number.isInteger(pidNum)) return undefined
  return allowZero ? (pidNum >= 0 ? pidNum : undefined) : pidNum > 0 ? pidNum : undefined
}

const basenameAnyPath = (filePath: string): string => {
  const trimmed = filePath.trim()
  if (!trimmed) return ''
  if (trimmed.includes('\\')) return path.win32.basename(trimmed)
  return path.posix.basename(trimmed)
}

export const resolveWindowsSystemExe = (name: string): string => {
  const sysRoot = process.env.SystemRoot
  if (sysRoot) {
    const candidate = path.join(sysRoot, 'System32', name)
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // Fall through to PATH lookup.
    }
  }
  return name
}

export const resolveLinuxSsExe = (): string => {
  const candidates = ['/usr/sbin/ss', '/sbin/ss', '/usr/bin/ss', '/bin/ss']
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // Try next candidate.
    }
  }
  return 'ss'
}

/** Deduplicates, merges missing metadata, sorts, and caps active port entries. */
export const normalizeAndDedupePorts = (raw: MonitorPortMetric[]): MonitorPortMetric[] => {
  const map = new Map<string, MonitorPortMetric>()
  for (const item of raw) {
    if (!item || (item.protocol !== 'tcp' && item.protocol !== 'udp')) continue
    if (!isValidPortNumber(item.port)) continue
    const address = item.address?.trim() || '*'
    const key = `${item.protocol}|${address}|${item.port}|${item.pid ?? ''}`
    const existing = map.get(key)
    if (existing) {
      if (!existing.state && item.state) existing.state = item.state
      if (!existing.processName && item.processName) existing.processName = item.processName
      if (!existing.processPath && item.processPath) existing.processPath = item.processPath
      continue
    }
    map.set(key, {
      protocol: item.protocol,
      address,
      port: item.port,
      ...(item.state ? { state: item.state } : {}),
      ...(item.pid !== undefined ? { pid: item.pid } : {}),
      ...(item.processName ? { processName: item.processName } : {}),
      ...(item.processPath ? { processPath: item.processPath } : {}),
    })
  }
  return Array.from(map.values())
    .sort((a, b) => {
      if (a.port !== b.port) return a.port - b.port
      if (a.protocol !== b.protocol) return a.protocol === 'tcp' ? -1 : 1
      const addrDiff = a.address.localeCompare(b.address)
      if (addrDiff !== 0) return addrDiff
      return (a.pid ?? Number.MAX_SAFE_INTEGER) - (b.pid ?? Number.MAX_SAFE_INTEGER)
    })
    .slice(0, MAX_COLLECTED_PORTS)
}

/** Enriches port entries with resolved process name and absolute executable path. */
export const attachProcessInfoToPorts = (
  ports: MonitorPortMetric[],
  procMap: Record<number, ProcessLookupInfo>,
): MonitorPortMetric[] =>
  normalizeAndDedupePorts(
    ports.map((item) => {
      if (item.pid === undefined) return item
      const info = procMap[item.pid]
      if (!info) return item
      const processPath = item.processPath || info.path?.trim() || undefined
      const processName =
        item.processName || info.name?.trim() || (processPath ? basenameAnyPath(processPath) : undefined)
      return {
        ...item,
        ...(processName ? { processName } : {}),
        ...(processPath ? { processPath } : {}),
      }
    }),
  )

const parseColonEndpoint = (raw: string): { address: string; port: number } | null => {
  const value = raw.trim()
  if (!value) return null
  const colonIdx = value.lastIndexOf(':')
  if (colonIdx <= 0 || colonIdx >= value.length - 1) return null
  const portStr = value.slice(colonIdx + 1)
  if (!/^\d+$/.test(portStr)) return null
  const port = Number(portStr)
  if (!isValidPortNumber(port)) return null
  let host = value.slice(0, colonIdx).trim()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
  }
  host = stripIpv6Scope(host)
  if (!host) host = '*'
  return { address: host, port }
}

/** Parses Windows `netstat.exe -ano` output (handles English and localized listening states). */
export const parseWindowsNetstatPorts = (output: string): MonitorPortMetric[] => {
  if (!output || typeof output !== 'string') return []
  const ports: MonitorPortMetric[] = []
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const tokens = line.split(/\s+/)
    if (tokens.length < 4) continue
    const proto = tokens[0].toUpperCase()
    if (proto === 'TCP') {
      if (tokens.length < 5) continue
      const state = tokens[3].toUpperCase()
      const remote = tokens[2].toUpperCase()
      const isWildcardRemote = remote === '0.0.0.0:0' || remote === '[::]:0' || remote === '*:*'
      const isListening = state === 'LISTENING' || (isWildcardRemote && !WINDOWS_NON_LISTENING_TCP_STATES.has(state))
      if (!isListening) continue
      const ep = parseColonEndpoint(tokens[1])
      if (!ep) continue
      const pid = parseOptionalPid(tokens[4], true)
      ports.push({
        protocol: 'tcp',
        address: ep.address,
        port: ep.port,
        state: 'LISTEN',
        ...(pid !== undefined ? { pid } : {}),
      })
    } else if (proto === 'UDP') {
      const ep = parseColonEndpoint(tokens[1])
      if (!ep) continue
      const pid = parseOptionalPid(tokens[tokens.length - 1], true)
      ports.push({
        protocol: 'udp',
        address: ep.address,
        port: ep.port,
        state: 'UNCONN',
        ...(pid !== undefined ? { pid } : {}),
      })
    }
  }
  return normalizeAndDedupePorts(ports)
}

const parseProcessMapObject = (parsed: unknown): Record<number, ProcessLookupInfo> => {
  const result: Record<number, ProcessLookupInfo> = {}
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result
  for (const [key, value] of Object.entries(parsed as Record<string, { name?: unknown; path?: unknown }>)) {
    if (!/^\d+$/.test(key) || !value || typeof value !== 'object') continue
    const pid = Number(key)
    const name = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : undefined
    const procPath = typeof value.path === 'string' && value.path.trim() ? value.path.trim() : undefined
    if (name || procPath) {
      result[pid] = {
        ...(name ? { name } : {}),
        ...(procPath ? { path: procPath } : {}),
      }
    }
  }
  return result
}

export interface ParsedWindowsPortsResult {
  ok: boolean
  tcpOk: boolean
  udpOk: boolean
  ports: MonitorPortMetric[]
}

/** Parses UTF-8 JSON emitted by `WINDOWS_PORTS_SCRIPT` (`Get-NetTCPConnection` + `Get-NetUDPEndpoint` + process map). */
export const parseWindowsPortsJson = (rawJson: string): ParsedWindowsPortsResult => {
  const cleaned = rawJson.replace(/^\uFEFF/, '').trim()
  if (!cleaned) return { ok: false, tcpOk: false, udpOk: false, ports: [] }
  try {
    const parsed = JSON.parse(cleaned) as {
      ok?: unknown
      tcpOk?: unknown
      udpOk?: unknown
      ports?: Record<string, unknown> | Array<Record<string, unknown>>
      procs?: unknown
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, tcpOk: false, udpOk: false, ports: [] }
    }
    const hasSplitFlags = typeof parsed.tcpOk === 'boolean' || typeof parsed.udpOk === 'boolean'
    const tcpOk = hasSplitFlags ? parsed.tcpOk === true : parsed.ok === true
    const udpOk = hasSplitFlags ? parsed.udpOk === true : parsed.ok === true
    const ok = tcpOk && udpOk

    const rawPorts: MonitorPortMetric[] = []
    for (const item of toArray(parsed.ports)) {
      const protocol = typeof item?.protocol === 'string' ? item.protocol.trim().toLowerCase() : ''
      if (protocol !== 'tcp' && protocol !== 'udp') continue
      const port = Number(item.port)
      if (!isValidPortNumber(port)) continue
      const rawAddr = typeof item.address === 'string' ? item.address.trim() : ''
      const address = rawAddr ? stripIpv6Scope(rawAddr) : '*'
      const state =
        typeof item.state === 'string' && item.state.trim()
          ? item.state.trim().toUpperCase()
          : protocol === 'tcp'
            ? 'LISTEN'
            : 'UNCONN'
      const pid = parseOptionalPid(item.pid, true)
      rawPorts.push({
        protocol,
        address,
        port,
        state,
        ...(pid !== undefined ? { pid } : {}),
      })
    }
    const procMap = parseProcessMapObject(parsed.procs)
    return {
      ok,
      tcpOk,
      udpOk,
      ports: attachProcessInfoToPorts(rawPorts, procMap),
    }
  } catch {
    return { ok: false, tcpOk: false, udpOk: false, ports: [] }
  }
}

/** Builds a PowerShell 5.1+ / Server 2016+ command resolving process names and executable paths for target PIDs. */
export const buildWindowsProcessLookupScript = (pids: number[]): string => {
  const validPids = Array.from(new Set(pids.filter((pid) => Number.isInteger(pid) && pid >= 0)))
  if (validPids.length === 0) return '"{}"'
  const wantedEntries = validPids.map((pid) => `${pid}=$true`).join(';')
  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$wanted = @{ ${wantedEntries} }`,
    '$map = @{}',
    'try { foreach ($p in @(Get-CimInstance Win32_Process -Property ProcessId, Name, ExecutablePath)) { $id = [int]$p.ProcessId; if ($wanted.ContainsKey($id)) { $map["$id"] = @{ name = if ($p.Name) { [string]$p.Name } else { "" }; path = if ($p.ExecutablePath) { [string]$p.ExecutablePath } else { "" } } } } } catch {}',
    'foreach ($id in @($wanted.Keys)) { $k = "$id"; $cur = $map[$k]; $hasName = $cur -and $cur.name; $hasPath = $cur -and $cur.path; if (-not $hasName -or -not $hasPath) { $proc = $null; try { $proc = [System.Diagnostics.Process]::GetProcessById([int]$id); $nm = if ($hasName) { $cur.name } else { [string]$proc.ProcessName }; $fp = if ($hasPath) { $cur.path } else { try { [string]$proc.MainModule.FileName } catch { "" } }; $map[$k] = @{ name = $nm; path = $fp } } catch {} finally { if ($proc) { try { $proc.Dispose() } catch {} } } } }',
    '$map | ConvertTo-Json -Depth 3 -Compress',
  ].join('; ')
}

/** Parses UTF-8 JSON emitted by `buildWindowsProcessLookupScript`. */
export const parseWindowsProcessMapJson = (rawJson: string): Record<number, ProcessLookupInfo> => {
  const cleaned = rawJson.replace(/^\uFEFF/, '').trim()
  if (!cleaned) return {}
  try {
    return parseProcessMapObject(JSON.parse(cleaned))
  } catch {
    return {}
  }
}

const findMacNetstatPidOffset = (output: string): number => {
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (!line.toLowerCase().includes('pid')) continue
    const tokens = line.split(/\s+/)
    const stateIdx = tokens.indexOf('(state)')
    const pidIdx = tokens.findIndex((t) => t.toLowerCase() === 'pid')
    if (stateIdx !== -1 && pidIdx > stateIdx) {
      return pidIdx - stateIdx - 1
    }
  }
  return 2
}

const parseMacNetstatEndpoint = (raw: string, proto: string): { address: string; port: number } | null => {
  const value = raw.trim()
  if (!value || value === '*.*') return null
  const dotIdx = value.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx >= value.length - 1) return null
  const portStr = value.slice(dotIdx + 1)
  if (!/^\d+$/.test(portStr)) return null
  const port = Number(portStr)
  if (!isValidPortNumber(port)) return null
  let host = stripIpv6Scope(value.slice(0, dotIdx))
  if (host === '*') {
    if (proto === 'tcp4' || proto === 'udp4') host = '0.0.0.0'
    else if (proto === 'tcp6' || proto === 'udp6') host = '::'
    else host = '*'
  }
  return { address: host, port }
}

/** Parses macOS `netstat -anv -p tcp` and `netstat -anv -p udp` outputs into active port entries with PIDs. */
export const parseMacNetstatPorts = (tcpOut: string, udpOut: string): MonitorPortMetric[] => {
  const ports: MonitorPortMetric[] = []
  const tcpPidOffset = tcpOut ? findMacNetstatPidOffset(tcpOut) : 2
  const udpPidOffset = udpOut ? findMacNetstatPidOffset(udpOut) : tcpPidOffset

  if (tcpOut) {
    for (const rawLine of tcpOut.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line.startsWith('tcp')) continue
      const tokens = line.split(/\s+/)
      if (tokens.length < 6 || tokens[5] !== 'LISTEN') continue
      const ep = parseMacNetstatEndpoint(tokens[3], tokens[0])
      if (!ep) continue
      const pidIdx = 6 + tcpPidOffset
      const pid = pidIdx < tokens.length ? parseOptionalPid(tokens[pidIdx], false) : undefined
      ports.push({
        protocol: 'tcp',
        address: ep.address,
        port: ep.port,
        state: 'LISTEN',
        ...(pid !== undefined ? { pid } : {}),
      })
    }
  }

  if (udpOut) {
    for (const rawLine of udpOut.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line.startsWith('udp')) continue
      const tokens = line.split(/\s+/)
      if (tokens.length < 5 || tokens[4] !== '*.*') continue
      const ep = parseMacNetstatEndpoint(tokens[3], tokens[0])
      if (!ep) continue
      const pidIdx = 5 + udpPidOffset
      const pid = pidIdx < tokens.length ? parseOptionalPid(tokens[pidIdx], false) : undefined
      ports.push({
        protocol: 'udp',
        address: ep.address,
        port: ep.port,
        state: 'UNCONN',
        ...(pid !== undefined ? { pid } : {}),
      })
    }
  }

  return normalizeAndDedupePorts(ports)
}

/** Parses macOS `ps -ww -p <pids> -o pid=,comm=` (or `-axo`) output into PID -> name/path map. */
export const parseMacPsCommMap = (output: string): Record<number, ProcessLookupInfo> => {
  const map: Record<number, ProcessLookupInfo> = {}
  if (!output || typeof output !== 'string') return map
  for (const rawLine of output.split(/\r?\n/)) {
    const match = rawLine.match(/^\s*(\d+)\s+(.+)$/)
    if (!match) continue
    const pid = Number(match[1])
    const cmd = match[2].trim()
    if (!Number.isInteger(pid) || pid < 0 || !cmd) continue
    if (cmd.startsWith('/')) {
      map[pid] = { name: path.posix.basename(cmd), path: cmd }
    } else {
      map[pid] = { name: cmd }
    }
  }
  return map
}

/** Parses Linux `ss -tulnp` output into active TCP/UDP port entries with optional PID/process names. */
export const parseLinuxSsPorts = (output: string): MonitorPortMetric[] => {
  if (!output || typeof output !== 'string') return []
  const ports: MonitorPortMetric[] = []
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const tokens = line.split(/\s+/)
    if (tokens.length < 5) continue
    const rawNetid = tokens[0].toLowerCase()
    const state = tokens[1].toUpperCase()
    let protocol: 'tcp' | 'udp' | null = null
    if (rawNetid.startsWith('tcp') && state === 'LISTEN') protocol = 'tcp'
    else if (rawNetid.startsWith('udp') && state === 'UNCONN') protocol = 'udp'
    if (!protocol) continue

    const rawLocal = tokens[4].replace(/%[^:\]]+/g, '')
    const ep = parseColonEndpoint(rawLocal)
    if (!ep) continue
    const address = ep.address === '*' ? '*' : ep.address
    const userMatches = Array.from(line.matchAll(/\("([^"]*)",(?:pid=)?(\d+)/g))
    if (userMatches.length === 0) {
      ports.push({ protocol, address, port: ep.port, state })
      continue
    }
    const seenProc = new Set<string>()
    for (const match of userMatches) {
      const name = match[1].trim() || undefined
      const pid = parseOptionalPid(match[2], true)
      const procKey = `${pid ?? ''}|${name ?? ''}`
      if (seenProc.has(procKey)) continue
      seenProc.add(procKey)
      ports.push({
        protocol,
        address,
        port: ep.port,
        state,
        ...(pid !== undefined ? { pid } : {}),
        ...(name ? { processName: name } : {}),
      })
    }
  }
  return normalizeAndDedupePorts(ports)
}

const decodeLinuxProcIpv4 = (hex: string): string => {
  if (!/^[0-9a-fA-F]{8}$/.test(hex)) return hex
  const b0 = parseInt(hex.slice(6, 8), 16)
  const b1 = parseInt(hex.slice(4, 6), 16)
  const b2 = parseInt(hex.slice(2, 4), 16)
  const b3 = parseInt(hex.slice(0, 2), 16)
  return `${b0}.${b1}.${b2}.${b3}`
}

const decodeLinuxProcIpv6 = (hex: string): string => {
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return hex
  if (/^0{32}$/.test(hex)) return '::'
  const mappedMatch = hex.match(/^0{16}[fF]{4}0{4}([0-9a-fA-F]{8})$/)
  if (mappedMatch) {
    return `::ffff:${decodeLinuxProcIpv4(mappedMatch[1])}`
  }
  const bytes: number[] = []
  for (let word = 0; word < 4; word += 1) {
    const chunk = hex.slice(word * 8, word * 8 + 8)
    bytes.push(
      parseInt(chunk.slice(6, 8), 16),
      parseInt(chunk.slice(4, 6), 16),
      parseInt(chunk.slice(2, 4), 16),
      parseInt(chunk.slice(0, 2), 16),
    )
  }
  const groups: string[] = []
  for (let i = 0; i < 16; i += 2) {
    groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16))
  }
  let bestStart = -1
  let bestLen = 0
  let curStart = -1
  let curLen = 0
  for (let i = 0; i < groups.length; i += 1) {
    if (groups[i] === '0') {
      if (curStart === -1) {
        curStart = i
        curLen = 1
      } else {
        curLen += 1
      }
      if (curLen > bestLen) {
        bestStart = curStart
        bestLen = curLen
      }
    } else {
      curStart = -1
      curLen = 0
    }
  }
  if (bestLen >= 2) {
    const left = groups.slice(0, bestStart).join(':')
    const right = groups.slice(bestStart + bestLen).join(':')
    return `${left}::${right}`
  }
  return groups.join(':')
}

/** Parses Linux `/proc/net/{tcp,tcp6,udp,udp6}` files as fallback when `ss` is unavailable. */
export const parseLinuxProcNetPorts = (
  tcpText: string,
  tcp6Text: string,
  udpText: string,
  udp6Text: string,
  inodeToPid: Record<string, number> = {},
): MonitorPortMetric[] => {
  const ports: MonitorPortMetric[] = []
  const sources: Array<{ text: string; protocol: 'tcp' | 'udp'; isV6: boolean }> = [
    { text: tcpText, protocol: 'tcp', isV6: false },
    { text: tcp6Text, protocol: 'tcp', isV6: true },
    { text: udpText, protocol: 'udp', isV6: false },
    { text: udp6Text, protocol: 'udp', isV6: true },
  ]
  for (const src of sources) {
    if (!src.text) continue
    for (const rawLine of src.text.split(/\r?\n/).slice(1)) {
      const tokens = rawLine.trim().split(/\s+/)
      if (tokens.length < 10) continue
      const stateCode = tokens[3].toUpperCase()
      const localParts = tokens[1].split(':')
      const remoteParts = tokens[2].split(':')
      if (localParts.length !== 2 || remoteParts.length !== 2) continue
      const localPort = parseInt(localParts[1], 16)
      const remotePort = parseInt(remoteParts[1], 16)
      if (!isValidPortNumber(localPort)) continue
      if (src.protocol === 'tcp' && stateCode !== '0A') continue
      if (src.protocol === 'udp' && (stateCode !== '07' || remotePort !== 0)) continue
      const address = src.isV6 ? decodeLinuxProcIpv6(localParts[0]) : decodeLinuxProcIpv4(localParts[0])
      const inode = tokens[9]
      const pid = inode && inodeToPid[inode] !== undefined ? inodeToPid[inode] : undefined
      ports.push({
        protocol: src.protocol,
        address,
        port: localPort,
        state: src.protocol === 'tcp' ? 'LISTEN' : 'UNCONN',
        ...(pid !== undefined ? { pid } : {}),
      })
    }
  }
  return normalizeAndDedupePorts(ports)
}

export interface CollectWindowsPortsOptions {
  execFn: ExecFileFn
  runPs: (script: string, minTimeoutMs?: number) => Promise<string>
  initialized: boolean
  coldTimeoutMs: number
  commandTimeoutMs?: number
}

/** Collects Windows active ports via PowerShell NetTCPIP cmdlets with per-protocol `netstat.exe -ano` fallback. */
export const collectWindowsPorts = async (
  opts: CollectWindowsPortsOptions,
): Promise<{ ports: MonitorPortMetric[] | null; initialized: boolean }> => {
  let psResult: ParsedWindowsPortsResult = { ok: false, tcpOk: false, udpOk: false, ports: [] }
  try {
    const jsonOut = await opts.runPs(WINDOWS_PORTS_SCRIPT, opts.initialized ? undefined : opts.coldTimeoutMs)
    psResult = parseWindowsPortsJson(jsonOut)
    if (psResult.tcpOk && psResult.udpOk && psResult.ports.length > 0) {
      return { ports: psResult.ports, initialized: true }
    }
  } catch {
    // Fall back to netstat.exe -ano below.
  }

  let netstatOut = ''
  let netstatSucceeded = false
  try {
    netstatOut = await opts.execFn(resolveWindowsSystemExe('netstat.exe'), ['-ano'], {
      timeout: opts.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
      windowsHide: true,
    })
    netstatSucceeded = true
  } catch {
    netstatSucceeded = false
  }

  if (!netstatSucceeded) {
    if (psResult.tcpOk || psResult.udpOk) {
      return { ports: psResult.ports, initialized: false }
    }
    return { ports: null, initialized: false }
  }

  const netstatPorts = parseWindowsNetstatPorts(netstatOut)
  const needNetstatTcp = !psResult.tcpOk || psResult.ports.length === 0
  const needNetstatUdp = !psResult.udpOk || psResult.ports.length === 0
  const psKept = psResult.ports.filter((p) => (p.protocol === 'tcp' ? !needNetstatTcp : !needNetstatUdp))
  const netstatNeeded = netstatPorts.filter((p) => (p.protocol === 'tcp' ? needNetstatTcp : needNetstatUdp))

  let enrichedNetstat = netstatNeeded
  const pids = Array.from(
    new Set(netstatNeeded.map((p) => p.pid).filter((pid): pid is number => pid !== undefined && pid >= 0)),
  )
  if (pids.length > 0) {
    try {
      const procJson = await opts.runPs(buildWindowsProcessLookupScript(pids))
      enrichedNetstat = attachProcessInfoToPorts(netstatNeeded, parseWindowsProcessMapJson(procJson))
    } catch {
      // Keep netstat ports with PIDs even if process lookup fails.
    }
  }

  return {
    ports: normalizeAndDedupePorts([...psKept, ...enrichedNetstat]),
    initialized: false,
  }
}

export interface CollectMacPortsOptions {
  tcpOut: string
  udpOut: string
  tcpOk: boolean
  udpOk: boolean
  commandTimeoutMs?: number
}

/** Collects macOS active ports and UTF-8 executable paths; returns `null` if both `netstat` calls failed. */
export const collectMacPorts = async (
  execFn: ExecFileFn,
  opts: CollectMacPortsOptions,
): Promise<MonitorPortMetric[] | null> => {
  if (!opts.tcpOk && !opts.udpOk) return null
  const basePorts = parseMacNetstatPorts(opts.tcpOut, opts.udpOut)
  if (basePorts.length === 0) return []
  const pids = Array.from(
    new Set(basePorts.map((p) => p.pid).filter((pid): pid is number => pid !== undefined && pid > 0)),
  )
  if (pids.length === 0) return basePorts
  const psArgs = pids.length > 100 ? ['-ww', '-axo', 'pid=,comm='] : ['-ww', '-p', pids.join(','), '-o', 'pid=,comm=']
  const psOut = await execFn('ps', psArgs, {
    timeout: opts.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
    env: { ...process.env, LC_CTYPE: 'UTF-8' },
  }).catch(() => '')
  if (!psOut) return basePorts
  return attachProcessInfoToPorts(basePorts, parseMacPsCommMap(psOut))
}

const readFileWithStatus = async (filePath: string): Promise<{ ok: boolean; text: string }> => {
  try {
    return { ok: true, text: await fs.promises.readFile(filePath, 'utf8') }
  } catch {
    return { ok: false, text: '' }
  }
}

/** Collects Linux active ports via `ss -tulnp` or batched `/proc/net/*` fallback; returns `null` if all sources failed. */
export const collectLinuxPorts = async (
  execFn: ExecFileFn,
  tcpText: string,
  tcp6Text: string,
  procEntries: string[],
  commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
): Promise<MonitorPortMetric[] | null> => {
  let basePorts: MonitorPortMetric[] = []
  try {
    const ssOut = await execFn(resolveLinuxSsExe(), ['-tulnp'], { timeout: commandTimeoutMs })
    basePorts = parseLinuxSsPorts(ssOut)
  } catch {
    const [tcpRes, tcp6Res, udpRes, udp6Res] = await Promise.all([
      tcpText ? Promise.resolve({ ok: true, text: tcpText }) : readFileWithStatus('/proc/net/tcp'),
      tcp6Text ? Promise.resolve({ ok: true, text: tcp6Text }) : readFileWithStatus('/proc/net/tcp6'),
      readFileWithStatus('/proc/net/udp'),
      readFileWithStatus('/proc/net/udp6'),
    ])
    if (!tcpRes.ok && !tcp6Res.ok && !udpRes.ok && !udp6Res.ok) {
      return null
    }
    const neededInodes = new Set<string>()
    const collectInodes = (text: string, isTcp: boolean) => {
      for (const rawLine of text.split(/\r?\n/).slice(1)) {
        const tokens = rawLine.trim().split(/\s+/)
        if (tokens.length < 10) continue
        const stateCode = tokens[3].toUpperCase()
        const remoteParts = tokens[2].split(':')
        const remotePort = remoteParts.length === 2 ? parseInt(remoteParts[1], 16) : -1
        if (isTcp ? stateCode === '0A' : stateCode === '07' && remotePort === 0) {
          if (tokens[9] && tokens[9] !== '0') neededInodes.add(tokens[9])
        }
      }
    }
    collectInodes(tcpRes.text, true)
    collectInodes(tcp6Res.text, true)
    collectInodes(udpRes.text, false)
    collectInodes(udp6Res.text, false)

    const inodeToPid: Record<string, number> = {}
    if (neededInodes.size > 0) {
      const pidDirs = procEntries.filter((entry) => /^\d+$/.test(entry))
      const BATCH_SIZE = 32
      for (let i = 0; i < pidDirs.length; i += BATCH_SIZE) {
        if (Object.keys(inodeToPid).length >= neededInodes.size) break
        const batch = pidDirs.slice(i, i + BATCH_SIZE)
        await Promise.all(
          batch.map(async (pidStr) => {
            const fdDir = path.join('/proc', pidStr, 'fd')
            const fds = await fs.promises.readdir(fdDir).catch(() => [] as string[])
            const pidNum = Number(pidStr)
            for (const fd of fds) {
              const target = await fs.promises.readlink(path.join(fdDir, fd)).catch(() => '')
              const match = target.match(/^socket:\[(\d+)\]$/)
              if (match && neededInodes.has(match[1]) && inodeToPid[match[1]] === undefined) {
                inodeToPid[match[1]] = pidNum
              }
            }
          }),
        )
      }
    }
    basePorts = parseLinuxProcNetPorts(tcpRes.text, tcp6Res.text, udpRes.text, udp6Res.text, inodeToPid)
  }

  if (basePorts.length === 0) return []
  const pids = Array.from(
    new Set(basePorts.map((p) => p.pid).filter((pid): pid is number => pid !== undefined && pid > 0)),
  )
  if (pids.length === 0) return basePorts
  const procMap: Record<number, ProcessLookupInfo> = {}
  await Promise.all(
    pids.map(async (pid) => {
      const [exeRaw, commRes, cmdlineRes] = await Promise.all([
        fs.promises.readlink(`/proc/${pid}/exe`).catch(() => ''),
        readFileWithStatus(`/proc/${pid}/comm`),
        readFileWithStatus(`/proc/${pid}/cmdline`),
      ])
      let procPath = exeRaw.replace(/ \(deleted\)$/, '').trim()
      if (!procPath && cmdlineRes.text) {
        const argv0 = cmdlineRes.text.split('\0')[0]?.trim() ?? ''
        if (argv0.startsWith('/')) procPath = argv0
      }
      const name = commRes.text.trim() || (procPath ? path.posix.basename(procPath) : '')
      if (name || procPath) {
        procMap[pid] = {
          ...(name ? { name } : {}),
          ...(procPath ? { path: procPath } : {}),
        }
      }
    }),
  )
  return attachProcessInfoToPorts(basePorts, procMap)
}

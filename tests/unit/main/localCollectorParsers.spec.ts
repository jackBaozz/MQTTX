import os from 'os'
import { expect } from 'chai'
import {
  attachProcessInfoToPorts,
  buildWindowsProcessLookupScript,
  collectInterfaceMaps,
  collectMacPorts,
  collectWindowsDisksFallback,
  collectWindowsPorts,
  computeCpuMetrics,
  computeCpuUsagePercent,
  computeDiskIoRates,
  computeLinuxDiskIoRates,
  computeNetworkRates,
  deriveHostIps,
  isVirtualDisplayAdapter,
  mergeGpuLists,
  mergeMacGpus,
  mergeNetworkWithOsInterfaces,
  normalizePciBusId,
  parseDfPosix,
  parseLinuxDf,
  parseLinuxDrmGpuCard,
  parseLinuxDiskstats,
  parseLinuxFileNr,
  parseLinuxMeminfo,
  parseLinuxNetDev,
  parseLinuxProcNetPorts,
  parseLinuxProcesses,
  parseLinuxSsPorts,
  parseLinuxTcpStates,
  parseMacDisplaysJson,
  tryParseMacDisplays,
  parseMacFileDescriptors,
  parseMacIoregGpuStats,
  parseMacIostat,
  parseMacNetstat,
  parseMacNetstatPorts,
  parseMacProcesses,
  parseMacPsCommMap,
  parseMacSwapUsage,
  parseMacTcpStates,
  parseMacVmStat,
  parseNvidiaSmiCsv,
  parseWindowsDiskAndNetJson,
  parseWindowsNetstatPorts,
  parseWindowsPortsJson,
  parseWindowsProcessMapJson,
  parseWindowsSystemJson,
} from '@/main/monitor/collectors/localCollector'

const makeCpu = (user: number, sys: number, idle: number): os.CpuInfo => ({
  model: 'Apple M4',
  speed: 2400,
  times: { user, nice: 0, sys, idle, irq: 0 },
})

describe('localCollector parsers', () => {
  it('computes CPU overall breakdown and per-core usage from os.cpus snapshots', () => {
    const prev = [makeCpu(100, 50, 850), makeCpu(100, 100, 800)]
    const curr = [makeCpu(120, 60, 920), makeCpu(140, 110, 850)]
    expect(computeCpuUsagePercent(null, curr)).to.equal(0)
    // Core 0: delta 100, idle 70 -> 30%; Core 1: delta 100, idle 50 -> 50%
    const metrics = computeCpuMetrics(prev, curr)
    expect(metrics.model).to.equal('Apple M4')
    expect(metrics.speedMhz).to.equal(2400)
    expect(metrics.usagePercent).to.equal(40)
    expect(metrics.userPercent).to.equal(30)
    expect(metrics.systemPercent).to.equal(10)
    expect(metrics.idlePercent).to.equal(60)
    expect(metrics.perCoreUsagePercent).to.deep.equal([30, 50])
    expect(computeCpuUsagePercent(curr, prev)).to.equal(0)
  })

  it('parses macOS vm_stat extended memory fields and swap usage', () => {
    const arm64VmStat = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                                 200.',
      'Pages active:                               1000.',
      'Pages wired down:                            500.',
      'File-backed pages:                           300.',
      'Pages occupied by compressor:                500.',
    ].join('\n')
    const total = 100_000_000
    const armMem = parseMacVmStat(arm64VmStat, total)
    expect(armMem.usedBytes).to.equal(2000 * 16384)
    expect(armMem.freeBytes).to.equal(200 * 16384)
    expect(armMem.cachedBytes).to.equal(300 * 16384)
    expect(armMem.activeBytes).to.equal(1000 * 16384)
    expect(armMem.wiredBytes).to.equal(500 * 16384)
    expect(armMem.compressedBytes).to.equal(500 * 16384)

    const intelVmStat = [
      'Mach Virtual Memory Statistics: (page size of 4096 bytes)',
      'Pages active:                               1000.',
      'Pages wired down:                            500.',
      'Pages occupied by compressor:                500.',
    ].join('\n')
    expect(parseMacVmStat(intelVmStat, total).usedBytes).to.equal(2000 * 4096)

    const swap = parseMacSwapUsage('total = 12288.00M  used = 3072.00M  free = 9216.00M  (encrypted)')
    expect(swap).to.deep.equal({
      swapTotalBytes: 12288 * 1024 * 1024,
      swapUsedBytes: 3072 * 1024 * 1024,
      swapFreeBytes: 9216 * 1024 * 1024,
      swapUsagePercent: 25,
    })
  })

  it('parses POSIX df -kP and df -kPi (with inodes) and filters macOS utility volumes', () => {
    const dfInodes = [
      'Filesystem     1024-blocks      Used Available Capacity  iused      ifree %iused  Mounted on',
      '/dev/disk3s1s1   482797652  10240000 300000000     4%    200        800    20%   /',
      'devfs                  200       200         0   100%    707          0   100%   /dev',
      '/dev/disk3s6     482797652   2097152 300000000     1%     12   48633200     0%   /System/Volumes/VM',
      '/dev/disk3s5     482797652 150000000 300000000    34%    500        500    50%   /System/Volumes/Data',
      'map auto_home            0         0         0   100%      0          0      -   /System/Volumes/Data/home',
    ].join('\n')
    const disks = parseDfPosix(dfInodes)
    expect(disks.map((d) => d.mount)).to.deep.equal(['/', '/System/Volumes/Data'])
    expect(disks[0].inodesTotal).to.equal(1000)
    expect(disks[0].inodesUsagePercent).to.equal(20)
    expect(disks[1].inodesUsagePercent).to.equal(50)

    const dfBasic = [
      'Filesystem     1024-blocks      Used Available Capacity  Mounted on',
      '/dev/disk3s1s1   1000  250 750     25%    /',
    ].join('\n')
    expect(parseDfPosix(dfBasic)[0].totalBytes).to.equal(1000 * 1024)
  })

  it('parses macOS iostat, netstat (with packets/errors), tcp states, processes, and fd limits', () => {
    const iostatOut = ['              disk0 ', '    KB/t xfrs   MB ', '   43.08 100 10.00 '].join('\n')
    const io1 = parseMacIostat(iostatOut)
    expect(io1).to.deep.equal([{ device: 'disk0', xfrs: 100, totalBytes: 10 * 1024 * 1024 }])
    const rated1 = computeDiskIoRates(io1, {}, 0)
    expect(rated1.metrics[0].iops).to.equal(0)
    const rated2 = computeDiskIoRates(
      [{ device: 'disk0', xfrs: 125, totalBytes: 15 * 1024 * 1024 }],
      rated1.nextCounters,
      5,
    )
    expect(rated2.metrics[0].iops).to.equal(5)
    expect(rated2.metrics[0].totalBytesPerSec).to.equal(1024 * 1024)

    const netstat = [
      'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
      'lo0        16384 <Link#1>                         1000     0     500000     1000     0     500000     0',
      'gif0*      1280  <Link#2>                            0     0          0        0     0          0     0',
      'en0        1500  <Link#4>    aa:bb:cc:dd:ee:ff    1000     2     900000      500     1     300000     0',
    ].join('\n')
    const samples = parseMacNetstat(netstat, { en0: '192.168.1.25' }, { en0: { mac: 'aa:bb:cc:dd:ee:ff' } })
    expect(samples).to.deep.equal([
      {
        name: 'en0',
        ip: '192.168.1.25',
        mac: 'aa:bb:cc:dd:ee:ff',
        rxTotalBytes: 900000,
        txTotalBytes: 300000,
        rxPacketsTotal: 1000,
        txPacketsTotal: 500,
        rxErrorsTotal: 2,
        txErrorsTotal: 1,
      },
    ])

    const tcpOut = [
      'tcp4       0      0  127.0.0.1.80           127.0.0.1.50000        ESTABLISHED',
      'tcp4       0      0  *.1883                 *.*                    LISTEN',
      'tcp6       0      0  *.8083                 *.*                    TIME_WAIT',
      'tcp4       0      0  127.0.0.1.80           127.0.0.1.50001        CLOSE_WAIT',
      'tcp4       0      0  127.0.0.1.80           127.0.0.1.50002        SYN_SENT',
    ].join('\n')
    expect(parseMacTcpStates(tcpOut)).to.deep.equal({
      tcpEstablished: 1,
      tcpListen: 1,
      tcpTimeWait: 1,
      tcpCloseWait: 1,
      tcpSynSent: 1,
      tcpTotal: 5,
    })

    expect(parseMacProcesses('R\nS\nU+\nRs\n\n')).to.deep.equal({ total: 4, running: 2, blocked: 1 })
    expect(parseMacFileDescriptors('1200\n12000\n')).to.deep.equal({
      allocated: 1200,
      maximum: 12000,
      usagePercent: 10,
    })
  })

  it('parses Windows PowerShell UTF-8 JSON with diskIo, swap, processes, queue, and TCP sockets', () => {
    expect(parseWindowsDiskAndNetJson('', {})).to.deep.equal({ disks: [], network: [] })

    const fullJson = `\uFEFF${JSON.stringify({
      disks: { DeviceID: 'C:', FileSystem: 'NTFS', Size: 1000, FreeSpace: 250 },
      diskIo: {
        Name: '0 C:',
        DiskReadBytesPersec: 1024,
        DiskWriteBytesPersec: 2048,
        DiskBytesPersec: 3072,
        DiskTransfersPersec: 15,
      },
      network: {
        Name: '以太网',
        ReceivedBytes: 4000,
        SentBytes: 1500,
        ReceivedUnicastPackets: 40,
        SentUnicastPackets: 15,
        ReceivedPacketErrors: 1,
        OutboundPacketErrors: 0,
      },
      swap: { AllocatedBaseSize: 4096, CurrentUsage: 1024 },
      system: { processes: 150, threads: 1800, queue: 3 },
      sockets: [
        { Name: 'Established', Count: 12 },
        { Name: 'Listen', Count: 6 },
        { Name: 'TimeWait', Count: 4 },
      ],
    })}`

    const parsed = parseWindowsSystemJson(fullJson, { 以太网: '10.0.0.5' })
    expect(parsed.disks).to.deep.equal([
      { mount: 'C:', fsType: 'NTFS', totalBytes: 1000, usedBytes: 750, freeBytes: 250, usagePercent: 75 },
    ])
    expect(parsed.diskIo).to.deep.equal([
      { device: '0 C:', readBytesPerSec: 1024, writeBytesPerSec: 2048, totalBytesPerSec: 3072, iops: 15 },
    ])
    expect(parsed.network[0].rxPacketsTotal).to.equal(40)
    expect(parsed.network[0].rxErrorsTotal).to.equal(1)
    expect(parsed.swap?.swapUsagePercent).to.equal(25)
    expect(parsed.processes).to.deep.equal({ total: 150, threads: 1800 })
    expect(parsed.processorQueueLength).to.equal(3)
    expect(parsed.sockets).to.deep.equal({
      tcpEstablished: 12,
      tcpListen: 6,
      tcpTimeWait: 4,
      tcpCloseWait: 0,
      tcpSynSent: 0,
      tcpTotal: 22,
    })
  })

  it('computes network byte and packet rates and clamps counter wraps to zero', () => {
    const first = computeNetworkRates(
      [{ name: 'en0', rxTotalBytes: 1000, txTotalBytes: 500, rxPacketsTotal: 10, txPacketsTotal: 5 }],
      {},
      0,
    )
    expect(first.metrics[0].rxBytesPerSec).to.equal(0)
    expect(first.metrics[0].rxPacketsPerSec).to.equal(0)

    const second = computeNetworkRates(
      [{ name: 'en0', rxTotalBytes: 6000, txTotalBytes: 200, rxPacketsTotal: 35, txPacketsTotal: 2 }],
      first.nextCounters,
      5,
    )
    expect(second.metrics[0].rxBytesPerSec).to.equal(1000)
    expect(second.metrics[0].txBytesPerSec).to.equal(0)
    expect(second.metrics[0].rxPacketsPerSec).to.equal(5)
    expect(second.metrics[0].txPacketsPerSec).to.equal(0)
  })

  it('parses Windows .NET DriveInfo and NetworkInterface JSON with IPv4/IPv6/MAC/speed/status', () => {
    const winDotNetJson = JSON.stringify({
      disks: [
        { DeviceID: 'C:\\', FileSystem: 'NTFS', Size: 2000, FreeSpace: 500, VolumeLabel: 'System' },
        { DeviceID: 'D:', FileSystem: 'NTFS', Size: 4000, FreeSpace: 3000 },
      ],
      network: [
        {
          Name: '以太网 2',
          Description: 'Intel(R) Ethernet Connection',
          Status: 'Up',
          Speed: 1000000000,
          Mac: 'AA-BB-CC-DD-EE-FF',
          IPv4: ['192.168.10.20', '169.254.1.2'],
          IPv6: ['fe80::1234%12', '2001:db8::20'],
          ReceivedBytes: 12000,
          SentBytes: 8000,
          ReceivedUnicastPackets: 100,
          SentUnicastPackets: 80,
          ReceivedPacketErrors: 0,
          OutboundPacketErrors: 2,
        },
        {
          Name: 'Tunnel',
          Description: 'Virtual Adapter',
          Status: 'Up',
          Speed: 1e16,
          Mac: '00:00:00:00:00:00',
          IPv4: [],
          IPv6: [],
          ReceivedBytes: 0,
          SentBytes: 0,
        },
      ],
      sockets: [
        { Name: 'Established', Count: 8 },
        { Name: 'Listen', Count: 4 },
      ],
      system: { processes: 95, threads: 1120 },
    })

    const parsed = parseWindowsSystemJson(winDotNetJson, {}, {})
    expect(parsed.disks).to.deep.equal([
      { mount: 'C:', fsType: 'NTFS', totalBytes: 2000, usedBytes: 1500, freeBytes: 500, usagePercent: 75 },
      { mount: 'D:', fsType: 'NTFS', totalBytes: 4000, usedBytes: 1000, freeBytes: 3000, usagePercent: 25 },
    ])
    expect(parsed.network).to.have.lengthOf(2)
    expect(parsed.network[0]).to.deep.equal({
      name: '以太网 2',
      ip: '192.168.10.20',
      ipv4s: ['192.168.10.20', '169.254.1.2'],
      ipv6: '2001:db8::20',
      ipv6s: ['2001:db8::20', 'fe80::1234'],
      mac: 'aa:bb:cc:dd:ee:ff',
      description: 'Intel(R) Ethernet Connection',
      speedMbps: 1000,
      operStatus: 'up',
      rxTotalBytes: 12000,
      txTotalBytes: 8000,
      rxPacketsTotal: 100,
      txPacketsTotal: 80,
      rxErrorsTotal: 0,
      txErrorsTotal: 2,
    })
    expect(parsed.network[1].speedMbps).to.equal(undefined)
    expect(parsed.network[1].mac).to.equal(undefined)
    expect(parsed.processes).to.deep.equal({ total: 95, threads: 1120 })
    expect(parsed.sockets?.tcpEstablished).to.equal(8)
    expect(parsed.sockets?.tcpListen).to.equal(4)
  })

  it('probes Windows drive letters via statfs fallback and skips unavailable drives', async () => {
    const fakeStatfs = (async (drivePath: string) => {
      if (drivePath === 'C:\\') return { bsize: 4096, blocks: 1000, bavail: 250 }
      if (drivePath === 'E:\\') return { bsize: 4096, blocks: 2000, bavail: 1500 }
      throw new Error('ENOENT')
    }) as unknown as Parameters<typeof collectWindowsDisksFallback>[0]
    const disks = await collectWindowsDisksFallback(fakeStatfs)
    expect(disks).to.deep.equal([
      {
        mount: 'C:',
        totalBytes: 4096 * 1000,
        usedBytes: 4096 * 750,
        freeBytes: 4096 * 250,
        usagePercent: 75,
      },
      {
        mount: 'E:',
        totalBytes: 4096 * 2000,
        usedBytes: 4096 * 500,
        freeBytes: 4096 * 1500,
        usagePercent: 25,
      },
    ])
  })

  it('merges OS networkInterfaces with counter samples, prefers LAN IPv4 / global IPv6, and filters noise', () => {
    const { metaMap } = collectInterfaceMaps({
      lo0: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8',
        },
      ],
      Ethernet: [
        {
          address: '169.254.1.10',
          netmask: '255.255.0.0',
          family: 'IPv4',
          mac: 'aa:bb:cc:dd:ee:01',
          internal: false,
          cidr: '169.254.1.10/16',
        },
        {
          address: '192.168.1.50',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: 'aa:bb:cc:dd:ee:01',
          internal: false,
          cidr: '192.168.1.50/24',
        },
        {
          address: 'fe80::1%eth0',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: 'aa:bb:cc:dd:ee:01',
          internal: false,
          cidr: 'fe80::1/64',
          scopeid: 2,
        },
        {
          address: '2001:db8::50',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: 'aa:bb:cc:dd:ee:01',
          internal: false,
          cidr: '2001:db8::50/64',
          scopeid: 0,
        },
      ],
      utun7: [
        {
          address: '0.0.1.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '0.0.1.1/8',
        },
      ],
      awdl0: [
        {
          address: 'fe80::abcd',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '86:29:0b:5c:e9:0b',
          internal: false,
          cidr: 'fe80::abcd/64',
          scopeid: 5,
        },
      ],
    })

    // Case-insensitive + MAC match merges metadata onto counter sample and drops idle link-local-only awdl0.
    const merged = mergeNetworkWithOsInterfaces(
      [
        {
          name: 'Intel NIC',
          mac: 'AA-BB-CC-DD-EE-01',
          description: 'Intel Adapter',
          speedMbps: 1000,
          operStatus: 'up',
          rxTotalBytes: 5000,
          txTotalBytes: 2500,
        },
        {
          name: 'awdl0',
          rxTotalBytes: 0,
          txTotalBytes: 0,
        },
      ],
      metaMap,
    )
    expect(merged.map((n) => n.name)).to.deep.equal(['Intel NIC', 'utun7'])
    expect(merged[0].ip).to.equal('192.168.1.50')
    expect(merged[0].ipv4s).to.deep.equal(['192.168.1.50', '169.254.1.10'])
    expect(merged[0].ipv6).to.equal('2001:db8::50')
    expect(merged[0].ipv6s).to.deep.equal(['2001:db8::50', 'fe80::1'])
    expect(merged[0].cidr).to.equal('192.168.1.50/24')
    expect(merged[0].netmask).to.equal('255.255.255.0')

    // When OS counters fail completely, fallback still synthesizes all NICs with IPs/MACs.
    const fallbackOnly = mergeNetworkWithOsInterfaces([], metaMap)
    expect(fallbackOnly.map((n) => n.name)).to.include('Ethernet')
    expect(fallbackOnly.map((n) => n.name)).to.include('utun7')

    const hostIps = deriveHostIps(merged, metaMap)
    expect(hostIps.ip).to.equal('192.168.1.50')
    expect(hostIps.ips).to.deep.equal(['192.168.1.50', '2001:db8::50'])
  })

  it('handles multi-NIC Windows servers and avoids cross-assigning IPs on shared-MAC VLAN/teamed NICs', () => {
    const multiNicWinJson = JSON.stringify({
      disks: [{ DeviceID: 'C:\\', FileSystem: 'NTFS', Size: 5000, FreeSpace: 2000 }],
      network: [
        {
          Name: '以太网',
          Description: 'Intel(R) X550 10G',
          Status: 'Up',
          Speed: 10000000000,
          Mac: '00-1B-21-AA-BB-01',
          Netmask: '255.255.255.0',
          IPv4: ['192.168.1.10', '10.10.1.10'],
          IPv6: ['fe80::10%5', '2001:db8::10'],
          CIDRs: ['192.168.1.10/24', '10.10.1.10/24', '2001:db8::10/64', 'fe80::10%5/64'],
          ReceivedBytes: 90000,
          SentBytes: 45000,
        },
        {
          Name: 'PLC专网',
          Description: 'Realtek PCIe GbE',
          Status: 'Up',
          Speed: 1000000000,
          Mac: '00-E0-4C-11-22-02',
          Netmask: '255.255.0.0',
          IPv4: ['172.16.20.5'],
          IPv6: [],
          CIDRs: ['172.16.20.5/16'],
          ReceivedBytes: 30000,
          SentBytes: 25000,
        },
        {
          Name: '备用网口',
          Description: 'Backup NIC',
          Status: 'Down',
          Speed: 1000000000,
          Mac: '00-E0-4C-11-22-03',
          Netmask: '255.255.255.0',
          IPv4: ['192.168.99.5'],
          IPv6: [],
          CIDRs: ['192.168.99.5/24'],
          ReceivedBytes: 0,
          SentBytes: 0,
        },
      ],
    })
    const parsed = parseWindowsSystemJson(multiNicWinJson, {}, {})
    const merged = mergeNetworkWithOsInterfaces(parsed.network, {})
    expect(merged.map((n) => n.name)).to.deep.equal(['PLC专网', '以太网', '备用网口'])
    const primary = merged.find((n) => n.name === '以太网')!
    expect(primary.ipv4s).to.deep.equal(['192.168.1.10', '10.10.1.10'])
    expect(primary.cidrs).to.deep.equal(['192.168.1.10/24', '10.10.1.10/24', '2001:db8::10/64', 'fe80::10/64'])
    expect(primary.netmask).to.equal('255.255.255.0')
    expect(primary.speedMbps).to.equal(10000)
    expect(primary.operStatus).to.equal('up')
    const hostIps = deriveHostIps(merged, {})
    expect(hostIps.ips).to.deep.equal(['172.16.20.5', '192.168.1.10', '10.10.1.10', '192.168.99.5', '2001:db8::10'])

    // Shared MAC across two VLAN interfaces must NOT cross-assign IPs via MAC fallback.
    const { metaMap: vlanMeta } = collectInterfaceMaps({
      'eth0.10': [
        {
          address: '10.0.10.5',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: 'aa:bb:cc:dd:ee:10',
          internal: false,
          cidr: '10.0.10.5/24',
        },
      ],
      'eth0.20': [
        {
          address: '10.0.20.5',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: 'aa:bb:cc:dd:ee:10',
          internal: false,
          cidr: '10.0.20.5/24',
        },
      ],
    })
    const vlanMerged = mergeNetworkWithOsInterfaces(
      [{ name: 'vswitch-unknown', mac: 'aa:bb:cc:dd:ee:10', rxTotalBytes: 100, txTotalBytes: 100 }],
      vlanMeta,
    )
    const unknownNic = vlanMerged.find((n) => n.name === 'vswitch-unknown')!
    expect(unknownNic.ip).to.equal(undefined)
    expect(vlanMerged.find((n) => n.name === 'eth0.10')?.ip).to.equal('10.0.10.5')
    expect(vlanMerged.find((n) => n.name === 'eth0.20')?.ip).to.equal('10.0.20.5')
  })

  it('parses Linux /proc and df -kPT metrics accurately', () => {
    const meminfo = [
      'MemTotal:       16000000 kB',
      'MemFree:         2000000 kB',
      'MemAvailable:   10000000 kB',
      'Buffers:          500000 kB',
      'Cached:          3000000 kB',
      'SReclaimable:     500000 kB',
      'Active:          4000000 kB',
      'SwapTotal:       2000000 kB',
      'SwapFree:        1500000 kB',
    ].join('\n')
    const mem = parseLinuxMeminfo(meminfo, 0)
    expect(mem.totalBytes).to.equal(16000000 * 1024)
    expect(mem.availableBytes).to.equal(10000000 * 1024)
    expect(mem.usedBytes).to.equal(6000000 * 1024)
    expect(mem.usagePercent).to.equal(37.5)
    expect(mem.swapUsagePercent).to.equal(25)

    const dfOut = [
      'Filesystem     Type     1024-blocks     Used Available Capacity Mounted on',
      '/dev/sda1      ext4        10000000  4000000   6000000      40% /',
      'tmpfs          tmpfs        1000000   100000    900000      10% /dev/shm',
      'overlay        overlay     10000000  4000000   6000000      40% /var/lib/docker/overlay2/abc',
      '/dev/sdb1      xfs         20000000 10000000  10000000      50% /data',
    ].join('\n')
    expect(parseLinuxDf(dfOut).map((d) => `${d.mount}:${d.fsType}:${d.usagePercent}`)).to.deep.equal([
      '/:ext4:40',
      '/data:xfs:50',
    ])

    const diskstats = [
      '   7       0 loop0 100 0 800 0 0 0 0 0 0 0 0 0 0 0',
      '   8       0 sda 100 0 2000 10 50 0 1000 5 0 0 0 0 0 0',
    ].join('\n')
    const io1 = parseLinuxDiskstats(diskstats)
    expect(io1).to.deep.equal([{ device: 'sda', readSectors: 2000, writeSectors: 1000, ios: 150 }])
    const rated1 = computeLinuxDiskIoRates(io1, {}, 0)
    const rated2 = computeLinuxDiskIoRates(
      [{ device: 'sda', readSectors: 2020, writeSectors: 1010, ios: 160 }],
      rated1.nextCounters,
      2,
    )
    expect(rated2.metrics[0].readBytesPerSec).to.equal(5120)
    expect(rated2.metrics[0].writeBytesPerSec).to.equal(2560)
    expect(rated2.metrics[0].totalBytesPerSec).to.equal(7680)
    expect(rated2.metrics[0].iops).to.equal(5)

    const netDev = [
      'Inter-|   Receive                                                |  Transmit',
      ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
      '    lo:   1000      10    0    0    0     0          0         0     1000      10    0    0    0     0       0          0',
      '  eth0: 500000     400    1    0    0     0          0         0   250000     200    2    0    0     0       0          0',
    ].join('\n')
    const netSamples = parseLinuxNetDev(
      netDev,
      { eth0: '10.0.0.8' },
      { eth0: { mac: 'aa:bb:cc:dd:ee:02', speedMbps: 1000, operStatus: 'up' } },
    )
    expect(netSamples).to.have.lengthOf(1)
    expect(netSamples[0]).to.deep.equal({
      name: 'eth0',
      ip: '10.0.0.8',
      mac: 'aa:bb:cc:dd:ee:02',
      speedMbps: 1000,
      operStatus: 'up',
      rxTotalBytes: 500000,
      txTotalBytes: 250000,
      rxPacketsTotal: 400,
      txPacketsTotal: 200,
      rxErrorsTotal: 1,
      txErrorsTotal: 2,
    })

    const tcp4 = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:075B 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 100 1',
      '   1: 0100007F:075B 0100007F:9999 01 00000000:00000000 00:00000000 00000000     0        0 101 1',
    ].join('\n')
    const tcp6 = [
      '  sl  local_address rem_address   st',
      '   0: 00000000000000000000000000000000:1F93 00000000000000000000000000000000:0000 06',
    ].join('\n')
    expect(parseLinuxTcpStates(tcp4, tcp6)).to.deep.equal({
      tcpEstablished: 1,
      tcpListen: 1,
      tcpTimeWait: 1,
      tcpCloseWait: 0,
      tcpSynSent: 0,
      tcpTotal: 3,
    })
    expect(parseLinuxFileNr('1200\t0\t12000\n')).to.deep.equal({
      allocated: 1200,
      maximum: 12000,
      usagePercent: 10,
    })
    expect(parseLinuxProcesses('procs_running 3\nprocs_blocked 1\n', 180)).to.deep.equal({
      total: 180,
      running: 3,
      blocked: 1,
    })
  })

  it('parses multi-GPU nvidia-smi CSV including [N/A] / [Not Supported] fields and MiB conversion', () => {
    const csv = [
      'NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver.',
      '1, GPU-1111, 00000000:81:00.0, NVIDIA A100-SXM4-80GB, 535.129.03, 82, 45, 81920, 40960, 40960, 68, 250.5, 400.0, [N/A], 1410, 1593',
      '0, GPU-0000, 00000000:01:00.0, NVIDIA GeForce RTX 4090, 535.129.03, 35, 20, 24564, 6141, 18423, 52, 120.2, [Not Supported], 42, 2520, 10501',
      'broken,line',
    ].join('\n')
    const gpus = parseNvidiaSmiCsv(csv)
    expect(gpus).to.have.lengthOf(2)
    expect(gpus[0].index).to.equal(0)
    expect(gpus[0].name).to.equal('NVIDIA GeForce RTX 4090')
    expect(gpus[0].vendor).to.equal('NVIDIA')
    expect(gpus[0].usagePercent).to.equal(35)
    expect(gpus[0].memoryTotalBytes).to.equal(24564 * 1024 * 1024)
    expect(gpus[0].memoryUsedBytes).to.equal(6141 * 1024 * 1024)
    expect(gpus[0].memoryUsagePercent).to.equal(25)
    expect(gpus[0].powerLimitW).to.equal(undefined)
    expect(gpus[0].fanSpeedPercent).to.equal(42)
    expect(gpus[0].clockGraphicsMhz).to.equal(2520)
    expect(gpus[0].clockMemoryMhz).to.equal(10501)

    expect(gpus[1].index).to.equal(1)
    expect(gpus[1].name).to.equal('NVIDIA A100-SXM4-80GB')
    expect(gpus[1].fanSpeedPercent).to.equal(undefined)
    expect(gpus[1].powerDrawW).to.equal(250.5)
    expect(gpus[1].powerLimitW).to.equal(400)
    expect(gpus[1].memoryUsagePercent).to.equal(50)
  })

  it('parses Linux AMD /sys/class/drm GPUs, filters BMC adapters, and deduplicates PCI bus IDs', () => {
    expect(normalizePciBusId('00000000:01:00.0')).to.equal('0:01:00.0')
    expect(normalizePciBusId('0000:01:00.0')).to.equal('0:01:00.0')

    expect(
      parseLinuxDrmGpuCard(
        {
          cardName: 'card0',
          vendorId: '0x1a03',
          uevent: 'DRIVER=ast\nPCI_SLOT_NAME=0000:05:00.0\n',
        },
        0,
      ),
    ).to.equal(null)

    const amdCard = parseLinuxDrmGpuCard(
      {
        cardName: 'card1',
        vendorId: '0x1002',
        deviceId: '0x740c',
        productName: 'AMD Instinct MI250',
        uevent: 'DRIVER=amdgpu\nPCI_SLOT_NAME=0000:03:00.0\n',
        gpuBusyPercent: '74',
        vramTotalBytes: '68719476736',
        vramUsedBytes: '17179869184',
        tempMillidegC: '61500',
        powerMicrowatts: '215400000',
        powerCapMicrowatts: '500000000',
        pwm: '128',
        pwmMax: '255',
      },
      0,
    )
    expect(amdCard).to.deep.include({
      index: 0,
      name: 'AMD Instinct MI250',
      vendor: 'AMD',
      pciBusId: '0000:03:00.0',
      usagePercent: 74,
      memoryTotalBytes: 68719476736,
      memoryUsedBytes: 17179869184,
      memoryUsagePercent: 25,
      temperatureC: 61.5,
      powerDrawW: 215.4,
      powerLimitW: 500,
    })
    expect(amdCard?.fanSpeedPercent).to.be.closeTo(50.2, 0.2)

    const nvidiaDup = {
      index: 0,
      name: 'NVIDIA A100',
      vendor: 'NVIDIA',
      pciBusId: '00000000:01:00.0',
      usagePercent: 50,
    }
    const drmDup = {
      index: 1,
      name: 'NVIDIA nouveau',
      vendor: 'NVIDIA',
      pciBusId: '0000:01:00.0',
    }
    const merged = mergeGpuLists([nvidiaDup], [drmDup, amdCard!], { skipSecondaryNvidia: true })
    expect(merged).to.have.lengthOf(2)
    expect(merged.map((g) => `${g.index}:${g.vendor}`)).to.deep.equal(['0:NVIDIA', '1:AMD'])
  })

  it('parses Windows multi-GPU WMI/perf JSON, skips virtual adapters, and merges without duplicating NVIDIA', () => {
    expect(isVirtualDisplayAdapter('Microsoft Basic Display Adapter')).to.equal(true)
    expect(isVirtualDisplayAdapter('VMware SVGA 3D')).to.equal(true)
    expect(isVirtualDisplayAdapter('ASPEED Graphics Family')).to.equal(true)
    expect(isVirtualDisplayAdapter('Intel(R) Arc(TM) A770 Graphics')).to.equal(false)

    const singleWinJson = JSON.stringify({
      gpus: [
        { Name: 'Microsoft Basic Display Adapter', Vendor: 'Microsoft', AdapterRAM: 0 },
        {
          Name: 'Intel(R) Arc(TM) A770 Graphics',
          Vendor: 'Intel Corporation',
          DriverVersion: '31.0.101.5186',
          AdapterRAM: 17179869184,
        },
      ],
      gpuPerf: [{ Luid: '0x00000000_0x00012345', Utilization: 48.5, DedicatedUsed: 4294967296 }],
    })
    const singleParsed = parseWindowsSystemJson(singleWinJson, {})
    expect(singleParsed.gpus).to.have.lengthOf(1)
    expect(singleParsed.gpus[0].vendor).to.equal('Intel')
    expect(singleParsed.gpus[0].usagePercent).to.equal(48.5)
    expect(singleParsed.gpus[0].memoryUsedBytes).to.equal(4294967296)
    expect(singleParsed.gpus[0].memoryUsagePercent).to.equal(25)

    // Mixed NVIDIA + Intel with WDDM perf rows must NOT misattribute NVIDIA's perf row onto Intel.
    const mixedWinJson = JSON.stringify({
      gpus: [
        { Name: 'Microsoft Basic Display Adapter', Vendor: 'Microsoft', AdapterRAM: 0 },
        { Name: 'NVIDIA GeForce RTX 4090', Vendor: 'NVIDIA', DriverVersion: '31.0.15.5123', AdapterRAM: 25769803776 },
        {
          Name: 'Intel(R) Arc(TM) A770 Graphics',
          Vendor: 'Intel Corporation',
          DriverVersion: '31.0.101.5186',
          AdapterRAM: 17179869184,
        },
      ],
      gpuPerf: [
        { Luid: '0x00000000_0x00012345', Utilization: 91, DedicatedUsed: 12884901888 },
        { Luid: '0x00000000_0x00067890', Utilization: 12, DedicatedUsed: 1073741824 },
      ],
    })
    const parsed = parseWindowsSystemJson(mixedWinJson, {})
    expect(parsed.gpus).to.have.lengthOf(2)
    expect(parsed.gpus[0].vendor).to.equal('NVIDIA')
    expect(parsed.gpus[0].memoryTotalBytes).to.equal(25769803776)
    expect(parsed.gpus[1].vendor).to.equal('Intel')
    expect(parsed.gpus[1].usagePercent).to.equal(undefined)
    expect(parsed.gpus[1].memoryUsedBytes).to.equal(undefined)

    const smi = [{ index: 0, name: 'NVIDIA GeForce RTX 4090', vendor: 'NVIDIA', usagePercent: 72 }]
    const merged = mergeGpuLists(smi, parsed.gpus, { skipSecondaryNvidia: true })
    expect(merged).to.have.lengthOf(2)
    expect(merged.map((g) => `${g.index}:${g.vendor}:${g.usagePercent ?? 'na'}`)).to.deep.equal([
      '0:NVIDIA:72',
      '1:Intel:na',
    ])
  })

  it('parses macOS system_profiler and ioreg GPU stats for single and multi-GPU Macs', () => {
    const displaysJson = JSON.stringify({
      SPDisplaysDataType: [
        { _name: 'Apple M4', sppci_model: 'Apple M4', spdisplays_vendor: 'sppci_vendor_Apple' },
        {
          _name: 'Radeon Pro',
          sppci_model: 'AMD Radeon Pro W6800X',
          spdisplays_vendor: 'sppci_vendor_amd',
          spdisplays_vram: '32 GB',
        },
      ],
    })
    const staticGpus = parseMacDisplaysJson(displaysJson)
    expect(staticGpus).to.deep.equal([
      { index: 0, name: 'Apple M4', vendor: 'Apple' },
      { index: 1, name: 'AMD Radeon Pro W6800X', vendor: 'AMD', memoryTotalBytes: 32 * 1024 * 1024 * 1024 },
    ])

    const ioregText = [
      '+-o AGXAcceleratorG16G  <class AGXAcceleratorG16G>',
      '  "model" = "Apple M4"',
      '  "PerformanceStatistics" = {"Device Utilization %"=18,"In use system memory"=1073741824}',
      '+-o AMDRadeonX6000  <class AMDRadeonX6000>',
      '  "model" = "AMD Radeon Pro W6800X"',
      '  "PerformanceStatistics" = {"GPU Activity(%)"=65,"vramUsedBytes"=8589934592,"Temperature(C)"=59,"Fan Speed(%)"=40}',
    ].join('\n')
    const liveStats = parseMacIoregGpuStats(ioregText)
    const merged = mergeMacGpus(staticGpus, liveStats)
    expect(merged[0]).to.deep.include({
      index: 0,
      name: 'Apple M4',
      vendor: 'Apple',
      usagePercent: 18,
      memoryUsedBytes: 1073741824,
    })
    expect(merged[1]).to.deep.include({
      index: 1,
      name: 'AMD Radeon Pro W6800X',
      vendor: 'AMD',
      usagePercent: 65,
      memoryUsedBytes: 8589934592,
      memoryUsagePercent: 25,
      temperatureC: 59,
      fanSpeedPercent: 40,
    })
  })

  it('parses Windows netstat -ano ports and process lookup JSON (English & localized)', () => {
    const netstatOut = [
      '活动连接',
      '',
      '  协议   本地地址               外部地址               状态           PID',
      '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       904',
      '  TCP    0.0.0.0:1883           0.0.0.0:0              LISTENING       4120',
      '  TCP    10.0.0.5:50000         10.0.0.8:1883          ESTABLISHED     4120',
      '  TCP    127.0.0.1:8080         127.0.0.1:50001        TIME_WAIT       0',
      '  TCP    [::]:1883              [::]:0                 LISTENING       4120',
      '  TCP    [fe80::1%12]:445       [::]:0                 LISTENING       4',
      '  UDP    0.0.0.0:53             *:*                                    1200',
      '  UDP    [::]:53                *:*                                    1200',
    ].join('\r\n')
    const basePorts = parseWindowsNetstatPorts(netstatOut)
    expect(basePorts).to.deep.equal([
      { protocol: 'udp', address: '::', port: 53, state: 'UNCONN', pid: 1200 },
      { protocol: 'udp', address: '0.0.0.0', port: 53, state: 'UNCONN', pid: 1200 },
      { protocol: 'tcp', address: '0.0.0.0', port: 135, state: 'LISTEN', pid: 904 },
      { protocol: 'tcp', address: 'fe80::1', port: 445, state: 'LISTEN', pid: 4 },
      { protocol: 'tcp', address: '::', port: 1883, state: 'LISTEN', pid: 4120 },
      { protocol: 'tcp', address: '0.0.0.0', port: 1883, state: 'LISTEN', pid: 4120 },
    ])

    const script = buildWindowsProcessLookupScript([4120, 4, 4120, -1])
    expect(script).to.include('4120=$true')
    expect(script).to.include('4=$true')
    expect(script).to.not.include('-1=$true')
    expect(script).to.include('Win32_Process')

    const procMap = parseWindowsProcessMapJson(
      `\uFEFF${JSON.stringify({
        '4': { name: 'System', path: '' },
        '904': { name: 'svchost.exe', path: 'C:\\Windows\\System32\\svchost.exe' },
        '1200': { name: '', path: 'C:\\服务\\dns.exe' },
        '4120': { name: 'node.exe', path: 'C:\\Program Files\\nodejs\\node.exe' },
      })}`,
    )
    expect(parseWindowsProcessMapJson('{invalid')).to.deep.equal({})

    const enriched = attachProcessInfoToPorts(basePorts, procMap)
    expect(enriched.find((p) => p.port === 445)).to.deep.include({ pid: 4, processName: 'System' })
    expect(enriched.find((p) => p.port === 445)?.processPath).to.equal(undefined)
    expect(enriched.find((p) => p.port === 53 && p.address === '0.0.0.0')).to.deep.include({
      processName: 'dns.exe',
      processPath: 'C:\\服务\\dns.exe',
    })
    expect(enriched.find((p) => p.port === 1883 && p.address === '0.0.0.0')).to.deep.include({
      processName: 'node.exe',
      processPath: 'C:\\Program Files\\nodejs\\node.exe',
    })
  })

  it('parses macOS netstat -anv TCP states, ports (Sequoia & legacy headers), and ps -ww paths', () => {
    const sequoiaTcp = [
      'Active Internet connections (including servers)',
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat    pid   epid state',
      'tcp4       0      0  127.0.0.1.58481        *.*                    LISTEN                 0            0  131072  131072  62926      0 00000',
      'tcp46      0      0  *.1883                 *.*                    LISTEN                 0            0  131072  131072    465      0 00100',
      'tcp4       0      0  127.0.0.1.80           127.0.0.1.50000        ESTABLISHED            0            0  131072  131072    465      0 00100',
      'tcp6       0      0  ::1.8083               *.*                    LISTEN                 0            0  131072  131072    475      0 00100',
    ].join('\n')
    const sequoiaUdp = [
      'Active Internet connections (including servers)',
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat    pid   epid state',
      'udp4       0      0  *.5353                 *.*                                           0          408  786896    9216    130      0 00180',
      'udp4       0      0  192.168.1.5.63427      175.6.157.110.3478                            0          576 4194304 4194304   1114      0 00182',
      'udp4       0      0  *.*                    *.*                                           0            0  786896    9216   9130      0 00080',
    ].join('\n')
    expect(parseMacTcpStates(sequoiaTcp)).to.deep.equal({
      tcpEstablished: 1,
      tcpListen: 3,
      tcpTimeWait: 0,
      tcpCloseWait: 0,
      tcpSynSent: 0,
      tcpTotal: 4,
    })
    const macPorts = parseMacNetstatPorts(sequoiaTcp, sequoiaUdp)
    expect(macPorts).to.deep.equal([
      { protocol: 'tcp', address: '*', port: 1883, state: 'LISTEN', pid: 465 },
      { protocol: 'udp', address: '0.0.0.0', port: 5353, state: 'UNCONN', pid: 130 },
      { protocol: 'tcp', address: '::1', port: 8083, state: 'LISTEN', pid: 475 },
      { protocol: 'tcp', address: '127.0.0.1', port: 58481, state: 'LISTEN', pid: 62926 },
    ])

    const legacyTcp = [
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)     rhiwat shiwat    pid   epid',
      'tcp4       0      0  *.7000                 *.*                    LISTEN      131072 131072    475      0',
      'tcp4       0      0  *.7000                 *.*                    LISTEN      131072 131072    475      0',
    ].join('\n')
    expect(parseMacNetstatPorts(legacyTcp, '')).to.deep.equal([
      { protocol: 'tcp', address: '0.0.0.0', port: 7000, state: 'LISTEN', pid: 475 },
    ])

    const psOut = [
      '  465 /usr/libexec/rapportd',
      '  475 /Applications/My App.app/Contents/MacOS/My App',
      '  130 syslogd',
    ].join('\n')
    const psMap = parseMacPsCommMap(psOut)
    expect(psMap).to.deep.equal({
      465: { name: 'rapportd', path: '/usr/libexec/rapportd' },
      475: { name: 'My App', path: '/Applications/My App.app/Contents/MacOS/My App' },
      130: { name: 'syslogd' },
    })
    const enriched = attachProcessInfoToPorts(macPorts, psMap)
    expect(enriched[0]).to.deep.include({ processName: 'rapportd', processPath: '/usr/libexec/rapportd' })
    expect(enriched[1]).to.deep.include({ processName: 'syslogd' })
    expect(enriched[2]).to.deep.include({
      processName: 'My App',
      processPath: '/Applications/My App.app/Contents/MacOS/My App',
    })
  })

  it('parses Windows PowerShell ports JSON and localized netstat listening states', async () => {
    expect(parseWindowsPortsJson('')).to.deep.equal({ ok: false, tcpOk: false, udpOk: false, ports: [] })
    expect(parseWindowsPortsJson('{bad')).to.deep.equal({ ok: false, tcpOk: false, udpOk: false, ports: [] })

    const single = parseWindowsPortsJson(
      `\uFEFF${JSON.stringify({
        ok: true,
        ports: { protocol: 'tcp', address: 'fe80::1%12', port: 445, state: 'LISTEN', pid: 4 },
        procs: { '4': { name: 'System', path: '' } },
      })}`,
    )
    expect(single).to.deep.equal({
      ok: true,
      tcpOk: true,
      udpOk: true,
      ports: [{ protocol: 'tcp', address: 'fe80::1', port: 445, state: 'LISTEN', pid: 4, processName: 'System' }],
    })

    const partial = parseWindowsPortsJson(
      JSON.stringify({
        ok: false,
        tcpOk: false,
        udpOk: true,
        ports: [{ protocol: 'udp', address: '0.0.0.0', port: 53, state: 'UNCONN', pid: null }],
        procs: {},
      }),
    )
    expect(partial.ok).to.equal(false)
    expect(partial.tcpOk).to.equal(false)
    expect(partial.udpOk).to.equal(true)
    expect(partial.ports[0].pid).to.equal(undefined)

    const mergedWin = await collectWindowsPorts({
      initialized: false,
      coldTimeoutMs: 12000,
      runPs: async (script) => {
        if (script.includes('Get-NetTCPConnection')) {
          return JSON.stringify({
            ok: false,
            tcpOk: false,
            udpOk: true,
            ports: [{ protocol: 'udp', address: '0.0.0.0', port: 53, state: 'UNCONN', pid: 1200 }],
            procs: { '1200': { name: 'dns.exe', path: 'C:\\Windows\\dns.exe' } },
          })
        }
        return JSON.stringify({ '4120': { name: 'node.exe', path: 'C:\\Program Files\\nodejs\\node.exe' } })
      },
      execFn: async () =>
        ['  TCP    0.0.0.0:1883    0.0.0.0:0    LISTENING    4120', '  UDP    0.0.0.0:53    *:*    9999'].join('\r\n'),
    })
    expect(mergedWin.initialized).to.equal(false)
    expect(mergedWin.ports).to.deep.equal([
      {
        protocol: 'udp',
        address: '0.0.0.0',
        port: 53,
        state: 'UNCONN',
        pid: 1200,
        processName: 'dns.exe',
        processPath: 'C:\\Windows\\dns.exe',
      },
      {
        protocol: 'tcp',
        address: '0.0.0.0',
        port: 1883,
        state: 'LISTEN',
        pid: 4120,
        processName: 'node.exe',
        processPath: 'C:\\Program Files\\nodejs\\node.exe',
      },
    ])

    const failedWin = await collectWindowsPorts({
      initialized: false,
      coldTimeoutMs: 12000,
      runPs: async () => {
        throw new Error('ps failed')
      },
      execFn: async () => {
        throw new Error('netstat failed')
      },
    })
    expect(failedWin).to.deep.equal({ ports: null, initialized: false })

    const failedMac = await collectMacPorts(
      async () => {
        throw new Error('ps failed')
      },
      { tcpOut: '', udpOut: '', tcpOk: false, udpOk: false },
    )
    expect(failedMac).to.equal(null)

    const multi = parseWindowsPortsJson(
      JSON.stringify({
        ok: true,
        ports: [
          { protocol: 'tcp', address: '0.0.0.0', port: 1883, state: 'LISTEN', pid: 4120 },
          { protocol: 'udp', address: '::', port: 53, state: 'UNCONN', pid: 1200 },
        ],
        procs: {
          '1200': { name: '', path: 'C:\\服务\\dns.exe' },
          '4120': { name: 'node.exe', path: 'C:\\Program Files\\nodejs\\node.exe' },
        },
      }),
    )
    expect(multi.ok).to.equal(true)
    expect(multi.tcpOk).to.equal(true)
    expect(multi.udpOk).to.equal(true)
    expect(multi.ports).to.deep.equal([
      {
        protocol: 'udp',
        address: '::',
        port: 53,
        state: 'UNCONN',
        pid: 1200,
        processName: 'dns.exe',
        processPath: 'C:\\服务\\dns.exe',
      },
      {
        protocol: 'tcp',
        address: '0.0.0.0',
        port: 1883,
        state: 'LISTEN',
        pid: 4120,
        processName: 'node.exe',
        processPath: 'C:\\Program Files\\nodejs\\node.exe',
      },
    ])

    const localizedNetstat = [
      'Aktive Verbindungen',
      '  TCP    0.0.0.0:8080           0.0.0.0:0              ABHÖREN         3333',
      '  TCP    10.0.0.5:50000         10.0.0.8:443           HERGESTELLT     3333',
      '  TCP    127.0.0.1:9000         0.0.0.0:0              TIME_WAIT       0',
    ].join('\r\n')
    expect(parseWindowsNetstatPorts(localizedNetstat)).to.deep.equal([
      { protocol: 'tcp', address: '0.0.0.0', port: 8080, state: 'LISTEN', pid: 3333 },
    ])
  })

  it('parses Linux ss -tulnp and /proc/net fallback ports', () => {
    const ssOut = [
      'Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
      'tcp   LISTEN 0      128    0.0.0.0:22          0.0.0.0:*',
      'tcp   LISTEN 0      511    *:80                *:*               users:(("nginx",pid=101,fd=6),("nginx",pid=102,fd=6))',
      'tcp   LISTEN 0      128    0.0.0.0:2222        0.0.0.0:*         users:(("sshd",1052,3))',
      'tcp   LISTEN 0      128    127.0.0.1:9090      0.0.0.0:*         users:(("My  App",pid=707,fd=4))',
      'tcp   ESTAB  0      0      10.0.0.2:443        10.0.0.9:51234    users:(("nginx",pid=101,fd=9))',
      'udp   UNCONN 0      0      127.0.0.53%lo:53    0.0.0.0:*         users:(("systemd-resolve",pid=55,fd=12))',
    ].join('\n')
    expect(parseLinuxSsPorts(ssOut)).to.deep.equal([
      { protocol: 'tcp', address: '0.0.0.0', port: 22, state: 'LISTEN' },
      { protocol: 'udp', address: '127.0.0.53', port: 53, state: 'UNCONN', pid: 55, processName: 'systemd-resolve' },
      { protocol: 'tcp', address: '*', port: 80, state: 'LISTEN', pid: 101, processName: 'nginx' },
      { protocol: 'tcp', address: '*', port: 80, state: 'LISTEN', pid: 102, processName: 'nginx' },
      { protocol: 'tcp', address: '0.0.0.0', port: 2222, state: 'LISTEN', pid: 1052, processName: 'sshd' },
      { protocol: 'tcp', address: '127.0.0.1', port: 9090, state: 'LISTEN', pid: 707, processName: 'My  App' },
    ])

    const procTcp = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 00000000:075B 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1',
      '   1: 0100007F:0050 0100007F:C350 01 00000000:00000000 00:00000000 00000000     0        0 12346 1',
    ].join('\n')
    const procTcp6 = [
      '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 22345 1',
    ].join('\n')
    const procUdp = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 32345 1',
      '   1: 0500A8C0:D431 08080808:0035 07 00000000:00000000 00:00000000 00000000     0        0 32346 1',
    ].join('\n')
    expect(
      parseLinuxProcNetPorts(procTcp, procTcp6, procUdp, '', {
        '12345': 888,
        '22345': 999,
        '32345': 777,
      }),
    ).to.deep.equal([
      { protocol: 'udp', address: '127.0.0.1', port: 53, state: 'UNCONN', pid: 777 },
      { protocol: 'tcp', address: '::', port: 443, state: 'LISTEN', pid: 999 },
      { protocol: 'tcp', address: '0.0.0.0', port: 1883, state: 'LISTEN', pid: 888 },
    ])
  })
})

it('distinguishes a failed macOS display query from a successful empty snapshot', () => {
  expect(tryParseMacDisplays('')).to.equal(null)
  expect(tryParseMacDisplays('{')).to.equal(null)
  expect(tryParseMacDisplays('{}')).to.equal(null)
  expect(tryParseMacDisplays('{"SPDisplaysDataType":[]}')).to.deep.equal([])
})

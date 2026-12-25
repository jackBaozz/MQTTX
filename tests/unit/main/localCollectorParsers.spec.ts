import os from 'os'
import { expect } from 'chai'
import {
  computeCpuMetrics,
  computeCpuUsagePercent,
  computeDiskIoRates,
  computeNetworkRates,
  parseDfPosix,
  parseMacFileDescriptors,
  parseMacIostat,
  parseMacNetstat,
  parseMacProcesses,
  parseMacSwapUsage,
  parseMacTcpStates,
  parseMacVmStat,
  parseWindowsDiskAndNetJson,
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
})

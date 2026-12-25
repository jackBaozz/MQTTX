import { expect } from 'chai'
import { mapPrometheusToMetrics, parsePrometheusText } from '@/utils/prometheusParser'

const WINDOWS_SAMPLE_T1 = `
# HELP windows_cpu_time_total Time that processor spent in different modes
# TYPE windows_cpu_time_total counter
windows_cs_hostname{hostname="WIN-SRV-01"} 1
windows_os_info{product="Windows Server 2022 \\"Standard\\"",version="10.0.20348"} 1
windows_system_system_up_time 1700000000
windows_cpu_time_total{core="0,0",mode="idle"} 100
windows_cpu_time_total{core="0,0",mode="system"} 20
windows_cpu_time_total{core="0,1",mode="idle"} 100
windows_cpu_time_total{core="0,1",mode="user"} 30
windows_cs_physical_memory_bytes 1.7179869184e+10
windows_os_physical_memory_free_bytes 8.589934592e+09
windows_logical_disk_size_bytes{volume="C:"} 100000000000
windows_logical_disk_free_bytes{volume="C:"} 40000000000
windows_logical_disk_size_bytes{volume="_Total"} 200000000000
windows_logical_disk_free_bytes{volume="_Total"} 80000000000
windows_logical_disk_size_bytes{volume="HarddiskVolume1"} 500000000
windows_logical_disk_free_bytes{volume="HarddiskVolume1"} 100000000
windows_net_bytes_received_total{nic="Ethernet0"} 10000
windows_net_bytes_sent_total{nic="Ethernet0"} 5000
windows_ignored_nan NaN
windows_ignored_inf +Inf
windows_ignored_ninf -Inf
`

const WINDOWS_SAMPLE_T2 = `
windows_cs_hostname{hostname="WIN-SRV-01"} 1
windows_system_system_up_time 1700000000
windows_cpu_time_total{core="0,0",mode="idle"} 105
windows_cpu_time_total{core="0,0",mode="system"} 25
windows_cpu_time_total{core="0,1",mode="idle"} 105
windows_cpu_time_total{core="0,1",mode="user"} 35
windows_cs_physical_memory_bytes 1.7179869184e+10
windows_os_physical_memory_free_bytes 8.589934592e+09
windows_net_bytes_received_total{nic="Ethernet0"} 20000
windows_net_bytes_sent_total{nic="Ethernet0"} 2000
`

const NODE_EXPORTER_T1 = `
node_uname_info{nodename="linux-edge-01",sysname="Linux",release="6.6.0",machine="x86_64"} 1
node_boot_time_seconds 1700000100
node_cpu_seconds_total{cpu="0",mode="idle"} 800
node_cpu_seconds_total{cpu="0",mode="user"} 200
node_memory_MemTotal_bytes 8000
node_memory_MemAvailable_bytes 2000
node_filesystem_size_bytes{mountpoint="/",fstype="ext4"} 100000
node_filesystem_avail_bytes{mountpoint="/",fstype="ext4"} 75000
node_filesystem_size_bytes{mountpoint="/tmp",fstype="tmpfs"} 50000
node_filesystem_avail_bytes{mountpoint="/tmp",fstype="tmpfs"} 40000
node_filesystem_size_bytes{mountpoint="/var/lib/docker",fstype="overlay"} 50000
node_filesystem_avail_bytes{mountpoint="/var/lib/docker",fstype="overlay"} 40000
node_network_receive_bytes_total{device="lo"} 99999
node_network_transmit_bytes_total{device="lo"} 99999
node_network_receive_bytes_total{device="eth0"} 5000
node_network_transmit_bytes_total{device="eth0"} 1000
`

const NODE_EXPORTER_T2 = `
node_uname_info{nodename="linux-edge-01",sysname="Linux",release="6.6.0",machine="x86_64"} 1
node_boot_time_seconds 1700000100
node_cpu_seconds_total{cpu="0",mode="idle"} 806
node_cpu_seconds_total{cpu="0",mode="user"} 204
node_memory_MemTotal_bytes 8000
node_memory_MemAvailable_bytes 2000
node_network_receive_bytes_total{device="eth0"} 15000
node_network_transmit_bytes_total{device="eth0"} 6000
`

describe('prometheusParser', () => {
  it('parses comments, escaped label values, scientific notation, and skips NaN/Inf', () => {
    const samples = parsePrometheusText(WINDOWS_SAMPLE_T1)
    const osInfo = samples.find((s) => s.name === 'windows_os_info')
    expect(osInfo?.labels.product).to.equal('Windows Server 2022 "Standard"')
    const mem = samples.find((s) => s.name === 'windows_cs_physical_memory_bytes')
    expect(mem?.value).to.equal(17179869184)
    expect(samples.find((s) => s.name === 'windows_ignored_nan')).to.equal(undefined)
    expect(samples.find((s) => s.name === 'windows_ignored_inf')).to.equal(undefined)
    expect(samples.find((s) => s.name === 'windows_ignored_ninf')).to.equal(undefined)
  })

  it('maps windows_exporter samples with zero initial rates, delta CPU/net, excluded disks, and wrap protection', () => {
    const s1 = parsePrometheusText(WINDOWS_SAMPLE_T1)
    const t1 = mapPrometheusToMetrics(s1, { nodeId: 'win-node', nowMs: 1700000100_000 })
    expect(t1.payload.platform).to.equal('win32')
    expect(t1.payload.hostname).to.equal('WIN-SRV-01')
    expect(t1.payload.uptimeSec).to.equal(100)
    expect(t1.payload.cpu).to.deep.equal({ usagePercent: 0, cores: 2 })
    expect(t1.payload.memory?.usagePercent).to.equal(50)
    expect(t1.payload.disks?.map((d) => d.mount)).to.deep.equal(['C:'])
    expect(t1.payload.disks?.[0].usagePercent).to.equal(60)
    expect(t1.payload.network?.[0]).to.deep.equal({
      name: 'Ethernet0',
      rxBytesPerSec: 0,
      txBytesPerSec: 0,
      rxTotalBytes: 10000,
      txTotalBytes: 5000,
    })

    const s2 = parsePrometheusText(WINDOWS_SAMPLE_T2)
    const t2 = mapPrometheusToMetrics(s2, {
      nodeId: 'win-node',
      nowMs: 1700000105_000,
      baseline: t1.nextBaseline,
    })
    // deltaTotal = 20, deltaIdle = 10 -> 50%
    expect(t2.payload.cpu?.usagePercent).to.equal(50)
    // rx delta = 10000 / 5s = 2000; tx wrapped (2000 < 5000) -> 0
    expect(t2.payload.network?.[0].rxBytesPerSec).to.equal(2000)
    expect(t2.payload.network?.[0].txBytesPerSec).to.equal(0)
  })

  it('maps node_exporter samples, excludes virtual FS and lo, and honors metric toggles', () => {
    const t1 = mapPrometheusToMetrics(parsePrometheusText(NODE_EXPORTER_T1), {
      nodeId: 'linux-node',
      nowMs: 1700000200_000,
    })
    expect(t1.payload.platform).to.equal('linux')
    expect(t1.payload.hostname).to.equal('linux-edge-01')
    expect(t1.payload.arch).to.equal('x86_64')
    expect(t1.payload.osVersion).to.equal('Linux 6.6.0')
    expect(t1.payload.uptimeSec).to.equal(100)
    expect(t1.payload.memory?.usagePercent).to.equal(75)
    expect(t1.payload.disks?.map((d) => d.mount)).to.deep.equal(['/'])
    expect(t1.payload.network?.map((n) => n.name)).to.deep.equal(['eth0'])

    const t2 = mapPrometheusToMetrics(parsePrometheusText(NODE_EXPORTER_T2), {
      nodeId: 'linux-node',
      nowMs: 1700000205_000,
      baseline: t1.nextBaseline,
      toggles: { cpu: true, memory: false, disks: false, network: true },
    })
    // deltaTotal = 10, deltaIdle = 6 -> 40%
    expect(t2.payload.cpu?.usagePercent).to.equal(40)
    expect(t2.payload.memory).to.equal(undefined)
    expect(t2.payload.disks).to.equal(undefined)
    expect(t2.payload.network?.[0].rxBytesPerSec).to.equal(2000)
    expect(t2.payload.network?.[0].txBytesPerSec).to.equal(1000)
  })
})

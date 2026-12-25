import http from 'http'
import https from 'https'
import { MonitorMetricsPayload, ProducerMetricToggles } from '@/utils/monitorProtocol'
import { PrometheusBaseline, mapPrometheusToMetrics, parsePrometheusText } from '@/utils/prometheusParser'

const SCRAPE_TIMEOUT_MS = 5000
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

export const fetchPrometheusText = (scrapeUrl: string, timeoutMs = SCRAPE_TIMEOUT_MS): Promise<string> =>
  new Promise((resolve, reject) => {
    let parsed: URL
    try {
      parsed = new URL(scrapeUrl)
    } catch {
      return reject(new Error(`Invalid scrape URL: ${scrapeUrl}`))
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return reject(new Error(`Unsupported URL protocol: ${parsed.protocol}`))
    }

    const transport = parsed.protocol === 'https:' ? https : http
    let settled = false
    const done = (err?: Error, body?: string) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(body ?? '')
    }

    const req = transport.get(
      parsed,
      {
        timeout: timeoutMs,
        headers: {
          Accept: 'text/plain; version=0.0.4, */*;q=0.8',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0
        if (statusCode < 200 || statusCode >= 300) {
          res.resume()
          return done(new Error(`HTTP ${statusCode} from ${parsed.origin}${parsed.pathname}`))
        }
        const chunks: Buffer[] = []
        let totalBytes = 0
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length
          if (totalBytes > MAX_RESPONSE_BYTES) {
            req.destroy()
            return done(new Error(`Prometheus response exceeded ${MAX_RESPONSE_BYTES} bytes`))
          }
          chunks.push(chunk)
        })
        res.on('end', () => done(undefined, Buffer.concat(chunks).toString('utf8')))
        res.on('error', (err) => done(err))
      },
    )

    req.on('timeout', () => {
      req.destroy()
      done(new Error(`Request timed out after ${timeoutMs}ms`))
    })
    req.on('error', (err) => done(err))
  })

export interface PrometheusCollectOptions {
  scrapeUrl: string
  nodeId: string
  intervalSec?: number
  toggles?: ProducerMetricToggles
}

/** Scrapes a remote windows_exporter / node_exporter HTTP endpoint and normalizes metrics. */
export class PrometheusCollector {
  private baseline?: PrometheusBaseline

  public async collect(options: PrometheusCollectOptions): Promise<MonitorMetricsPayload> {
    const text = await fetchPrometheusText(options.scrapeUrl)
    const samples = parsePrometheusText(text)
    if (samples.length === 0) {
      throw new Error('No valid Prometheus metrics found in response')
    }
    const { payload, nextBaseline } = mapPrometheusToMetrics(samples, {
      nodeId: options.nodeId,
      nowMs: Date.now(),
      intervalSec: options.intervalSec,
      baseline: this.baseline,
      toggles: options.toggles,
    })
    this.baseline = nextBaseline
    return payload
  }
}

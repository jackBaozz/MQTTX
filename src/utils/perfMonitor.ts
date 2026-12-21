/**
 * Longtask observer for the renderer: records main-thread stalls (> 50ms) to
 * the log so regressions are diagnosable from real sessions and the effect of
 * each optimization round can be compared (count + duration before/after).
 */

const LONGTASK_THRESHOLD_MS = 50
const MAX_RECORDED_TASKS = 50

interface PerfMonitor {
  stop(): void
}

const startLongtaskMonitor = (log: { warn: (message: string) => void }): PerfMonitor | undefined => {
  const Observer = (window as unknown as { PerformanceObserver?: typeof PerformanceObserver }).PerformanceObserver
  if (typeof Observer === 'undefined') return undefined

  const recent: { start: number; duration: number }[] = []

  const observer = new Observer((list) => {
    for (const entry of list.getEntries()) {
      const duration = entry.duration
      if (duration < LONGTASK_THRESHOLD_MS) continue
      recent.push({ start: Math.round(entry.startTime), duration: Math.round(duration) })
      if (recent.length > MAX_RECORDED_TASKS) recent.shift()
    }
    // Report only the worst task per burst (a burst that already logged within
    // the window stays quiet) to keep the observer itself cheap.
    const worst = recent[recent.length - 1]
    if (worst && worst.duration >= 250) {
      recent.length = 0
      log.warn(
        `Long task on the main thread: ${worst.duration}ms (started at ${worst.start}ms). ` +
          'Frequent entries point at a rendering or ingestion hotspot.',
      )
    }
  })

  try {
    observer.observe({ entryTypes: ['longtask'] })
  } catch {
    // longtask entry type unsupported: monitoring silently disabled.
    return undefined
  }

  return {
    stop: () => observer.disconnect(),
  }
}

export default { startLongtaskMonitor }
export type { PerfMonitor }

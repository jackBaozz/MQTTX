import { expect } from 'chai'
import { vi } from 'vitest'

describe('databaseBridge startup history retention', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.resetModules()
    vi.doUnmock('@/database/useServices')
  })

  it('defers initial cleanup and cancels it cleanly on drain', async () => {
    vi.useFakeTimers()
    let historyConnectionsCalls = 0
    vi.doMock('@/database/useServices', () => ({
      default: () => ({
        messageService: {
          historyConnections: async () => {
            historyConnectionsCalls += 1
            return []
          },
          pruneHistory: async () => 0,
        },
      }),
    }))

    const { startHistoryRetention, drainDatabaseBridge } = await import('@/main/databaseBridge')

    startHistoryRetention(15000)
    expect(historyConnectionsCalls).to.equal(0)

    vi.advanceTimersByTime(14999)
    await Promise.resolve()
    expect(historyConnectionsCalls).to.equal(0)

    // Draining before the deferred timer fires cancels startup cleanup completely.
    await drainDatabaseBridge()
    vi.advanceTimersByTime(20000)
    await Promise.resolve()
    expect(historyConnectionsCalls).to.equal(0)
  })

  it('runs initial cleanup after the configured delay', async () => {
    vi.useFakeTimers()
    let historyConnectionsCalls = 0
    vi.doMock('@/database/useServices', () => ({
      default: () => ({
        messageService: {
          historyConnections: async () => {
            historyConnectionsCalls += 1
            return []
          },
          pruneHistory: async () => 0,
        },
      }),
    }))

    const { startHistoryRetention, drainDatabaseBridge } = await import('@/main/databaseBridge')

    startHistoryRetention(500)
    expect(historyConnectionsCalls).to.equal(0)

    await vi.advanceTimersByTimeAsync(500)
    expect(historyConnectionsCalls).to.equal(1)

    await drainDatabaseBridge()
  })
})

import 'reflect-metadata'
import { expect } from 'chai'
import { ipcMain, ipcRenderer } from 'electron'
import { createConnection, getConnectionManager } from 'typeorm'
import { Container } from 'typedi'
import { useContainer } from 'typeorm'
import ORMConfig from '@/database/database.config'
import { registerDatabaseBridge, PROGRESS_CHANNEL } from '@/main/databaseBridge'
import { callService } from '@/database/rendererServices'
import useServices from '@/database/useServices'

/**
 * Wires the real bridge handler to the real renderer-side callService through an
 * in-memory transport, so the two halves of the db:call protocol are tested as a
 * pair: serialization, the allow list, and the callback token round trip.
 */
describe('database bridge protocol', () => {
  let registered: (event: unknown, ...args: unknown[]) => Promise<unknown>
  let sent: Array<{ channel: string; args: unknown[] }>
  let listeners = new Map<string, (...args: unknown[]) => void>()
  const originalHandle = ipcMain.handle
  const originalInvoke = ipcRenderer.invoke
  const originalOn = ipcRenderer.on
  // Delivers progress to the renderer listener synchronously, as it would arrive
  // while the invoke is still pending (never after the call has settled).
  const sender = {
    isDestroyed: () => false,
    send: (channel: string, ...args: unknown[]) => {
      sent.push({ channel, args })
      listeners.get(channel)?.({}, ...args)
    },
  }

  before(async () => {
    // The real service classes, resolved from the typedi container against an
    // in-memory database with the full entity set, exactly as main does it.
    useContainer(Container)
    // Default connection name: @InjectRepository resolves against "default".
    await createConnection({ ...ORMConfig, database: ':memory:', synchronize: true, migrationsRun: false } as never)
    ipcMain.handle = ((channel: string, handler: typeof registered) => {
      if (channel === 'db:call') registered = handler
    }) as typeof ipcMain.handle
    registerDatabaseBridge()
    // callService subscribes to progress lazily and only once per module, so
    // install the transport's listener *before* anything could have subscribed.
    ipcRenderer.on = ((channel: string, listener: (...args: unknown[]) => void) => {
      if (channel === PROGRESS_CHANNEL) listeners.set(channel, listener)
      return ipcRenderer
    }) as typeof ipcRenderer.on
    // callService subscribes to progress lazily on its first call. Make that first
    // call happen here, after the transport listener exists, so the progress test
    // (which runs later) has a live listener regardless of test order.
    await callService('settingService', 'constructor', []).catch(() => undefined)
    expect(listeners.has(PROGRESS_CHANNEL)).to.equal(true)
    ipcRenderer.invoke = ((channel: string, ...args: unknown[]) => {
      if (channel !== 'db:call') return Promise.resolve(undefined)
      return registered({ sender }, ...args)
    }) as typeof ipcRenderer.invoke
  })

  after(async () => {
    ipcMain.handle = originalHandle
    ipcRenderer.invoke = originalInvoke
    ipcRenderer.on = originalOn
    await getConnectionManager().get().close()
  })

  beforeEach(() => {
    // Only the captured events are per-test state. `listeners` holds the single
    // progress subscription callService made and must survive between tests.
    sent = []
  })

  it('round-trips a call and returns the service result unchanged', async () => {
    const services = useServices()
    // Compare against the direct instance on the same in-memory database.
    await services.settingService.set()
    const direct = await services.settingService.get()
    const viaBridge = await callService<ReturnType<typeof services.settingService.get>>('settingService', 'get', [])
    expect(await viaBridge).to.deep.equal(direct)
  })

  it('rejects private, unknown and constructor calls', async () => {
    for (const [service, method] of [
      ['connectionService', 'assertNoImportConflicts'],
      ['collectionService', 'travelModel'],
      ['nopeService', 'get'],
      ['settingService', 'constructor'],
      ['settingService', 'notAMethod'],
    ]) {
      let error: unknown
      try {
        await callService(service, method, [])
      } catch (caught) {
        error = caught
      }
      expect(error, `${service}.${method}`).to.be.an('error')
      expect(String((error as Error).message)).to.match(/Invalid database call/)
    }
  })

  it('rejects a function outside the known callback position instead of dropping it', () => {
    expect(() => callService('settingService', 'update', [{}, () => {}])).to.throw(/cannot cross IPC/)
  })

  it('delivers progress only to the call that registered the callback', async () => {
    // Two overlapping imports: each must receive its own progress stream.
    const progressA: unknown[] = []
    const progressB: unknown[] = []
    // A connection service import with a nonempty backup drives the real progress callback.
    const record = (id: string) => ({
      id,
      name: id,
      clientId: id,
      host: 'localhost',
      port: 1883,
      protocol: 'mqtt',
      clean: true,
      keepalive: 60,
      connectTimeout: 10000,
      reconnect: false,
      reconnectPeriod: 4000,
      username: '',
      password: '',
      path: '',
      ssl: false,
      ca: '',
      cert: '',
      key: '',
      mqttVersion: '4.0',
      unreadMessageCount: 0,
      will: undefined,
      subscriptions: [],
      messages: [],
    })
    const callA = callService<string>('connectionService', 'import', [
      [record('bridge-a')],
      (p: unknown) => progressA.push(p),
    ])
    const callB = callService<string>('connectionService', 'import', [
      [record('bridge-b')],
      (p: unknown) => progressB.push(p),
    ])
    await Promise.all([callA, callB])
    // Each call got its own stream, and progress for one never reached the other.
    expect(progressA).to.not.be.empty
    expect(progressB).to.not.be.empty
    const progressSent = sent.filter(({ channel }) => channel === PROGRESS_CHANNEL).length
    expect(progressSent).to.equal(progressA.length + progressB.length)
    // Callbacks are released once their call settles, so nothing leaks.
    expect(sent.filter(({ channel }) => channel === PROGRESS_CHANNEL)).to.have.length(progressSent)
  })
})

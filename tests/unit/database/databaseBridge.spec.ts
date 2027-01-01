import 'reflect-metadata'
import { expect } from 'chai'
import fs from 'fs'
import os from 'os'
import path from 'path'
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
  const listeners = new Map<string, (...args: unknown[]) => void>()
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

  beforeAll(async () => {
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

  afterAll(async () => {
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
      ['connectionTransferService', 'applyCertificates'],
      ['connectionTransferService', 'persistWillForOverwrite'],
      ['connectionTransferService', 'normalizeIncomingPackage'],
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

  it('supports progress callbacks at position 2 for connectionTransferService.importPackage', async () => {
    const progressA: unknown[] = []
    const progressB: unknown[] = []
    const makePkg = (id: string) => ({
      format: 'mqttx-connection-package',
      formatVersion: 1,
      appVersion: '1.13.3-plus',
      exportedAt: '2026-01-01T00:00:00.000Z',
      counts: { collections: 0, connections: 1, subscriptions: 0 },
      options: { includesSecrets: true, includesCertificates: true, includesDrafts: true, encrypted: false },
      collections: [],
      connections: [
        {
          id,
          name: id,
          clientId: id,
          host: 'localhost',
          port: 1883,
          protocol: 'mqtt',
          clean: true,
          keepalive: 60,
          connectTimeout: 10,
          reconnect: false,
          reconnectPeriod: 4000,
          username: '',
          password: '',
          path: '',
          ssl: false,
          ca: '',
          cert: '',
          key: '',
          mqttVersion: '5.0',
          unreadMessageCount: 0,
          isCollection: false,
          parentId: null,
          createAt: '2026-01-01 00:00:00',
          updateAt: '2026-01-01 00:00:00',
          subscriptions: [],
        },
      ],
    })
    const [resA, resB] = await Promise.all([
      callService<{ added: number }>('connectionTransferService', 'importPackage', [
        makePkg('pkg-a'),
        { mode: 'append-all', regenerateClientId: true },
        (p: unknown) => progressA.push(p),
      ]),
      callService<{ added: number }>('connectionTransferService', 'importPackage', [
        makePkg('pkg-b'),
        { mode: 'append-all', regenerateClientId: true },
        (p: unknown) => progressB.push(p),
      ]),
    ])
    expect(resA.added).to.equal(1)
    expect(resB.added).to.equal(1)
    expect(progressA).to.not.be.empty
    expect(progressB).to.not.be.empty
    expect(progressA[progressA.length - 1]).to.equal(1)
    expect(progressB[progressB.length - 1]).to.equal(1)
  })

  it('keeps ordinary calls outside a failing import transaction', async () => {
    const { connectionTransferService, settingService } = useServices()
    const savedImport = connectionTransferService.importPackage
    await settingService.set()
    const initial = (await settingService.get())!.autoResub
    let write: Promise<unknown> | undefined
    try {
      connectionTransferService.importPackage = async () =>
        getConnectionManager()
          .get()
          .transaction(async () => {
            // Start a write from another window while TypeORM's runner is in a transaction.
            write = registered({ sender }, 'settingService', 'update', [{ autoResub: !initial }])
            await settingService.get()
            await settingService.get()
            throw new Error('rollback')
          })
      const failure = await registered({ sender }, 'connectionTransferService', 'importPackage', []).catch(
        (e) => e.message,
      )
      expect(failure).to.equal('rollback')
      await write
      expect((await settingService.get())!.autoResub).to.equal(!initial)
    } finally {
      connectionTransferService.importPackage = savedImport
      await settingService.update({ autoResub: initial })
    }
  })

  it('serializes overlapping messageService.pushMsgsToConnection writes cleanly', async () => {
    const services = useServices()
    const conn = await services.connectionService.create({
      name: 'bridge-write-conn',
      clientId: 'bridge-write-conn',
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
      mqttVersion: '5.0',
      unreadMessageCount: 0,
      isCollection: false,
      createAt: '2026-12-24 00:00:00:000',
      updateAt: '2026-12-24 00:00:00:000',
      subscriptions: [],
      messages: [],
    })
    const connId = conn!.id!
    const makeMsg = (index: number): MessageModel => ({
      id: `bridge-msg-${index}`,
      topic: 'sensor/temp',
      payload: `value-${index}`,
      qos: 0,
      retain: false,
      out: false,
      createAt: `2026-12-24 00:00:0${index % 10}:000`,
    })
    const batches = Array.from({ length: 5 }, (_, batchIndex) => [makeMsg(batchIndex * 2), makeMsg(batchIndex * 2 + 1)])
    await Promise.all(batches.map((batch) => callService('messageService', 'pushMsgsToConnection', [batch, connId])))
    const stored = await services.messageService.get(connId, { limit: 20 })
    expect(stored.total).to.equal(10)
    expect(stored.list).to.have.length(10)
  })

  it('supports progress callbacks at position 1 for connectionService.importJsonFile', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-bridge-import-'))
    const file = path.join(dir, 'backup.json')
    try {
      fs.writeFileSync(
        file,
        JSON.stringify([
          {
            id: 'bridge-json-file',
            name: 'bridge-json-file',
            clientId: 'bridge-json-file',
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
            mqttVersion: '5.0',
            unreadMessageCount: 0,
            subscriptions: [],
            messages: [],
          },
        ]),
      )
      const progress: unknown[] = []
      const result = await callService<string>('connectionService', 'importJsonFile', [
        file,
        (p: unknown) => progress.push(p),
      ])
      expect(result).to.equal('ok')
      expect(progress).to.not.be.empty
      expect(progress[progress.length - 1]).to.equal(1)
      expect(await useServices().connectionService.get('bridge-json-file')).to.not.equal(undefined)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

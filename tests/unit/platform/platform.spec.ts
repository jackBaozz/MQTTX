import { expect } from 'chai'
import { gzipSync } from 'fflate'
import { initPlatformStore, platformStore } from '@/platform/store'
import { openFileDialog, saveFileDialog } from '@/platform/dialog'
import { createTauriMqttClient, TauriMqttClient } from '@/platform/mqtt'
import type { TauriEvent, TauriGlobal } from '@/platform/tauri'
import { gunzipIfCompressed } from '@/utils/gzip'
import sandbox from '@/utils/sandbox'

interface MockTauriHarness {
  tauri: TauriGlobal
  invoked: Array<{ cmd: string; args?: Record<string, unknown> }>
  listeners: Map<string, Array<(event: TauriEvent<unknown>) => void>>
  emit(eventName: string, payload: unknown): void
  setInvokeHandler(fn: (cmd: string, args?: Record<string, unknown>) => unknown): void
}

const createMockTauri = (): MockTauriHarness => {
  const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = []
  const listeners = new Map<string, Array<(event: TauriEvent<unknown>) => void>>()
  let handler: (cmd: string, args?: Record<string, unknown>) => unknown = () => undefined

  const tauri: TauriGlobal = {
    core: {
      invoke: async <T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        invoked.push({ cmd, args })
        return (await handler(cmd, args)) as T
      },
    },
    event: {
      listen: async <T = unknown>(eventName: string, cb: (event: TauriEvent<T>) => void) => {
        const list = listeners.get(eventName) ?? []
        list.push(cb as (event: TauriEvent<unknown>) => void)
        listeners.set(eventName, list)
        return () => {
          const current = listeners.get(eventName)
          if (!current) return
          listeners.set(
            eventName,
            current.filter((item) => item !== cb),
          )
        }
      },
    },
  }

  return {
    tauri,
    invoked,
    listeners,
    emit(eventName: string, payload: unknown) {
      const list = listeners.get(eventName) ?? []
      for (const cb of list.slice()) {
        cb({ event: eventName, payload })
      }
    },
    setInvokeHandler(fn) {
      handler = fn
    },
  }
}

describe('platform bridge', () => {
  const globalAny = globalThis as unknown as { window?: { __TAURI__?: TauriGlobal }; localStorage?: Storage }
  const originalWindow = globalAny.window
  const originalLocalStorage = globalAny.localStorage

  afterEach(() => {
    globalAny.window = originalWindow
    globalAny.localStorage = originalLocalStorage
  })

  describe('platformStore', () => {
    it('supports dot-notation reads/writes, snapshot cloning, and fallback values', async () => {
      globalAny.window = undefined
      await initPlatformStore({
        settings: {
          lowGraphicsPreference: 'auto',
          nested: { count: 3 },
        },
      })

      expect(platformStore.get('settings.lowGraphicsPreference')).to.equal('auto')
      expect(platformStore.get('settings.missing', 'fallback')).to.equal('fallback')
      expect(platformStore.store).to.deep.equal({
        settings: {
          lowGraphicsPreference: 'auto',
          nested: { count: 3 },
        },
      })

      platformStore.set('settings.lowGraphicsPreference', 'on')
      platformStore.set('settings.extra.enabled', true)
      expect(platformStore.get('settings.lowGraphicsPreference')).to.equal('on')
      expect(platformStore.get('settings.extra.enabled')).to.equal(true)
    })

    it('falls back to localStorage outside Tauri and persists via store_set inside Tauri', async () => {
      const storage = new Map<string, string>()
      globalAny.window = undefined
      globalAny.localStorage = {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v)
        },
        removeItem: (k: string) => {
          storage.delete(k)
        },
        clear: () => storage.clear(),
        key: (index: number) => Array.from(storage.keys())[index] ?? null,
        get length() {
          return storage.size
        },
      } as Storage

      await initPlatformStore()
      platformStore.set('settings.theme', 'dark')
      expect(JSON.parse(storage.get('mqttx_platform_store') || '{}')).to.deep.equal({
        settings: { theme: 'dark' },
      })

      const mock = createMockTauri()
      globalAny.window = { __TAURI__: mock.tauri }
      mock.setInvokeHandler((cmd) => {
        if (cmd === 'app_get_bootstrap') {
          return {
            sharedData: {},
            store: { settings: { logLevel: 'debug' } },
            platform: 'darwin',
            arch: 'arm64',
            version: '1.13.3',
            osDark: true,
            lowGraphicsMode: false,
            lowGraphicsDetected: false,
          }
        }
        return undefined
      })

      await initPlatformStore()
      expect(platformStore.get('settings.logLevel')).to.equal('debug')
      platformStore.set('settings.logLevel', 'warn')
      await Promise.resolve()
      expect(
        mock.invoked.some((entry) => entry.cmd === 'store_set' && entry.args?.key === 'settings.logLevel'),
      ).to.equal(true)
    })
  })

  describe('gunzipIfCompressed', () => {
    it('passes uncompressed buffers through and decompresses gzip payloads', () => {
      const plain = Buffer.from('hello mqttx', 'utf8')
      expect(gunzipIfCompressed(plain).toString('utf8')).to.equal('hello mqttx')

      const compressed = Buffer.from(gzipSync(plain))
      expect(compressed[0]).to.equal(0x1f)
      expect(compressed[1]).to.equal(0x8b)
      expect(gunzipIfCompressed(compressed).toString('utf8')).to.equal('hello mqttx')
    })

    it('throws an Error on corrupt gzip input', () => {
      const corrupt = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef])
      expect(() => gunzipIfCompressed(corrupt)).to.throw(Error)
    })
  })

  describe('sandbox.executeScript', () => {
    it('handles plaintext, JSON, hoisted functions, isolation, and non-primitive rejection', () => {
      expect(sandbox.executeScript('execute(v => v.toUpperCase())', 'Plaintext', 'hello', 'received')).to.equal('HELLO')
      expect(
        JSON.parse(
          sandbox.executeScript(
            'execute((v, dir, idx) => JSON.stringify({ v, dir, idx }))',
            'JSON',
            '{"a":1}',
            'publish',
            2,
          ),
        ),
      ).to.deep.equal({ v: { a: 1 }, dir: 'publish', idx: 2 })
      expect(
        sandbox.executeScript("execute(f)\nfunction f(v) { return v + '!' }", 'Plaintext', 'a', 'publish'),
      ).to.equal('a!')
      expect(
        sandbox.executeScript(
          'execute(() => [typeof window, typeof document, typeof process, typeof require, typeof fetch].join(","))',
          'Plaintext',
          '',
          'publish',
        ),
      ).to.equal('undefined,undefined,undefined,undefined,undefined')
      expect(() => sandbox.executeScript('({ a: 1 })', 'Plaintext', '', 'publish')).to.throw()
      expect(() => sandbox.executeScript('async function x() {}\nx()', 'Plaintext', '', 'publish')).to.throw()
      expect(() => sandbox.executeScript('Promise.resolve(1)', 'Plaintext', '', 'publish')).to.throw()
    })
  })

  describe('TauriMqttClient', () => {
    it('shares one global listener per event name, routes by connectionId, and supports publish/subscribe/end', async () => {
      const mock = createMockTauri()
      globalAny.window = { __TAURI__: mock.tauri }

      mock.setInvokeHandler((cmd) => {
        if (cmd === 'mqtt_subscribe') {
          return [{ topic: 'sensors/temp', qos: 1 }]
        }
        return undefined
      })

      const clientA = await createTauriMqttClient('conn-a', {
        url: 'mqtt://localhost:1883',
        options: { protocolVersion: 5, reconnectPeriod: 0 },
      })
      const clientB = await createTauriMqttClient('conn-b', {
        url: 'mqtt://localhost:1883',
        options: { protocolVersion: 5, reconnectPeriod: 0 },
      })

      expect(mock.listeners.get('mqtt:message')).to.have.length(1)
      expect(mock.listeners.get('mqtt:connect')).to.have.length(1)

      const receivedA: string[] = []
      const receivedB: string[] = []
      clientA.on('message', (topic: string, payload: Buffer) => {
        receivedA.push(`${topic}:${payload.toString('utf8')}`)
      })
      clientB.on('message', (topic: string, payload: Buffer) => {
        receivedB.push(`${topic}:${payload.toString('utf8')}`)
      })

      mock.emit('mqtt:connect', { connectionId: 'conn-a', connack: { sessionPresent: false } })
      expect(clientA.connected).to.equal(true)
      expect(clientB.connected).to.equal(false)

      mock.emit('mqtt:message', {
        connectionId: 'conn-a',
        topic: 'sensors/temp',
        payloadBase64: Buffer.from('22.5', 'utf8').toString('base64'),
        packet: { qos: 1, retain: false },
      })
      expect(receivedA).to.deep.equal(['sensors/temp:22.5'])
      expect(receivedB).to.deep.equal([])

      await new Promise<void>((resolve, reject) => {
        clientA.publish(
          'sensors/cmd',
          Buffer.from('ping', 'utf8'),
          { qos: 1, retain: false, properties: { correlationData: Buffer.from([0x00, 0xfe, 0xff]) } },
          (err) => {
            if (err) reject(err)
            else resolve()
          },
        )
      })
      const pubCall = mock.invoked.find((item) => item.cmd === 'mqtt_publish')
      expect(pubCall?.args?.connectionId).to.equal('conn-a')
      expect((pubCall?.args?.req as Record<string, unknown>)?.isBinary).to.equal(true)
      expect((pubCall?.args?.req as Record<string, unknown>)?.payloadBase64).to.equal(
        Buffer.from('ping', 'utf8').toString('base64'),
      )
      expect((pubCall?.args?.req as Record<string, unknown>)?.properties).to.deep.equal({
        correlationData: { $base64: Buffer.from([0x00, 0xfe, 0xff]).toString('base64') },
      })

      const granted = await new Promise<unknown>((resolve, reject) => {
        clientA.subscribe('sensors/temp', { qos: 1 }, (err, res) => {
          if (err) reject(err)
          else resolve(res)
        })
      })
      expect(granted).to.deep.equal([{ topic: 'sensors/temp', qos: 1 }])

      await new Promise<void>((resolve) => {
        clientA.end(false, () => resolve())
      })
      expect(clientA.connected).to.equal(false)
      mock.emit('mqtt:message', {
        connectionId: 'conn-a',
        topic: 'sensors/temp',
        payloadBase64: Buffer.from('after-end', 'utf8').toString('base64'),
      })
      expect(receivedA).to.have.length(1)

      // Closing clientB cleanly removes it from routing as well.
      expect(clientB).to.be.instanceOf(TauriMqttClient)
      mock.emit('mqtt:close', { connectionId: 'conn-b' })
      mock.emit('mqtt:message', {
        connectionId: 'conn-b',
        topic: 'sensors/temp',
        payloadBase64: Buffer.from('after-close', 'utf8').toString('base64'),
      })
      expect(receivedB).to.have.length(0)
    })
  })

  describe('dialog wrappers', () => {
    it('unwraps Tauri { canceled, filePaths/filePath } responses', async () => {
      const mock = createMockTauri()
      globalAny.window = { __TAURI__: mock.tauri }

      mock.setInvokeHandler((cmd, args) => {
        if (cmd === 'dialog_open_file') {
          const opts = args?.options as { multiple?: boolean; canceled?: boolean } | undefined
          if (opts?.multiple) {
            return { canceled: false, filePaths: ['/a.json', '/b.json'] }
          }
          return { canceled: false, filePaths: ['/only.pem'] }
        }
        if (cmd === 'dialog_save_file') {
          return { canceled: false, filePath: '/out.json' }
        }
        return undefined
      })

      expect(await openFileDialog()).to.equal('/only.pem')
      expect(await openFileDialog({ multiple: true })).to.deep.equal(['/a.json', '/b.json'])
      expect(await saveFileDialog()).to.equal('/out.json')

      mock.setInvokeHandler((cmd) => {
        if (cmd === 'dialog_open_file') return { canceled: true, filePaths: ['/ignored'] }
        if (cmd === 'dialog_save_file') return { canceled: true, filePath: null }
        return undefined
      })

      expect(await openFileDialog()).to.equal(null)
      expect(await saveFileDialog()).to.equal(null)
    })
  })
})

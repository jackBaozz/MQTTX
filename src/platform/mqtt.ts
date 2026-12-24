import { invoke, isTauri, listen, type TauriGlobal, type TauriUnlistenFn } from './tauri'

type EventHandler = (...args: any[]) => void

export interface TauriMqttClientOptions {
  protocol?: string
  protocolVersion?: number
  resubscribe?: boolean
  reconnectPeriod?: number
  clientId?: string
  properties?: Record<string, unknown>
  [key: string]: unknown
}

export interface TauriMqttPublishOptions {
  qos?: 0 | 1 | 2
  retain?: boolean
  dup?: boolean
  properties?: Record<string, unknown>
  [key: string]: unknown
}

export interface TauriMqttSubscribeOptions {
  qos?: 0 | 1 | 2
  nl?: boolean
  rap?: boolean
  rh?: number
  properties?: Record<string, unknown>
  [key: string]: unknown
}

export interface TauriMqttGranted {
  topic: string
  qos: number
}

export interface TauriMqttConnectConfig extends Record<string, unknown> {
  options?: TauriMqttClientOptions
}

interface MqttEventBase {
  connectionId: string
}

interface MqttConnectEvent extends MqttEventBase {
  connack?: Record<string, unknown>
  packet?: Record<string, unknown>
}

interface MqttMessageEvent extends MqttEventBase {
  topic: string
  payloadBase64?: string
  payload?: string
  packet?: Record<string, unknown>
}

interface MqttPacketEvent extends MqttEventBase {
  packet?: Record<string, unknown>
}

interface MqttCloseEvent extends MqttEventBase {
  willReconnect?: boolean
}

interface MqttDisconnectEvent extends MqttEventBase {
  packet?: Record<string, unknown>
}

interface MqttErrorEvent extends MqttEventBase {
  error?: unknown
  message?: string
  code?: string | number
}

const MQTT_EVENTS = [
  'mqtt:connect',
  'mqtt:message',
  'mqtt:packetreceive',
  'mqtt:packetsend',
  'mqtt:reconnect',
  'mqtt:close',
  'mqtt:offline',
  'mqtt:disconnect',
  'mqtt:error',
] as const

const activeClients = new Map<string, TauriMqttClient>()

let attachedTauriRef: TauriGlobal | undefined
let attachPromise: Promise<void> | undefined
let unlistenFns: TauriUnlistenFn[] = []

const getCurrentTauriRef = (): TauriGlobal | undefined => {
  if (typeof window === 'undefined') return undefined
  return window.__TAURI__
}

const detachSharedListeners = (): void => {
  for (const unlisten of unlistenFns) {
    try {
      unlisten()
    } catch {
      // Ignore cleanup errors during listener teardown.
    }
  }
  unlistenFns = []
  attachPromise = undefined
  attachedTauriRef = undefined
}

const decodePayload = (payloadBase64?: string, fallback?: string): Buffer => {
  if (typeof payloadBase64 === 'string') {
    return Buffer.from(payloadBase64, 'base64')
  }
  return Buffer.from(fallback ?? '', 'utf8')
}

const serializeBinaryValues = (value: unknown): unknown => {
  if (Buffer.isBuffer(value)) {
    return { $base64: value.toString('base64') }
  }
  if (value instanceof Uint8Array) {
    return { $base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') }
  }
  if (Array.isArray(value)) {
    return value.map(serializeBinaryValues)
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = serializeBinaryValues(v)
      }
    }
    return out
  }
  return value
}

const encodePayload = (
  payload: string | Uint8Array | Buffer,
): { payload?: string; payloadBase64?: string; isBinary: boolean } => {
  if (typeof payload === 'string') {
    return { payload, isBinary: false }
  }
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)
  return { payloadBase64: buf.toString('base64'), isBinary: true }
}

const toError = (input: unknown, fallbackMessage = 'MQTT error'): Error => {
  if (input instanceof Error) return input
  if (typeof input === 'string') return new Error(input)
  if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>
    const err = new Error(typeof obj.message === 'string' ? obj.message : fallbackMessage) as Error & {
      code?: string | number
    }
    if (typeof obj.code === 'string' || typeof obj.code === 'number') {
      err.code = obj.code
    }
    return err
  }
  return new Error(fallbackMessage)
}

const handleMqttEvent = (eventName: (typeof MQTT_EVENTS)[number], raw: unknown): void => {
  if (!raw || typeof raw !== 'object') return
  const payload = raw as MqttEventBase
  const client = activeClients.get(payload.connectionId)
  if (!client) return
  client.handlePlatformEvent(eventName, raw)
}

const ensureSharedListeners = (): Promise<void> => {
  const currentRef = getCurrentTauriRef()
  if (!isTauri() || !currentRef) {
    return Promise.resolve()
  }
  if (attachedTauriRef && attachedTauriRef !== currentRef) {
    detachSharedListeners()
  }
  if (attachPromise) {
    return attachPromise
  }
  attachedTauriRef = currentRef
  attachPromise = Promise.all(
    MQTT_EVENTS.map((eventName) => listen(eventName, (payload) => handleMqttEvent(eventName, payload))),
  )
    .then((fns) => {
      if (attachedTauriRef === currentRef) {
        unlistenFns = fns
      } else {
        fns.forEach((fn) => fn())
      }
    })
    .catch((error) => {
      if (attachedTauriRef === currentRef) {
        detachSharedListeners()
      }
      throw error
    })
  return attachPromise
}

export class TauriMqttClient {
  public readonly connectionId: string
  public connected = false
  public disconnecting = false
  public reconnecting = false
  public options: TauriMqttClientOptions
  public readonly stream: { destroy: () => void }

  private ended = false
  private closeEmittedAfterEnd = false
  private readonly listeners = new Map<string, Array<{ listener: EventHandler; once: boolean }>>()

  constructor(connectionId: string, options: TauriMqttClientOptions = {}) {
    this.connectionId = connectionId
    this.options = { ...options }
    this.stream = {
      destroy: () => {
        void this.forceClose()
      },
    }
    activeClients.set(connectionId, this)
    void ensureSharedListeners().catch(() => undefined)
  }

  public on(event: string, listener: EventHandler): this {
    const entries = this.listeners.get(event) ?? []
    entries.push({ listener, once: false })
    this.listeners.set(event, entries)
    return this
  }

  public once(event: string, listener: EventHandler): this {
    const entries = this.listeners.get(event) ?? []
    entries.push({ listener, once: true })
    this.listeners.set(event, entries)
    return this
  }

  public off(event: string, listener: EventHandler): this {
    return this.removeListener(event, listener)
  }

  public removeListener(event: string, listener: EventHandler): this {
    const entries = this.listeners.get(event)
    if (!entries) return this
    const filtered = entries.filter((entry) => entry.listener !== listener)
    if (filtered.length === 0) {
      this.listeners.delete(event)
    } else {
      this.listeners.set(event, filtered)
    }
    return this
  }

  public removeAllListeners(event?: string): this {
    if (event === undefined) {
      this.listeners.clear()
    } else {
      this.listeners.delete(event)
    }
    return this
  }

  public emit(event: string, ...args: unknown[]): boolean {
    const entries = this.listeners.get(event)
    if (!entries || entries.length === 0) return false
    const snapshot = entries.slice()
    const remaining = entries.filter((entry) => !entry.once)
    if (remaining.length === 0) {
      this.listeners.delete(event)
    } else {
      this.listeners.set(event, remaining)
    }
    for (const entry of snapshot) {
      entry.listener(...args)
    }
    return true
  }

  public handlePlatformEvent(eventName: (typeof MQTT_EVENTS)[number], raw: unknown): void {
    switch (eventName) {
      case 'mqtt:connect': {
        const data = raw as MqttConnectEvent
        this.connected = true
        this.reconnecting = false
        this.disconnecting = false
        this.ended = false
        this.closeEmittedAfterEnd = false
        this.emit('connect', data.connack ?? data.packet ?? {})
        break
      }
      case 'mqtt:message': {
        const data = raw as MqttMessageEvent
        const buffer = decodePayload(data.payloadBase64, data.payload)
        this.emit('message', data.topic, buffer, data.packet ?? {})
        break
      }
      case 'mqtt:packetreceive': {
        const data = raw as MqttPacketEvent
        this.emit('packetreceive', data.packet ?? {})
        break
      }
      case 'mqtt:packetsend': {
        const data = raw as MqttPacketEvent
        this.emit('packetsend', data.packet ?? {})
        break
      }
      case 'mqtt:reconnect': {
        this.connected = false
        this.reconnecting = true
        this.emit('reconnect')
        break
      }
      case 'mqtt:offline': {
        this.connected = false
        this.emit('offline')
        break
      }
      case 'mqtt:disconnect': {
        const data = raw as MqttDisconnectEvent
        this.connected = false
        this.emit('disconnect', data.packet ?? {})
        break
      }
      case 'mqtt:error': {
        const data = raw as MqttErrorEvent
        const errorSource = data.error ?? (data.message ? { message: data.message, code: data.code } : raw)
        this.emit('error', toError(errorSource))
        break
      }
      case 'mqtt:close': {
        const data = raw as MqttCloseEvent
        const shouldRemove =
          this.ended ||
          data.willReconnect === false ||
          (data.willReconnect === undefined && !this.options.reconnectPeriod)
        this.connected = false
        this.disconnecting = false
        if (shouldRemove) {
          this.reconnecting = false
        }
        if (this.ended) {
          this.closeEmittedAfterEnd = true
        }
        this.emit('close')
        if (shouldRemove && activeClients.get(this.connectionId) === this) {
          activeClients.delete(this.connectionId)
        }
        break
      }
    }
  }

  public async connect(config: TauriMqttConnectConfig): Promise<void> {
    this.ended = false
    this.closeEmittedAfterEnd = false
    this.disconnecting = false
    activeClients.set(this.connectionId, this)
    try {
      await ensureSharedListeners()
      await invoke<void>('mqtt_connect', { connectionId: this.connectionId, config })
    } catch (error) {
      if (activeClients.get(this.connectionId) === this) {
        activeClients.delete(this.connectionId)
      }
      throw error
    }
  }

  public publish(
    topic: string,
    payload: string | Uint8Array | Buffer,
    optsOrCb?: TauriMqttPublishOptions | ((error?: Error) => void),
    cb?: (error?: Error) => void,
  ): this {
    const opts = typeof optsOrCb === 'function' ? {} : optsOrCb ?? {}
    const callback = typeof optsOrCb === 'function' ? optsOrCb : cb
    const encoded = encodePayload(payload)
    const req: Record<string, unknown> = {
      topic,
      ...encoded,
      qos: opts.qos ?? 0,
      retain: opts.retain ?? false,
    }
    if (opts.dup !== undefined) req.dup = opts.dup
    if (opts.properties !== undefined) req.properties = serializeBinaryValues(opts.properties)

    void invoke<void>('mqtt_publish', { connectionId: this.connectionId, req })
      .then(() => callback?.(undefined))
      .catch((error) => callback?.(toError(error, 'MQTT publish failed')))
    return this
  }

  public subscribe(
    topicOrArr: string | string[] | Record<string, TauriMqttSubscribeOptions>,
    optsOrCb?: TauriMqttSubscribeOptions | ((error: Error | null, granted?: TauriMqttGranted[]) => void),
    cb?: (error: Error | null, granted?: TauriMqttGranted[]) => void,
  ): this {
    const opts = typeof optsOrCb === 'function' ? {} : optsOrCb ?? {}
    const callback = typeof optsOrCb === 'function' ? optsOrCb : cb
    const { properties, ...baseSubOpts } = opts

    let subscriptions: Array<Record<string, unknown>>
    if (typeof topicOrArr === 'string') {
      subscriptions = [{ topic: topicOrArr, qos: baseSubOpts.qos ?? 0, ...baseSubOpts }]
    } else if (Array.isArray(topicOrArr)) {
      subscriptions = topicOrArr.map((topic) => ({ topic, qos: baseSubOpts.qos ?? 0, ...baseSubOpts }))
    } else {
      subscriptions = Object.entries(topicOrArr).map(([topic, topicOpts]) => ({
        topic,
        qos: topicOpts?.qos ?? baseSubOpts.qos ?? 0,
        ...topicOpts,
      }))
    }

    const args: Record<string, unknown> = {
      connectionId: this.connectionId,
      subscriptions,
    }
    if (properties !== undefined) {
      args.properties = serializeBinaryValues(properties)
    }

    void invoke<TauriMqttGranted[]>('mqtt_subscribe', args)
      .then((granted) => callback?.(null, Array.isArray(granted) ? granted : []))
      .catch((error) => callback?.(toError(error, 'MQTT subscribe failed')))
    return this
  }

  public unsubscribe(
    topicOrArr: string | string[],
    optsOrCb?: Record<string, unknown> | ((error?: Error) => void),
    cb?: (error?: Error) => void,
  ): this {
    const opts = typeof optsOrCb === 'function' ? {} : optsOrCb ?? {}
    const callback = typeof optsOrCb === 'function' ? optsOrCb : cb
    const topics = Array.isArray(topicOrArr) ? topicOrArr : [topicOrArr]
    const args: Record<string, unknown> = {
      connectionId: this.connectionId,
      topics,
    }
    if (opts.properties !== undefined) {
      args.properties = serializeBinaryValues(opts.properties)
    }

    void invoke<void>('mqtt_unsubscribe', args)
      .then(() => callback?.(undefined))
      .catch((error) => callback?.(toError(error, 'MQTT unsubscribe failed')))
    return this
  }

  public end(
    forceOrCb?: boolean | (() => void),
    optsOrCb?: Record<string, unknown> | (() => void),
    cb?: () => void,
  ): this {
    const force = typeof forceOrCb === 'boolean' ? forceOrCb : false
    const callback = typeof forceOrCb === 'function' ? forceOrCb : typeof optsOrCb === 'function' ? optsOrCb : cb

    this.ended = true
    this.disconnecting = true
    this.reconnecting = false

    const command = force ? 'mqtt_force_close' : 'mqtt_disconnect'
    const args = force ? { connectionId: this.connectionId } : { connectionId: this.connectionId, force: false }

    const finalize = (): void => {
      this.connected = false
      this.disconnecting = false
      this.reconnecting = false
      if (!this.closeEmittedAfterEnd) {
        this.closeEmittedAfterEnd = true
        this.emit('close')
      }
      if (activeClients.get(this.connectionId) === this) {
        activeClients.delete(this.connectionId)
      }
      callback?.()
    }

    void invoke<void>(command, args).then(finalize, finalize)
    return this
  }

  public async forceClose(): Promise<void> {
    this.ended = true
    this.disconnecting = true
    this.reconnecting = false
    try {
      await invoke<void>('mqtt_force_close', { connectionId: this.connectionId })
    } finally {
      this.connected = false
      this.disconnecting = false
      this.reconnecting = false
      if (!this.closeEmittedAfterEnd) {
        this.closeEmittedAfterEnd = true
        this.emit('close')
      }
      if (activeClients.get(this.connectionId) === this) {
        activeClients.delete(this.connectionId)
      }
    }
  }
}

export const createTauriMqttClient = async (
  connectionId: string,
  config: TauriMqttConnectConfig,
  onClientCreated?: (client: TauriMqttClient) => void,
): Promise<TauriMqttClient> => {
  const client = new TauriMqttClient(connectionId, config.options ?? (config as TauriMqttClientOptions))
  onClientCreated?.(client)
  await client.connect(config)
  return client
}

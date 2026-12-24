import type { IConnackPacket, IDisconnectPacket, MqttClient, Packet } from 'mqtt'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'

/** mqtt.js waits for the socket to close without any timeout, so a graceful disconnect gets this long. */
export const DISCONNECT_TIMEOUT = 3000

export type ClientLifecyclePhase = 'connecting' | 'connected' | 'reconnecting' | 'closed'

export interface ClientLifecycleMeta {
  id: string
  name: string
  host: string
  clientId: string
  mqttVersion: string
  protocol?: Protocol
  port: number
  path: string
  reconnect: boolean
}

export interface ClientLifecycleEntry {
  meta: ClientLifecycleMeta
  phase: ClientLifecyclePhase
  retryTimes: number
}

export interface ClientLifecycleTarget {
  client: Partial<MqttClient>
  meta?: ClientLifecycleMeta
}

export interface ClientLifecycleHost {
  client?: Partial<MqttClient>
  curConnectionId?: string
  activeConnection?: ActiveConnection
  _isDestroyed?: boolean
  _isBeingDestroyed?: boolean
  isPageDestroyed?: boolean
  changeActiveConnection?: (payload: Client) => void
  onConnect?: (conBack: IConnackPacket, context: { id: string; client: MqttClient; mqttVersion: string }) => void
  onError?: (error: Error, target?: ClientLifecycleTarget) => void
  onReConnect?: (target?: ClientLifecycleTarget) => void
  onDisconnect?: (packet: IDisconnectPacket, target?: ClientLifecycleTarget) => void
  onOffline?: (target?: ClientLifecycleTarget) => void
  onClose?: (target?: ClientLifecycleTarget) => void
  onPacketSent?: (packet: Packet, name: string) => void
  onPacketReceived?: (
    packet: Packet,
    context: {
      name: string
      host: string
      id: string
      clientId: string
      protocol?: string
      port: number
      path: string
    },
  ) => void
}

const clientLifecycles = new WeakMap<Partial<MqttClient>, ClientLifecycleEntry>()
const clientListenerTeardowns = new WeakMap<Partial<MqttClient>, () => void>()

const clearReconnectTimer = (client: Partial<MqttClient> | undefined): void => {
  if (!client) return
  const internal = client as Partial<MqttClient> & { reconnectTimer?: ReturnType<typeof setInterval> | null }
  if (internal.reconnectTimer) {
    clearInterval(internal.reconnectTimer)
    internal.reconnectTimer = null
  }
}

export const registerClientLifecycle = (
  client: Partial<MqttClient>,
  meta: ClientLifecycleMeta,
): ClientLifecycleEntry => {
  const existing = clientLifecycles.get(client)
  if (existing) {
    existing.meta = meta
    return existing
  }
  const entry: ClientLifecycleEntry = {
    meta,
    phase: client.connected ? 'connected' : 'connecting',
    retryTimes: 0,
  }
  clientLifecycles.set(client, entry)
  return entry
}

export const getClientLifecycle = (client: Partial<MqttClient> | undefined): ClientLifecycleEntry | undefined =>
  client ? clientLifecycles.get(client) : undefined

export const markClientClosed = (client: Partial<MqttClient> | undefined): void => {
  const entry = client ? clientLifecycles.get(client) : undefined
  if (!entry) return
  entry.phase = 'closed'
  entry.retryTimes = 0
}

export const isClientPendingOrReconnecting = (client: Partial<MqttClient> | undefined): boolean => {
  if (!client || typeof client.end !== 'function' || client.connected || client.disconnecting) return false
  if (client.reconnecting === true) return true
  const entry = clientLifecycles.get(client)
  return entry?.phase === 'connecting' || entry?.phase === 'reconnecting'
}

export const isLifecycleHostDestroyed = (host: ClientLifecycleHost | undefined): boolean =>
  Boolean(host?._isDestroyed || host?._isBeingDestroyed || host?.isPageDestroyed)

export const isCurrentViewClient = (
  host: ClientLifecycleHost | undefined,
  id: string | undefined,
  client: Partial<MqttClient> | undefined,
): boolean => {
  if (isLifecycleHostDestroyed(host) || host?.client !== client) return false
  if (id && host?.curConnectionId && host.curConnectionId !== id) return false
  return true
}

export const tearDownClientListeners = (client: Partial<MqttClient> | undefined): void => {
  if (!client) return
  const teardown = clientListenerTeardowns.get(client)
  if (!teardown) return
  clientListenerTeardowns.delete(client)
  teardown()
}

/**
 * Attaches page lifecycle listeners to `client`, replacing any listeners previously bound by an older page instance.
 * Only removes the exact listeners attached here so mqtt.js internal `connect` / `close` handlers remain intact.
 */
export const attachClientLifecycle = (
  client: Partial<MqttClient>,
  meta: ClientLifecycleMeta,
  host: ClientLifecycleHost,
): ClientLifecycleEntry => {
  const entry = registerClientLifecycle(client, meta)
  tearDownClientListeners(client)
  if (typeof client.on !== 'function') return entry

  const onStatusConnect = () => {
    entry.phase = 'connected'
    entry.retryTimes = 0
    if (host.activeConnection?.[meta.id]?.client === client) {
      host.changeActiveConnection?.({ id: meta.id, client, connected: true })
    }
  }
  const onStatusClose = () => {
    entry.phase = client.reconnecting && !client.disconnecting ? 'reconnecting' : 'closed'
    if (host.activeConnection?.[meta.id]?.client === client) {
      host.changeActiveConnection?.({ id: meta.id, client, connected: false })
    }
    host.onClose?.({ client, meta })
  }
  const onStatusOffline = () => {
    if (host.activeConnection?.[meta.id]?.client === client) {
      host.changeActiveConnection?.({ id: meta.id, client, connected: false })
    }
  }
  const onStatusReconnect = () => {
    if (!client.disconnecting) {
      entry.phase = 'reconnecting'
    }
    if (host.activeConnection?.[meta.id]?.client === client) {
      host.changeActiveConnection?.({ id: meta.id, client, connected: false })
    }
  }
  const onConnect = (conBack: IConnackPacket) => {
    host.onConnect?.(conBack, { id: meta.id, client: client as MqttClient, mqttVersion: meta.mqttVersion })
  }
  const onError = (error: Error) => {
    host.onError?.(error, { client, meta })
  }
  const onReConnect = () => {
    host.onReConnect?.({ client, meta })
  }
  const onDisconnect = (packet: IDisconnectPacket) => {
    host.onDisconnect?.(packet, { client, meta })
  }
  const onOffline = () => {
    host.onOffline?.({ client, meta })
  }
  const onPacketSent = (packet: Packet) => {
    host.onPacketSent?.(packet, meta.name)
  }
  const onPacketReceived = (packet: Packet) => {
    host.onPacketReceived?.(packet, {
      host: meta.host,
      name: meta.name,
      clientId: meta.clientId,
      id: meta.id,
      protocol: meta.protocol,
      port: meta.port,
      path: meta.path,
    })
  }

  client.on('connect', onStatusConnect)
  client.on('close', onStatusClose)
  client.on('offline', onStatusOffline)
  client.on('reconnect', onStatusReconnect)
  client.on('connect', onConnect)
  client.on('error', onError)
  client.on('reconnect', onReConnect)
  client.on('disconnect', onDisconnect)
  client.on('offline', onOffline)
  client.on('packetsend', onPacketSent)
  client.on('packetreceive', onPacketReceived)

  clientListenerTeardowns.set(client, () => {
    if (typeof client.removeListener !== 'function') return
    client.removeListener('connect', onStatusConnect)
    client.removeListener('close', onStatusClose)
    client.removeListener('offline', onStatusOffline)
    client.removeListener('reconnect', onStatusReconnect)
    client.removeListener('connect', onConnect)
    client.removeListener('error', onError)
    client.removeListener('reconnect', onReConnect)
    client.removeListener('disconnect', onDisconnect)
    client.removeListener('offline', onOffline)
    client.removeListener('packetsend', onPacketSent)
    client.removeListener('packetreceive', onPacketReceived)
  })

  return entry
}

/** mqtt.js keeps its socket on the untyped `client.stream`; destroying it is the only way to force a close. */
export const destroyClientTransport = (client: Partial<MqttClient> | undefined): void => {
  if (!client) return
  const stream = (client as Partial<MqttClient> & { stream?: { destroyed?: boolean; destroy?: () => void } }).stream
  if (stream && !stream.destroyed && typeof stream.destroy === 'function') {
    stream.destroy()
  }
}

/** Force closes a specific client, stops its reconnect loop, and drops its message and lifecycle listeners. */
export const forceCloseClient = (client: Partial<MqttClient> | undefined, onDone?: () => void): boolean => {
  if (!client || typeof client.end !== 'function') return false
  client.reconnecting = false
  markClientClosed(client)
  clearReconnectTimer(client)
  tearDownMessagePipeline(client)
  tearDownClientListeners(client)

  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    onDone?.()
  }
  try {
    if (!client.disconnecting) {
      client.end(true, finish)
    } else {
      destroyClientTransport(client)
      finish()
    }
  } catch {
    destroyClientTransport(client)
    finish()
  }
  return true
}

/**
 * Ends a client that no connection page is driving (a connection stopped from the list).
 *
 * mqtt.js never times out a graceful `end`: it waits for the outgoing queue to drain and then for the
 * socket to close, so a dead link leaves the callback pending forever. A second `end(true)` is a no-op
 * while it is disconnecting, so the transport is dropped after `timeout` instead.
 */
export const stopBackgroundClient = (client: Partial<MqttClient>, timeout = DISCONNECT_TIMEOUT): Promise<void> =>
  new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      // mqtt.js only skips its automatic reconnect when it knows the user asked to end, and a second
      // end(true) is a no-op while a graceful end is already in flight.
      if (!client.disconnecting && typeof client.end === 'function') {
        try {
          client.end(true)
        } catch {
          // the transport is dropped below either way
        }
      }
      // end() never clears this flag, and the list reads it to tell a retrying client from a stopped one
      client.reconnecting = false
      markClientClosed(client)
      clearReconnectTimer(client)
      destroyClientTransport(client)
      tearDownMessagePipeline(client)
      tearDownClientListeners(client)
      resolve()
    }
    // A placeholder entry (never connected) has no client to end
    if (typeof client.end !== 'function') {
      finish()
      return
    }
    if (!client.connected) {
      // Nothing to flush and no socket to wait for: a graceful end would only queue a DISCONNECT packet
      // in the offline store, so a client that is retrying or already closed is dropped right away.
      finish()
      return
    }
    timer = setTimeout(finish, timeout)
    try {
      client.end(false, finish)
    } catch {
      finish()
    }
  })

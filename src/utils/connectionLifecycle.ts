import type { MqttClient } from 'mqtt'
import type { TauriMqttClient } from '@/platform/mqtt'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'

type LifecycleClient = Partial<MqttClient> | Partial<TauriMqttClient>

/** mqtt.js waits for the socket to close without any timeout, so a graceful disconnect gets this long. */
export const DISCONNECT_TIMEOUT = 3000

/** mqtt.js keeps its socket on the untyped `client.stream`; destroying it is the only way to force a close. */
export const destroyClientTransport = (client: LifecycleClient | undefined): void => {
  if (!client) return
  const stream = (client as { stream?: { destroyed?: boolean; destroy?: () => void } }).stream
  if (stream && !stream.destroyed && typeof stream.destroy === 'function') {
    stream.destroy()
  }
}

/**
 * Ends a client that no connection page is driving (a connection stopped from the list).
 *
 * mqtt.js never times out a graceful `end`: it waits for the outgoing queue to drain and then for the
 * socket to close, so a dead link leaves the callback pending forever. A second `end(true)` is a no-op
 * while it is disconnecting, so the transport is dropped after `timeout` instead.
 */
export const stopBackgroundClient = (client: LifecycleClient, timeout = DISCONNECT_TIMEOUT): Promise<void> =>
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
      destroyClientTransport(client)
      tearDownMessagePipeline(client)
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

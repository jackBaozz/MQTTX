import mqtt, { IClientOptions, MqttClient } from 'mqtt'
import { getSSLFile } from '@/utils/getFiles'
import { setMQTT5Properties } from '@/utils/mqtt5Properties'
import { setupAuthHandler, setupScramAuth } from '@/utils/scramUtils'
import { mqttVersionDict } from '@/utils/constant'
import { convertSecondsToMs } from '@/utils/time'
import { ScramAuth } from '@/utils/scramAuth'

/**
 * Store-free MQTT options & connection builder for the main-process Node Monitor.
 * Intentionally avoids importing `@/store` or `@/utils/mqttUtils`.
 */

export interface MonitorWillConfig {
  topic: string
  payload: string
  qos: 0 | 1 | 2
  retain: boolean
}

export interface MonitorClientOverrides {
  role: 'pub' | 'sub'
  taskKey: string
  will?: MonitorWillConfig
  clientIdSuffix?: string
  disableReconnect?: boolean
  connectTimeoutMs?: number
}

export const getMonitorProtocol = (record: Pick<ConnectionModel, 'protocol' | 'ssl'>): Protocol => {
  if (record.protocol) return record.protocol
  return record.ssl ? 'mqtts' : 'mqtt'
}

export const getMonitorMqttUrl = (
  record: Pick<ConnectionModel, 'protocol' | 'ssl' | 'host' | 'port' | 'path'>,
): string => {
  const protocol = getMonitorProtocol(record)
  let url = `${protocol}://${record.host}:${record.port}`
  if (protocol === 'ws' || protocol === 'wss') {
    const wsPath = record.path ?? ''
    url = `${url}${wsPath.startsWith('/') ? '' : '/'}${wsPath}`
  }
  return url
}

export const deriveMonitorClientId = (
  baseClientId: string | undefined,
  role: 'pub' | 'sub',
  taskKey: string,
): string => {
  const cleanedKey = (taskKey || 'default').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'default'
  const candidate = `mqttx_mon_${role}_${cleanedKey}`
  if (candidate === baseClientId) {
    return `${candidate}_${Math.random().toString(16).slice(2, 6)}`
  }
  return candidate.slice(0, 48)
}

export const buildMonitorClientOptions = (
  record: ConnectionModel,
  overrides: MonitorClientOverrides,
): IClientOptions => {
  const protocolVersion = mqttVersionDict[record.mqttVersion] ?? 4
  const clientId = overrides.clientIdSuffix
    ? deriveMonitorClientId(record.clientId, overrides.role, `${overrides.taskKey}_${overrides.clientIdSuffix}`)
    : deriveMonitorClientId(record.clientId, overrides.role, overrides.taskKey)

  const options: IClientOptions = {
    clientId: protocolVersion === 3 && clientId.length > 23 ? clientId.slice(0, 23) : clientId,
    keepalive: record.keepalive ?? 60,
    clean: true,
    reconnectPeriod: overrides.disableReconnect || record.reconnect === false ? 0 : record.reconnectPeriod || 4000,
    connectTimeout:
      typeof overrides.connectTimeoutMs === 'number' && overrides.connectTimeoutMs > 0
        ? overrides.connectTimeoutMs
        : convertSecondsToMs(record.connectTimeout ?? 10),
    protocolVersion,
    // MonitorManager subscribes on every connect and verifies the SUBACK itself.
    // Automatic resubscribe would consume it and make the explicit request a no-op.
    resubscribe: overrides.role !== 'sub',
  }

  if (protocolVersion === 5 && record.properties) {
    const properties = setMQTT5Properties({ clean: true, properties: record.properties })
    if (properties && Object.keys(properties).length > 0) {
      options.properties = properties
    }
  } else if (protocolVersion === 3) {
    options.protocolId = 'MQIsdp'
  }

  if (record.username) {
    options.username = record.username
  }
  if (record.password) {
    options.password = record.password
    if (!record.username) {
      options.username = ''
    }
  }

  if (record.ssl) {
    options.rejectUnauthorized = record.rejectUnauthorized === undefined ? true : record.rejectUnauthorized
    if (record.ALPNProtocols) {
      options.ALPNProtocols = record.ALPNProtocols.replace(/[\[\] ]/g, '')
        .split(',')
        .filter(Boolean)
    }
    if (record.certType === 'self') {
      const sslRes = getSSLFile({
        ca: record.ca,
        cert: record.cert,
        key: record.key,
      })
      if (sslRes) {
        options.ca = sslRes.ca
        options.cert = sslRes.cert
        options.key = sslRes.key
      }
    }
  }

  if (overrides.will) {
    options.will = {
      topic: overrides.will.topic,
      payload: overrides.will.payload,
      qos: overrides.will.qos,
      retain: overrides.will.retain,
    }
  }

  return options
}

export const connectMonitorClient = (
  record: ConnectionModel,
  overrides: MonitorClientOverrides,
): { client: MqttClient; url: string; options: IClientOptions } => {
  const options = buildMonitorClientOptions(record, overrides)
  const url = getMonitorMqttUrl(record)
  const tempOptions = {
    ...options,
    topicAliasMaximum: options.properties ? options.properties.topicAliasMaximum : undefined,
  }

  if (tempOptions.password && !tempOptions.username && tempOptions.protocolVersion !== 5) {
    throw new Error('MQTT 3.1.1 requires a Username if a Password is set')
  }

  let scramAuth: ScramAuth | undefined
  if (
    tempOptions.protocolVersion === 5 &&
    record.properties?.authenticationMethod &&
    record.username &&
    record.password
  ) {
    scramAuth = setupScramAuth(record, tempOptions)
  }

  const client = mqtt.connect(url, tempOptions)
  if (scramAuth && record.properties?.authenticationMethod) {
    setupAuthHandler(client, scramAuth, record.properties.authenticationMethod)
  }

  return { client, url, options }
}

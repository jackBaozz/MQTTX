import type { IClientOptions } from 'mqtt'
import Store from '@/store'
import { createTauriMqttClient, type TauriMqttClient, type TauriMqttConnectConfig } from '@/platform/mqtt'
import { getClientId } from '@/utils/idGenerator'
import time from '@/utils/time'
import { setMQTT5Properties, setWillMQTT5Properties } from '@/utils/mqtt5Properties'
import { encodePayloadByType } from '@/utils/payloadEncoder'
import { mqttVersionDict } from '@/utils/constant'

export { setMQTT5Properties, setWillMQTT5Properties }

const serializeBufferValues = (value: unknown): unknown => {
  if (Buffer.isBuffer(value)) {
    return { $base64: value.toString('base64') }
  }
  if (Array.isArray(value)) {
    return value.map(serializeBufferValues)
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = serializeBufferValues(v)
      }
    }
    return out
  }
  return value
}

export const getClientOptions = (record: ConnectionModel): IClientOptions => {
  const {
    clientId,
    username,
    password,
    keepalive,
    clean,
    connectTimeout,
    ssl,
    mqttVersion,
    reconnect,
    reconnectPeriod, // reconnectPeriod = 0 disabled automatic reconnection in the client
    will,
    rejectUnauthorized,
    ALPNProtocols,
    clientIdWithTime,
  } = record
  const protocolVersion = mqttVersionDict[mqttVersion]

  const options: IClientOptions = {
    clientId,
    keepalive,
    clean,
    reconnectPeriod: reconnect ? reconnectPeriod : 0,
    protocolVersion,
  }
  options.connectTimeout = time.convertSecondsToMs(connectTimeout)
  // Append timestamp to MQTT client id
  if (clientIdWithTime) {
    const clickIconTime = Date.parse(new Date().toString())
    options.clientId = `${options.clientId}_${clickIconTime}`
  }
  // MQTT Version
  if (protocolVersion === 5 && record.properties) {
    const properties = setMQTT5Properties(record)
    if (properties && Object.keys(properties).length > 0) {
      options.properties = properties
    }
  } else if (protocolVersion === 3) {
    options.protocolId = 'MQIsdp'
  }
  // Authentication
  // MQTT 5 allows Password to be used without a Username
  // MQTT 3.1.1 requires a Username if a Password is set
  if (username !== '') {
    options.username = username
  }
  if (password !== '') {
    options.password = password
    if (username === undefined || username === '') {
      options.username = ''
    }
  }
  // SSL (TLS cert files are read natively by the Rust backend from record file paths)
  if (ssl) {
    options.rejectUnauthorized = rejectUnauthorized === undefined ? true : rejectUnauthorized
    if (ALPNProtocols) {
      options.ALPNProtocols = ALPNProtocols.replace(/[\[\] ]/g, '').split(',')
    }
  }
  // Will Message
  if (will) {
    const {
      lastWillTopic: topic,
      lastWillPayload: payload,
      lastWillPayloadType: payloadType = 'Plaintext',
      lastWillQos: qos,
      lastWillRetain: retain,
    } = will
    if (topic) {
      // Encode the payload the same way the publish box does.
      // The form already validates it; if encoding still fails, send the raw text.
      let willPayload: Buffer | string = payload
      try {
        willPayload = encodePayloadByType(payload, payloadType)
      } catch (error) {
        willPayload = payload
      }
      options.will = { topic, payload: willPayload, qos: qos as QoS, retain }
      if (protocolVersion === 5) {
        const { properties } = will
        if (properties) {
          const willProperties = setWillMQTT5Properties(properties)
          if (willProperties && Object.keys(willProperties).length > 0) {
            options.will.properties = willProperties
          }
        }
      }
    }
  }
  // Auto Resubscribe, Valid only when reconnecting
  options.resubscribe = Store.getters.autoResub
  return options
}

export const getUrl = (record: ConnectionModel): string => {
  const { host, port } = record
  const protocol = getMQTTProtocol(record)

  let url = `${protocol}://${host}:${port}`
  if (protocol === 'ws' || protocol === 'wss') {
    const path = record.path ?? ''
    url = `${url}${path.startsWith('/') ? '' : '/'}${path}`
  }
  return url
}

export const createClient = async (
  record: ConnectionModel,
  onClientCreated?: (client: TauriMqttClient) => void,
): Promise<{ curConnectClient: TauriMqttClient; connectUrl: string }> => {
  const options: IClientOptions = getClientOptions(record)
  const protocol = getMQTTProtocol(record)
  const url = getUrl(record)
  const { password, username, protocolVersion } = options
  if (password && (username === undefined || username === '') && protocolVersion !== 5) {
    throw new Error('MQTT 3.1.1 requires a Username if a Password is set')
  }

  const connectionId = record.id || options.clientId || getClientId()
  const serializedProps = options.properties
    ? (serializeBufferValues(options.properties) as Record<string, unknown>)
    : undefined

  let willConfig: Record<string, unknown> | undefined
  if (options.will) {
    const rawPayload = options.will.payload
    const isBinary = Buffer.isBuffer(rawPayload)
    willConfig = {
      topic: options.will.topic,
      qos: options.will.qos,
      retain: options.will.retain,
      payload: isBinary ? undefined : String(rawPayload ?? ''),
      payloadBase64: isBinary ? (rawPayload as Buffer).toString('base64') : undefined,
      properties: options.will.properties
        ? (serializeBufferValues(options.will.properties) as Record<string, unknown>)
        : undefined,
    }
  }

  const connectConfig: TauriMqttConnectConfig = {
    protocol,
    host: record.host,
    port: record.port,
    path: record.path ?? '',
    url,
    clientId: options.clientId,
    mqttVersion: record.mqttVersion,
    protocolVersion: options.protocolVersion,
    clean: options.clean,
    keepalive: options.keepalive,
    connectTimeout: options.connectTimeout,
    reconnect: record.reconnect,
    reconnectPeriod: options.reconnectPeriod,
    maxReconnectTimes: Store.getters.maxReconnectTimes,
    resubscribe: options.resubscribe,
    username: options.username,
    password: options.password,
    ssl: record.ssl,
    certType: record.certType,
    rejectUnauthorized: options.rejectUnauthorized,
    ALPNProtocols: options.ALPNProtocols,
    ca: record.certType === 'self' ? record.ca : undefined,
    cert: record.certType === 'self' ? record.cert : undefined,
    key: record.certType === 'self' ? record.key : undefined,
    will: willConfig,
    properties: serializedProps,
    options: {
      protocol,
      protocolVersion: options.protocolVersion,
      resubscribe: options.resubscribe,
      reconnectPeriod: options.reconnectPeriod,
      clientId: options.clientId,
      properties: serializedProps,
    },
  }

  const curConnectClient = await createTauriMqttClient(connectionId, connectConfig, onClientCreated)
  return { curConnectClient, connectUrl: url }
}

// Prevent old data from missing protocol field
export const getMQTTProtocol = (data: ConnectionModel): Protocol => {
  const { protocol, ssl } = data
  if (!protocol) {
    return ssl ? 'mqtts' : 'mqtt'
  }
  return protocol as Protocol
}

export const getDefaultRecord = (): ConnectionModel => {
  return {
    clientId: getClientId(),
    createAt: time.getNowDate(),
    updateAt: time.getNowDate(),
    name: '',
    clean: true,
    protocol: 'mqtt',
    host: 'broker.emqx.io',
    keepalive: 60,
    connectTimeout: 10,
    reconnect: true,
    reconnectPeriod: 4000,
    username: '',
    password: '',
    path: '/mqtt',
    port: 1883,
    ssl: false,
    certType: '',
    rejectUnauthorized: true,
    ALPNProtocols: '',
    ca: '',
    cert: '',
    key: '',
    mqttVersion: '5.0',
    subscriptions: [],
    messages: [],
    unreadMessageCount: 0,
    will: {
      lastWillTopic: '',
      lastWillPayload: '',
      lastWillPayloadType: 'Plaintext',
      lastWillQos: 0,
      lastWillRetain: false,
      properties: {
        willDelayInterval: undefined,
        payloadFormatIndicator: undefined,
        messageExpiryInterval: undefined,
        contentType: '',
        responseTopic: '',
        correlationData: undefined,
        userProperties: undefined,
      },
    },
    properties: {
      sessionExpiryInterval: 0,
      receiveMaximum: undefined,
      maximumPacketSize: undefined,
      topicAliasMaximum: undefined,
      requestResponseInformation: undefined,
      requestProblemInformation: undefined,
      userProperties: undefined,
      authenticationMethod: undefined,
      authenticationData: undefined,
    },
    clientIdWithTime: false,
    isCollection: false,
    parentId: null,
  }
}

export const ignoreQoS0Message = (qos: QoS): boolean => {
  return Store.getters.ignoreQoS0Message && qos === 0
}

export default {}

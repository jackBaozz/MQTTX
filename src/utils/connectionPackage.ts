import { CollectionBackup, readConnectionBackup } from './connectionBackup'
import version from '@/version'

export const CONNECTION_PACKAGE_FORMAT = 'mqttx-connection-package' as const
export const CONNECTION_PACKAGE_VERSION = 1 as const

export interface BinaryField {
  $binary: string
}

export interface PackageCertificateEntry {
  fileName: string
  content: string | null
  sourcePath: string
  missing?: boolean
}

export interface PackageCertificates {
  ca: PackageCertificateEntry | null
  cert: PackageCertificateEntry | null
  key: PackageCertificateEntry | null
}

export interface ExportPackageOptions {
  includeSecrets?: boolean
  includeCertificates?: boolean
  includeDrafts?: boolean
}

export interface ConnectionPackageOptions {
  includesSecrets: boolean
  includesCertificates: boolean
  includesDrafts: boolean
  encrypted: boolean
}

export interface ConnectionPackageCounts {
  collections: number
  connections: number
  subscriptions: number
  redactedSecrets?: number
}

export type PackageSubscription = Omit<SubscriptionModel, 'connectionId'> & {
  id?: string
}

export type PackageWillProperties = Omit<WillPropertiesModel, 'correlationData'> & {
  correlationData?: string | Buffer | BinaryField | null
}

export type PackageWill = Omit<WillModel, 'properties'> & {
  properties?: PackageWillProperties
}

export type PackageClientProperties = Omit<ClientPropertiesModel, 'authenticationData'> & {
  authenticationData?: Buffer | string | BinaryField | null
}

export type PackagePublishProperties = Omit<PushPropertiesModel, 'correlationData'> & {
  correlationData?: string | Buffer | BinaryField | null
}

export type PackageConnection = Omit<
  ConnectionModel,
  'messages' | 'password' | 'properties' | 'will' | 'subscriptions'
> & {
  password: string | null
  properties?: PackageClientProperties
  will?: PackageWill
  subscriptions: PackageSubscription[]
  publishDraft?: PushMessageModel | null
  publishProperties?: PackagePublishProperties | null
  certificates?: PackageCertificates
}

export interface ConnectionPackage {
  format: typeof CONNECTION_PACKAGE_FORMAT
  formatVersion: typeof CONNECTION_PACKAGE_VERSION
  appVersion: string
  exportedAt: string
  counts: ConnectionPackageCounts
  options: ConnectionPackageOptions
  collections: CollectionBackup[]
  connections: PackageConnection[]
}

export interface ConnectionPackageEncryptionMeta {
  scheme: 'aes-256-gcm'
  kdf: 'scrypt'
  kdfParams: {
    N: number
    r: number
    p: number
    keyLength: number
  }
  salt: string
  iv: string
  tag: string
}

export interface EncryptedConnectionPackage {
  format: typeof CONNECTION_PACKAGE_FORMAT
  formatVersion: typeof CONNECTION_PACKAGE_VERSION
  appVersion: string
  exportedAt: string
  counts: ConnectionPackageCounts
  options: ConnectionPackageOptions & { encrypted: true }
  encryption: ConnectionPackageEncryptionMeta
  payload: string
}

export type ConnectionPackageEnvelope = ConnectionPackage | EncryptedConnectionPackage

export type PackageFormatKind =
  | 'connection-package'
  | 'encrypted-connection-package'
  | 'legacy-backup'
  | 'unsupported-version'
  | 'unknown'

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const isStrictBase64 = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  if (value.length === 0) return true
  if (value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) return false
  return Buffer.from(value, 'base64').toString('base64') === value
}

export const isBinaryField = (value: unknown): value is BinaryField =>
  isObject(value) && Object.keys(value).length === 1 && typeof value.$binary === 'string'

const isUint8ArrayLike = (value: unknown): value is Uint8Array =>
  Buffer.isBuffer(value) || value instanceof Uint8Array || ArrayBuffer.isView(value)

/** Encodes a binary value (Buffer, Uint8Array, string, or existing $binary) as `{"$binary": "<base64>"}`. */
export const encodeBinary = (
  value: Buffer | Uint8Array | string | BinaryField | null | undefined,
): BinaryField | null | undefined => {
  if (value === null) return null
  if (value === undefined) return undefined
  if (Buffer.isBuffer(value)) {
    return { $binary: value.toString('base64') }
  }
  if (isUint8ArrayLike(value)) {
    return { $binary: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') }
  }
  if (typeof value === 'string') {
    return { $binary: Buffer.from(value, 'utf8').toString('base64') }
  }
  if (isBinaryField(value)) {
    if (!isStrictBase64(value.$binary)) {
      throw new Error('Invalid base64 value in $binary field')
    }
    return { $binary: value.$binary }
  }
  throw new Error('Unsupported binary field value')
}

/** Decodes a `{"$binary": "<base64>"}` field (or Buffer/Uint8Array/string) into a Node Buffer. */
export const decodeBinary = (value: unknown, fieldName = 'binary field'): Buffer | null | undefined => {
  if (value === null) return null
  if (value === undefined) return undefined
  if (Buffer.isBuffer(value)) {
    return Buffer.from(value)
  }
  if (isUint8ArrayLike(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  }
  if (isBinaryField(value)) {
    if (!isStrictBase64(value.$binary)) {
      throw new Error(`Invalid base64 in ${fieldName}`)
    }
    return Buffer.from(value.$binary, 'base64')
  }
  if (typeof value === 'string') {
    return Buffer.from(value, 'utf8')
  }
  throw new Error(`Invalid binary encoding in ${fieldName}; expected {"$binary": "<base64>"}`)
}

/** Validates a binary field without mutating it (rejects Node default `{ type: "Buffer", data: [...] }`). */
const validateBinaryValue = (value: unknown, fieldName: string): void => {
  if (value === null || value === undefined) return
  if (Buffer.isBuffer(value) || isUint8ArrayLike(value) || typeof value === 'string') return
  if (isBinaryField(value)) {
    if (!isStrictBase64(value.$binary)) {
      throw new Error(`Invalid base64 in ${fieldName}`)
    }
    return
  }
  throw new Error(`Invalid binary encoding in ${fieldName}; expected {"$binary": "<base64>"}`)
}

const isValidCertificateEntry = (entry: unknown, label: string): void => {
  if (entry === null || entry === undefined) return
  if (!isObject(entry)) {
    throw new Error(`Invalid certificate entry: ${label}`)
  }
  if (typeof entry.fileName !== 'string' || entry.fileName.trim().length === 0) {
    throw new Error(`Invalid certificate fileName: ${label}`)
  }
  if (typeof entry.sourcePath !== 'string') {
    throw new Error(`Invalid certificate sourcePath: ${label}`)
  }
  if (entry.content !== null && entry.content !== undefined) {
    if (!isStrictBase64(entry.content)) {
      throw new Error(`Invalid certificate base64 content: ${label}`)
    }
  }
  if (entry.missing !== undefined && typeof entry.missing !== 'boolean') {
    throw new Error(`Invalid certificate missing flag: ${label}`)
  }
}

export const getPackageConnectionKey = (connection: Pick<PackageConnection, 'id'>, index: number): string =>
  connection.id && connection.id.trim().length > 0 ? connection.id : `__idx_${index}`

export const detectPackageFormat = (data: unknown): PackageFormatKind => {
  if (Array.isArray(data)) {
    return 'legacy-backup'
  }
  if (!isObject(data)) {
    return 'unknown'
  }
  if (data.format !== CONNECTION_PACKAGE_FORMAT) {
    return 'unknown'
  }
  if (
    typeof data.formatVersion !== 'number' ||
    !Number.isInteger(data.formatVersion) ||
    data.formatVersion < 1 ||
    data.formatVersion > CONNECTION_PACKAGE_VERSION
  ) {
    return 'unsupported-version'
  }
  if ((isObject(data.options) && data.options.encrypted === true) || 'encryption' in data || 'payload' in data) {
    return 'encrypted-connection-package'
  }
  return 'connection-package'
}

export const isConnectionPackage = (data: unknown): data is ConnectionPackageEnvelope => {
  const kind = detectPackageFormat(data)
  return kind === 'connection-package' || kind === 'encrypted-connection-package'
}

export interface NormalizeConnectionOptions {
  includeSecrets?: boolean
  includeCertificates?: boolean
  includeDrafts?: boolean
  preserveChildIds?: boolean
}

const stripUndefinedKeys = <T extends Record<string, any>>(obj: T): T => {
  const out = { ...obj }
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) {
      delete out[key]
    }
  }
  return out
}

const encodeConnectionForWire = (
  connection: PackageConnection | ConnectionModel,
  options: NormalizeConnectionOptions = {},
): { connection: PackageConnection; redactedCount: number } => {
  const includeSecrets = options.includeSecrets !== false
  const includeCertificates = options.includeCertificates !== false
  const includeDrafts = options.includeDrafts !== false
  const preserveChildIds = options.preserveChildIds === true
  let redactedCount = 0

  const source = connection as PackageConnection & { messages?: MessageModel[] }
  const {
    messages: _messages,
    subscriptions = [],
    will,
    properties,
    publishDraft,
    publishProperties,
    certificates,
    ...rest
  } = source

  let password: string | null = rest.password ?? null
  if (!includeSecrets) {
    if (password && password.length > 0) redactedCount++
    password = null
  }

  let nextProperties: PackageClientProperties | undefined
  if (properties) {
    const { authenticationData, ...propRest } = properties
    let encodedAuthData: BinaryField | null | undefined
    if (!includeSecrets) {
      if (authenticationData !== null && authenticationData !== undefined && authenticationData !== '') {
        redactedCount++
      }
      encodedAuthData = null
    } else {
      encodedAuthData = encodeBinary(authenticationData)
    }
    nextProperties = stripUndefinedKeys({
      ...propRest,
      authenticationData: encodedAuthData,
    })
  }

  let nextWill: PackageWill | undefined
  if (will) {
    const { id: willId, properties: willProps, ...willRest } = will
    let nextWillProps: PackageWillProperties | undefined
    if (willProps) {
      const { correlationData, ...willPropRest } = willProps
      nextWillProps = stripUndefinedKeys({
        ...willPropRest,
        correlationData: encodeBinary(correlationData),
      })
    }
    nextWill = stripUndefinedKeys({
      ...(preserveChildIds && willId ? { id: willId } : {}),
      ...willRest,
      properties: nextWillProps,
    })
  }

  const nextSubscriptions: PackageSubscription[] = subscriptions.map((sub) => {
    const { id: subId, connectionId: _connectionId, ...subRest } = sub as SubscriptionModel & { connectionId?: string }
    return stripUndefinedKeys({
      ...(preserveChildIds && subId ? { id: subId } : {}),
      ...subRest,
    })
  })

  const normalized: PackageConnection = stripUndefinedKeys({
    ...rest,
    password,
    unreadMessageCount: 0,
    isCollection: false as const,
    subscriptions: nextSubscriptions,
    properties: nextProperties,
    will: nextWill,
  })

  if (includeDrafts) {
    if (publishDraft !== undefined) {
      normalized.publishDraft = publishDraft
    }
    if (publishProperties !== undefined) {
      if (publishProperties === null) {
        normalized.publishProperties = null
      } else {
        const { correlationData, ...pubPropRest } = publishProperties
        normalized.publishProperties = stripUndefinedKeys({
          ...pubPropRest,
          correlationData: encodeBinary(correlationData),
        })
      }
    }
  }

  if (includeCertificates && certificates) {
    const nextCerts: PackageCertificates = {
      ca: certificates.ca ? { ...certificates.ca } : null,
      cert: certificates.cert ? { ...certificates.cert } : null,
      key: certificates.key ? { ...certificates.key } : null,
    }
    if (!includeSecrets && nextCerts.key) {
      if (nextCerts.key.content) redactedCount++
      nextCerts.key.content = null
    }
    normalized.certificates = nextCerts
  }

  return { connection: normalized, redactedCount }
}

/** Builds a JSON-safe ConnectionPackage envelope (with `$binary` encoding, no messages, stripped child IDs). */
export const buildPackage = (params: {
  collections: CollectionBackup[]
  connections: Array<PackageConnection | ConnectionModel>
  options?: ExportPackageOptions
  appVersion?: string
  exportedAt?: string
  preserveChildIds?: boolean
}): ConnectionPackage => {
  const includeSecrets = params.options?.includeSecrets !== false
  const includeCertificates = params.options?.includeCertificates !== false
  const includeDrafts = params.options?.includeDrafts !== false
  let redactedSecrets = 0

  const connections = params.connections.map((conn) => {
    const result = encodeConnectionForWire(conn, {
      includeSecrets,
      includeCertificates,
      includeDrafts,
      preserveChildIds: params.preserveChildIds,
    })
    redactedSecrets += result.redactedCount
    return result.connection
  })

  const collections = params.collections.map((col) => ({
    id: col.id,
    name: col.name,
    isCollection: true as const,
    parentId: col.parentId ?? null,
    orderId: col.orderId,
  }))

  const subscriptions = connections.reduce((sum, conn) => sum + conn.subscriptions.length, 0)
  const counts: ConnectionPackageCounts = {
    collections: collections.length,
    connections: connections.length,
    subscriptions,
  }
  if (!includeSecrets) {
    counts.redactedSecrets = redactedSecrets
  }

  return {
    format: CONNECTION_PACKAGE_FORMAT,
    formatVersion: CONNECTION_PACKAGE_VERSION,
    appVersion: params.appVersion ?? version,
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    counts,
    options: {
      includesSecrets: includeSecrets,
      includesCertificates: includeCertificates,
      includesDrafts: includeDrafts,
      encrypted: false,
    },
    collections,
    connections,
  }
}

/** Converts an already-parsed/validated ConnectionPackage back to its JSON-safe wire representation. */
export const normalizePackageForWire = (pkg: ConnectionPackage): ConnectionPackage => {
  const connections = pkg.connections.map(
    (conn) =>
      encodeConnectionForWire(conn, {
        includeSecrets: pkg.options.includesSecrets,
        includeCertificates: pkg.options.includesCertificates,
        includeDrafts: pkg.options.includesDrafts,
        preserveChildIds: true,
      }).connection,
  )
  const collections = pkg.collections.map((col) => ({
    id: col.id,
    name: col.name,
    isCollection: true as const,
    parentId: col.parentId ?? null,
    orderId: col.orderId,
  }))
  const subscriptions = connections.reduce((sum, conn) => sum + conn.subscriptions.length, 0)
  const counts: ConnectionPackageCounts = {
    collections: collections.length,
    connections: connections.length,
    subscriptions,
    ...(pkg.counts.redactedSecrets !== undefined ? { redactedSecrets: pkg.counts.redactedSecrets } : {}),
  }
  return {
    format: CONNECTION_PACKAGE_FORMAT,
    formatVersion: CONNECTION_PACKAGE_VERSION,
    appVersion: pkg.appVersion,
    exportedAt: pkg.exportedAt,
    counts,
    options: {
      includesSecrets: pkg.options.includesSecrets,
      includesCertificates: pkg.options.includesCertificates,
      includesDrafts: pkg.options.includesDrafts,
      encrypted: false,
    },
    collections,
    connections,
  }
}

/**
 * Validates a plaintext ConnectionPackage envelope on top of `readConnectionBackup`.
 * Throws a readable Error on any structural, version, count, binary, or certificate violation.
 */
export const validatePackage = (pkg: unknown): ConnectionPackage => {
  if (!isObject(pkg)) {
    throw new Error('Connection package must be an object')
  }
  if (pkg.format !== CONNECTION_PACKAGE_FORMAT) {
    throw new Error('Unrecognized file format')
  }
  if (
    typeof pkg.formatVersion !== 'number' ||
    !Number.isInteger(pkg.formatVersion) ||
    pkg.formatVersion < 1 ||
    pkg.formatVersion > CONNECTION_PACKAGE_VERSION
  ) {
    throw new Error(`Unsupported connection package version: ${String(pkg.formatVersion)}. Please upgrade MQTTX.`)
  }
  if (!isObject(pkg.options)) {
    throw new Error('Invalid package options')
  }
  for (const key of ['includesSecrets', 'includesCertificates', 'includesDrafts', 'encrypted'] as const) {
    if (typeof pkg.options[key] !== 'boolean') {
      throw new Error(`Invalid package option: options.${key}`)
    }
  }
  if (pkg.options.encrypted) {
    throw new Error('Connection package is encrypted; decrypt it before validating')
  }
  if (typeof pkg.appVersion !== 'string' || typeof pkg.exportedAt !== 'string') {
    throw new Error('Invalid package metadata')
  }
  if (!Array.isArray(pkg.collections) || !Array.isArray(pkg.connections)) {
    throw new Error('Invalid package collections or connections')
  }
  if (!isObject(pkg.counts)) {
    throw new Error('Invalid package counts')
  }
  for (const key of ['collections', 'connections', 'subscriptions'] as const) {
    if (!Number.isInteger(pkg.counts[key]) || pkg.counts[key] < 0) {
      throw new Error(`Invalid package count: counts.${key}`)
    }
  }
  if (
    pkg.counts.redactedSecrets !== undefined &&
    (!Number.isInteger(pkg.counts.redactedSecrets) || pkg.counts.redactedSecrets < 0)
  ) {
    throw new Error('Invalid package count: counts.redactedSecrets')
  }

  for (let i = 0; i < pkg.connections.length; i++) {
    const conn = pkg.connections[i]
    if (!isObject(conn)) {
      throw new Error(`Invalid connection record at index ${i}`)
    }
    const label = typeof conn.name === 'string' && conn.name.trim() ? conn.name : `#${i}`
    if (conn.properties != null) {
      if (!isObject(conn.properties)) {
        throw new Error(`Invalid properties for connection "${label}"`)
      }
      validateBinaryValue(conn.properties.authenticationData, `connections[${label}].properties.authenticationData`)
    }
    if (conn.will != null) {
      if (!isObject(conn.will)) {
        throw new Error(`Invalid will for connection "${label}"`)
      }
      if (conn.will.properties != null) {
        if (!isObject(conn.will.properties)) {
          throw new Error(`Invalid will.properties for connection "${label}"`)
        }
        validateBinaryValue(
          conn.will.properties.correlationData,
          `connections[${label}].will.properties.correlationData`,
        )
      }
    }
    if (conn.publishDraft !== undefined && conn.publishDraft !== null) {
      if (!isObject(conn.publishDraft) || typeof conn.publishDraft.topic !== 'string') {
        throw new Error(`Invalid publishDraft for connection "${label}"`)
      }
    }
    if (conn.publishProperties !== undefined && conn.publishProperties !== null) {
      if (!isObject(conn.publishProperties)) {
        throw new Error(`Invalid publishProperties for connection "${label}"`)
      }
      validateBinaryValue(
        conn.publishProperties.correlationData,
        `connections[${label}].publishProperties.correlationData`,
      )
    }
    if (conn.certificates !== undefined && conn.certificates !== null) {
      if (!isObject(conn.certificates)) {
        throw new Error(`Invalid certificates for connection "${label}"`)
      }
      for (const field of ['ca', 'cert', 'key'] as const) {
        isValidCertificateEntry(conn.certificates[field], `connections[${label}].certificates.${field}`)
      }
    }
    if (conn.subscriptions !== undefined && !Array.isArray(conn.subscriptions)) {
      throw new Error(`Invalid subscriptions for connection "${label}"`)
    }
  }

  const combined = [...pkg.collections, ...pkg.connections]
  let orderedCollections: CollectionBackup[] = []
  let normalizedConnections: PackageConnection[] = []
  if (combined.length > 0) {
    const validated = readConnectionBackup(combined)
    orderedCollections = validated.collections
    normalizedConnections = validated.connections.map((conn) => {
      const { messages: _messages, ...rest } = conn as PackageConnection & { messages?: MessageModel[] }
      return {
        ...rest,
        password: rest.password ?? null,
        unreadMessageCount: 0,
        isCollection: false as const,
        subscriptions: rest.subscriptions ?? [],
      }
    })
  }

  const actualSubCount = normalizedConnections.reduce((sum, conn) => sum + conn.subscriptions.length, 0)
  if (pkg.counts.collections !== orderedCollections.length) {
    throw new Error(`Collection count mismatch: expected ${pkg.counts.collections}, got ${orderedCollections.length}`)
  }
  if (pkg.counts.connections !== normalizedConnections.length) {
    throw new Error(
      `Connection count mismatch: expected ${pkg.counts.connections}, got ${normalizedConnections.length}`,
    )
  }
  if (pkg.counts.subscriptions !== actualSubCount) {
    throw new Error(`Subscription count mismatch: expected ${pkg.counts.subscriptions}, got ${actualSubCount}`)
  }

  return {
    format: CONNECTION_PACKAGE_FORMAT,
    formatVersion: CONNECTION_PACKAGE_VERSION,
    appVersion: pkg.appVersion,
    exportedAt: pkg.exportedAt,
    counts: {
      collections: orderedCollections.length,
      connections: normalizedConnections.length,
      subscriptions: actualSubCount,
      ...(pkg.counts.redactedSecrets !== undefined ? { redactedSecrets: pkg.counts.redactedSecrets } : {}),
    },
    options: {
      includesSecrets: pkg.options.includesSecrets,
      includesCertificates: pkg.options.includesCertificates,
      includesDrafts: pkg.options.includesDrafts,
      encrypted: false,
    },
    collections: orderedCollections,
    connections: normalizedConnections,
  }
}

/** Decodes all `$binary` fields inside a validated package into Node Buffers. */
export const decodePackageBinaryFields = (pkg: ConnectionPackage): ConnectionPackage => ({
  ...pkg,
  connections: pkg.connections.map((conn) => {
    const next: PackageConnection = { ...conn }
    if (next.properties && 'authenticationData' in next.properties) {
      next.properties = {
        ...next.properties,
        authenticationData: decodeBinary(
          next.properties.authenticationData,
          `connections[${conn.name}].properties.authenticationData`,
        ),
      }
    }
    if (next.will?.properties && 'correlationData' in next.will.properties) {
      next.will = {
        ...next.will,
        properties: {
          ...next.will.properties,
          correlationData: decodeBinary(
            next.will.properties.correlationData,
            `connections[${conn.name}].will.properties.correlationData`,
          ),
        },
      }
    }
    if (next.publishProperties && 'correlationData' in next.publishProperties) {
      next.publishProperties = {
        ...next.publishProperties,
        correlationData: decodeBinary(
          next.publishProperties.correlationData,
          `connections[${conn.name}].publishProperties.correlationData`,
        ),
      }
    }
    return next
  }),
})

export const serializePackage = (pkg: ConnectionPackage): string => {
  const wire = normalizePackageForWire(pkg)
  validatePackage(wire)
  return JSON.stringify(wire, null, 2)
}

export const parsePackage = (input: string | unknown): ConnectionPackage => {
  let raw: unknown = input
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch (err) {
      throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const validated = validatePackage(raw)
  return decodePackageBinaryFields(validated)
}

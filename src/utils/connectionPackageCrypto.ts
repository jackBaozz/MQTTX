import { cryptoDecryptPackage, cryptoEncryptPackage } from '@/platform/ipc'
import { isTauri } from '@/platform/tauri'
import {
  CONNECTION_PACKAGE_FORMAT,
  CONNECTION_PACKAGE_VERSION,
  ConnectionPackage,
  ConnectionPackageEncryptionMeta,
  EncryptedConnectionPackage,
  isStrictBase64,
  normalizePackageForWire,
  parsePackage,
  validatePackage,
} from './connectionPackage'

export const DEFAULT_SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  keyLength: 32,
} as const

const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16

export type ConnectionPackageCryptoErrorCode = 'INVALID_PASSPHRASE' | 'INVALID_ENVELOPE' | 'DECRYPTION_FAILED'

export class ConnectionPackageCryptoError extends Error {
  public readonly code: ConnectionPackageCryptoErrorCode

  constructor(code: ConnectionPackageCryptoErrorCode, message: string) {
    super(message)
    this.name = 'ConnectionPackageCryptoError'
    this.code = code
    Object.setPrototypeOf(this, ConnectionPackageCryptoError.prototype)
  }
}

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0

const validateEncryptionMeta = (value: unknown): ConnectionPackageEncryptionMeta => {
  if (!isObject(value)) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Missing encryption metadata')
  }
  if (value.scheme !== 'aes-256-gcm') {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', `Unsupported encryption scheme: ${String(value.scheme)}`)
  }
  if (value.kdf !== 'scrypt') {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', `Unsupported KDF: ${String(value.kdf)}`)
  }
  const kdfParams = value.kdfParams
  if (!isObject(kdfParams)) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Missing KDF parameters')
  }
  const { N, r, p, keyLength } = kdfParams
  if (
    !Number.isInteger(N) ||
    !isPowerOfTwo(N) ||
    N < 1024 ||
    N > 1048576 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 32 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16 ||
    keyLength !== 32
  ) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Invalid or unsupported scrypt parameters')
  }
  for (const field of ['salt', 'iv', 'tag'] as const) {
    if (!isStrictBase64(value[field]) || value[field].length === 0) {
      throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', `Invalid encryption.${field}`)
    }
  }
  if (Buffer.from(value.salt, 'base64').length !== SALT_BYTES) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Invalid salt length')
  }
  if (Buffer.from(value.iv, 'base64').length !== IV_BYTES) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Invalid IV length')
  }
  if (Buffer.from(value.tag, 'base64').length !== TAG_BYTES) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Invalid authentication tag length')
  }
  return {
    scheme: 'aes-256-gcm',
    kdf: 'scrypt',
    kdfParams: { N, r, p, keyLength },
    salt: value.salt,
    iv: value.iv,
    tag: value.tag,
  }
}

const getNodeCrypto = (): typeof import('crypto') | null => {
  if (process.env.NODE_ENV === 'test') {
    return require('crypto') as typeof import('crypto')
  }
  return null
}

const assertScryptAvailable = (): typeof import('crypto') => {
  const nodeCrypto = getNodeCrypto()
  if (!nodeCrypto || typeof nodeCrypto.scryptSync !== 'function') {
    throw new ConnectionPackageCryptoError(
      'DECRYPTION_FAILED',
      'Synchronous scrypt is unavailable in this browser runtime; use encryptPackageAsync/decryptPackageAsync.',
    )
  }
  return nodeCrypto
}

/**
 * Encrypts a ConnectionPackage payload (`collections` + `connections`) with a user passphrase
 * using scrypt + AES-256-GCM. Only envelope metadata and counts stay in plaintext.
 */
export const encryptPackage = (pkg: ConnectionPackage, passphrase: string): EncryptedConnectionPackage => {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ConnectionPackageCryptoError('INVALID_PASSPHRASE', 'Passphrase is required')
  }
  if (/\s/.test(passphrase)) {
    throw new ConnectionPackageCryptoError('INVALID_PASSPHRASE', 'Passphrase cannot contain whitespace')
  }
  const nodeCrypto = assertScryptAvailable()
  const wire = normalizePackageForWire(pkg)
  validatePackage(wire)

  const salt = nodeCrypto.randomBytes(SALT_BYTES)
  const iv = nodeCrypto.randomBytes(IV_BYTES)
  const key = nodeCrypto.scryptSync(passphrase, salt, DEFAULT_SCRYPT_PARAMS.keyLength, {
    N: DEFAULT_SCRYPT_PARAMS.N,
    r: DEFAULT_SCRYPT_PARAMS.r,
    p: DEFAULT_SCRYPT_PARAMS.p,
  })
  const plaintext = Buffer.from(
    JSON.stringify({
      collections: wire.collections,
      connections: wire.connections,
    }),
    'utf8',
  )
  const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    format: CONNECTION_PACKAGE_FORMAT,
    formatVersion: CONNECTION_PACKAGE_VERSION,
    appVersion: wire.appVersion,
    exportedAt: wire.exportedAt,
    counts: { ...wire.counts },
    options: {
      ...wire.options,
      encrypted: true,
    },
    encryption: {
      scheme: 'aes-256-gcm',
      kdf: 'scrypt',
      kdfParams: { ...DEFAULT_SCRYPT_PARAMS },
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
    },
    payload: ciphertext.toString('base64'),
  }
}

/**
 * Decrypts an encrypted ConnectionPackage envelope using the user passphrase and validates
 * the decrypted payload before returning it.
 */
export const decryptPackage = (envelope: unknown, passphrase: string): ConnectionPackage => {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ConnectionPackageCryptoError('INVALID_PASSPHRASE', 'Passphrase is required')
  }
  if (!isObject(envelope)) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Encrypted package must be an object')
  }
  if (envelope.format !== CONNECTION_PACKAGE_FORMAT) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Unrecognized package format')
  }
  if (envelope.formatVersion !== CONNECTION_PACKAGE_VERSION) {
    throw new ConnectionPackageCryptoError(
      'INVALID_ENVELOPE',
      `Unsupported connection package version: ${String(envelope.formatVersion)}. Please upgrade MQTTX.`,
    )
  }
  if (!isObject(envelope.options) || envelope.options.encrypted !== true) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Package is not marked as encrypted')
  }
  if (!isStrictBase64(envelope.payload)) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Invalid encrypted payload')
  }
  const meta = validateEncryptionMeta(envelope.encryption)
  const nodeCrypto = assertScryptAvailable()
  const salt = Buffer.from(meta.salt, 'base64')
  const iv = Buffer.from(meta.iv, 'base64')
  const tag = Buffer.from(meta.tag, 'base64')
  const ciphertext = Buffer.from(envelope.payload, 'base64')

  let decrypted: Buffer
  try {
    const key = nodeCrypto.scryptSync(passphrase, salt, meta.kdfParams.keyLength, {
      N: meta.kdfParams.N,
      r: meta.kdfParams.r,
      p: meta.kdfParams.p,
      maxmem: 128 * meta.kdfParams.N * meta.kdfParams.r * 2,
    })
    const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    throw new ConnectionPackageCryptoError('DECRYPTION_FAILED', 'Passphrase is incorrect or the file is corrupted')
  }

  let parsedPayload: unknown
  try {
    parsedPayload = JSON.parse(decrypted.toString('utf8'))
  } catch {
    throw new ConnectionPackageCryptoError('DECRYPTION_FAILED', 'Passphrase is incorrect or the file is corrupted')
  }
  if (
    !isObject(parsedPayload) ||
    !Array.isArray(parsedPayload.collections) ||
    !Array.isArray(parsedPayload.connections)
  ) {
    throw new ConnectionPackageCryptoError('DECRYPTION_FAILED', 'Decrypted payload structure is invalid')
  }

  return parsePackage({
    format: envelope.format,
    formatVersion: envelope.formatVersion,
    appVersion: envelope.appVersion,
    exportedAt: envelope.exportedAt,
    counts: envelope.counts,
    options: {
      includesSecrets: envelope.options.includesSecrets,
      includesCertificates: envelope.options.includesCertificates,
      includesDrafts: envelope.options.includesDrafts,
      encrypted: false,
    },
    collections: parsedPayload.collections,
    connections: parsedPayload.connections,
  })
}

const mapNativeCryptoError = (
  error: unknown,
  fallbackCode: ConnectionPackageCryptoErrorCode,
): ConnectionPackageCryptoError => {
  if (error instanceof ConnectionPackageCryptoError) return error
  const message = error instanceof Error ? error.message : String(error)
  if (/passphrase.*(required|whitespace)/i.test(message)) {
    return new ConnectionPackageCryptoError('INVALID_PASSPHRASE', message)
  }
  if (/envelope|format|version|scrypt|salt|iv|tag|encrypted/i.test(message)) {
    return new ConnectionPackageCryptoError('INVALID_ENVELOPE', message)
  }
  return new ConnectionPackageCryptoError(fallbackCode, message || 'Connection package crypto operation failed')
}

/**
 * Encrypts a ConnectionPackage asynchronously via Tauri's native Rust implementation
 * when running inside Tauri, falling back to `encryptPackage` in Node/unit tests.
 */
export const encryptPackageAsync = async (
  pkg: ConnectionPackage,
  passphrase: string,
): Promise<EncryptedConnectionPackage> => {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ConnectionPackageCryptoError('INVALID_PASSPHRASE', 'Passphrase is required')
  }
  if (/\s/.test(passphrase)) {
    throw new ConnectionPackageCryptoError('INVALID_PASSPHRASE', 'Passphrase cannot contain whitespace')
  }
  if (!isTauri()) {
    return encryptPackage(pkg, passphrase)
  }
  const wire = normalizePackageForWire(pkg)
  validatePackage(wire)
  try {
    return await cryptoEncryptPackage<EncryptedConnectionPackage>(wire, passphrase)
  } catch (error) {
    throw mapNativeCryptoError(error, 'INVALID_ENVELOPE')
  }
}

/**
 * Decrypts an encrypted ConnectionPackage asynchronously via Tauri's native Rust
 * implementation when running inside Tauri, falling back to `decryptPackage` in Node/unit tests.
 */
export const decryptPackageAsync = async (envelope: unknown, passphrase: string): Promise<ConnectionPackage> => {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ConnectionPackageCryptoError('INVALID_PASSPHRASE', 'Passphrase is required')
  }
  if (!isObject(envelope)) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Encrypted package must be an object')
  }
  if (envelope.format !== CONNECTION_PACKAGE_FORMAT) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Unrecognized package format')
  }
  if (envelope.formatVersion !== CONNECTION_PACKAGE_VERSION) {
    throw new ConnectionPackageCryptoError(
      'INVALID_ENVELOPE',
      `Unsupported connection package version: ${String(envelope.formatVersion)}. Please upgrade MQTTX.`,
    )
  }
  if (!isObject(envelope.options) || envelope.options.encrypted !== true) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Package is not marked as encrypted')
  }
  if (!isStrictBase64(envelope.payload)) {
    throw new ConnectionPackageCryptoError('INVALID_ENVELOPE', 'Invalid encrypted payload')
  }
  validateEncryptionMeta(envelope.encryption)

  if (!isTauri()) {
    return decryptPackage(envelope, passphrase)
  }
  let decrypted: unknown
  try {
    decrypted = await cryptoDecryptPackage(envelope, passphrase)
  } catch (error) {
    throw mapNativeCryptoError(error, 'DECRYPTION_FAILED')
  }
  return parsePackage(decrypted)
}

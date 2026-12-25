import crypto from 'crypto'

const SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  keyLength: 32,
} as const

const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const MAX_KEY_CACHE_SIZE = 64

export interface MonitorEncryptedEnvelope {
  schemaVersion: 1
  encrypted: true
  alg: 'aes-256-gcm'
  kdf: 'scrypt'
  salt: string
  iv: string
  tag: string
  ciphertext: string
}

const keyCache = new Map<string, Buffer>()

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isStrictBase64 = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length === 0) return false
  if (value.length % 4 !== 0) return false
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false
  return true
}

/** Validates a monitor encryption/decryption passphrase (non-empty, no whitespace; no strength rules). */
export const validateMonitorPassphrase = (passphrase: unknown): string | null => {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    return 'Encryption key is required'
  }
  if (/\s/.test(passphrase)) {
    return 'Encryption key cannot contain spaces or whitespace'
  }
  return null
}

/** Generates a 16-byte random salt suitable for caching across a producer session. */
export const generateMonitorSalt = (): Buffer => crypto.randomBytes(SALT_BYTES)

/** Generates a URL-safe random passphrase with no whitespace or punctuation issues. */
export const generateRandomMonitorKey = (bytes = 18): string =>
  crypto.randomBytes(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Returns true if `value` matches the encrypted monitor wire envelope schema. */
export const isEncryptedMonitorEnvelope = (value: unknown): value is MonitorEncryptedEnvelope => {
  if (!isObject(value)) return false
  if (value.schemaVersion !== 1 || value.encrypted !== true) return false
  if (value.alg !== 'aes-256-gcm' || value.kdf !== 'scrypt') return false
  if (
    !isStrictBase64(value.salt) ||
    !isStrictBase64(value.iv) ||
    !isStrictBase64(value.tag) ||
    !isStrictBase64(value.ciphertext)
  ) {
    return false
  }
  if (Buffer.from(value.salt, 'base64').length !== SALT_BYTES) return false
  if (Buffer.from(value.iv, 'base64').length !== IV_BYTES) return false
  if (Buffer.from(value.tag, 'base64').length !== TAG_BYTES) return false
  return true
}

const deriveKey = (passphrase: string, salt: Buffer): Buffer => {
  const saltB64 = salt.toString('base64')
  const cacheKey = `${passphrase}\0${saltB64}`
  const cached = keyCache.get(cacheKey)
  if (cached) {
    // Refresh LRU order.
    keyCache.delete(cacheKey)
    keyCache.set(cacheKey, cached)
    return cached
  }
  const derived = crypto.scryptSync(passphrase, salt, SCRYPT_PARAMS.keyLength, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
  })
  if (keyCache.size >= MAX_KEY_CACHE_SIZE) {
    const oldestKey = keyCache.keys().next().value
    if (oldestKey !== undefined) {
      keyCache.delete(oldestKey)
    }
  }
  keyCache.set(cacheKey, derived)
  return derived
}

/** Encrypts a UTF-8 telemetry payload string using scrypt + AES-256-GCM with a fresh IV per message. */
export const encryptMonitorPayload = (
  plaintext: string,
  passphrase: string,
  sessionSalt?: Buffer,
): MonitorEncryptedEnvelope => {
  const err = validateMonitorPassphrase(passphrase)
  if (err) throw new Error(err)
  const salt = sessionSalt && sessionSalt.length === SALT_BYTES ? sessionSalt : generateMonitorSalt()
  const iv = crypto.randomBytes(IV_BYTES)
  const key = deriveKey(passphrase, salt)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    schemaVersion: 1,
    encrypted: true,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

/** Decrypts a `MonitorEncryptedEnvelope` into its original UTF-8 plaintext string. */
export const decryptMonitorPayload = (envelope: unknown, passphrase: string): string => {
  const err = validateMonitorPassphrase(passphrase)
  if (err) throw new Error(err)
  if (!isEncryptedMonitorEnvelope(envelope)) {
    throw new Error('Invalid encrypted monitor envelope')
  }
  const salt = Buffer.from(envelope.salt, 'base64')
  const iv = Buffer.from(envelope.iv, 'base64')
  const tag = Buffer.from(envelope.tag, 'base64')
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64')
  const key = deriveKey(passphrase, salt)

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('Decryption failed: invalid key or corrupted payload')
  }
}

/** Clears the in-memory derived key cache (used by unit tests). */
export const clearMonitorCryptoCache = (): void => {
  keyCache.clear()
}

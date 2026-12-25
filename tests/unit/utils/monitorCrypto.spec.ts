import { expect } from 'chai'
import {
  clearMonitorCryptoCache,
  decryptMonitorPayload,
  encryptMonitorPayload,
  generateMonitorSalt,
  generateRandomMonitorKey,
  isEncryptedMonitorEnvelope,
  validateMonitorPassphrase,
} from '@/utils/monitorCrypto'

describe('monitorCrypto', () => {
  afterEach(() => {
    clearMonitorCryptoCache()
  })

  it('validates passphrases with no strength requirement (non-empty and no whitespace only)', () => {
    expect(validateMonitorPassphrase('1')).to.equal(null)
    expect(validateMonitorPassphrase('abc123')).to.equal(null)
    expect(validateMonitorPassphrase('')).to.be.a('string')
    expect(validateMonitorPassphrase('   ')).to.be.a('string')
    expect(validateMonitorPassphrase('has space')).to.be.a('string')
    expect(validateMonitorPassphrase('has\ttab')).to.be.a('string')
    expect(validateMonitorPassphrase(null)).to.be.a('string')
  })

  it('generates URL-safe random passphrases that pass validation and differ per call', () => {
    const key1 = generateRandomMonitorKey()
    const key2 = generateRandomMonitorKey()
    expect(validateMonitorPassphrase(key1)).to.equal(null)
    expect(validateMonitorPassphrase(key2)).to.equal(null)
    expect(key1).to.not.equal(key2)
    expect(/^[A-Za-z0-9_-]+$/.test(key1)).to.equal(true)
  })

  it('round-trips encryption and decryption with fresh IVs per message', () => {
    const salt = generateMonitorSalt()
    const payload = JSON.stringify({ schemaVersion: 1, nodeId: 'mac-01', cpu: { usagePercent: 12.3, cores: 8 } })
    const env1 = encryptMonitorPayload(payload, 'secret', salt)
    const env2 = encryptMonitorPayload(payload, 'secret', salt)

    expect(isEncryptedMonitorEnvelope(env1)).to.equal(true)
    expect(isEncryptedMonitorEnvelope(env2)).to.equal(true)
    expect(env1.salt).to.equal(env2.salt)
    expect(env1.iv).to.not.equal(env2.iv)
    expect(env1.ciphertext).to.not.equal(env2.ciphertext)

    expect(decryptMonitorPayload(env1, 'secret')).to.equal(payload)
    expect(decryptMonitorPayload(env2, 'secret')).to.equal(payload)
  })

  it('rejects wrong passphrases and tampered ciphertexts or auth tags', () => {
    const env = encryptMonitorPayload('{"ok":true}', 'right-key')
    expect(() => decryptMonitorPayload(env, 'wrong-key')).to.throw(/Decryption failed/)

    const tamperedCt = {
      ...env,
      ciphertext: Buffer.from('tampered-data').toString('base64'),
    }
    expect(() => decryptMonitorPayload(tamperedCt, 'right-key')).to.throw(/Decryption failed/)

    const badTag = Buffer.from(env.tag, 'base64')
    badTag[0] ^= 0xff
    const tamperedTag = { ...env, tag: badTag.toString('base64') }
    expect(() => decryptMonitorPayload(tamperedTag, 'right-key')).to.throw(/Decryption failed/)
  })

  it('checks envelope structure strictly', () => {
    expect(isEncryptedMonitorEnvelope(null)).to.equal(false)
    expect(isEncryptedMonitorEnvelope({ schemaVersion: 1, encrypted: false })).to.equal(false)
    expect(
      isEncryptedMonitorEnvelope({
        schemaVersion: 1,
        encrypted: true,
        alg: 'aes-128-cbc',
        kdf: 'scrypt',
        salt: Buffer.alloc(16).toString('base64'),
        iv: Buffer.alloc(12).toString('base64'),
        tag: Buffer.alloc(16).toString('base64'),
        ciphertext: Buffer.from('abc').toString('base64'),
      }),
    ).to.equal(false)
    expect(
      isEncryptedMonitorEnvelope({
        schemaVersion: 1,
        encrypted: true,
        alg: 'aes-256-gcm',
        kdf: 'scrypt',
        salt: Buffer.alloc(8).toString('base64'),
        iv: Buffer.alloc(12).toString('base64'),
        tag: Buffer.alloc(16).toString('base64'),
        ciphertext: Buffer.from('abc').toString('base64'),
      }),
    ).to.equal(false)
  })
})

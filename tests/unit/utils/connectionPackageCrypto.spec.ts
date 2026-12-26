import { expect } from 'chai'
import { buildPackage } from '@/utils/connectionPackage'
import { ConnectionPackageCryptoError, decryptPackage, encryptPackage } from '@/utils/connectionPackageCrypto'

const samplePackage = () =>
  buildPackage({
    collections: [{ id: 'col-1', name: 'Secret Group', isCollection: true, parentId: null, orderId: 0 }],
    connections: [
      {
        id: 'conn-1',
        name: 'Prod Broker',
        clientId: 'mqttx_prod',
        host: 'broker.example.com',
        port: 8883,
        protocol: 'mqtts',
        clean: true,
        keepalive: 60,
        connectTimeout: 10,
        reconnect: true,
        reconnectPeriod: 4000,
        username: 'prod',
        password: 'super-secret-password',
        path: '',
        certType: 'server',
        ssl: true,
        ca: '',
        cert: '',
        key: '',
        mqttVersion: '5.0',
        unreadMessageCount: 0,
        isCollection: false,
        parentId: 'col-1',
        createAt: '2026-01-01 00:00:00',
        updateAt: '2026-01-01 00:00:00',
        subscriptions: [{ topic: 'prod/#', qos: 1, disabled: false, createAt: '2026-01-01 00:00:00' }],
        properties: { authenticationData: Buffer.from('auth-bytes', 'utf8') },
        will: {
          lastWillTopic: 'lwt',
          lastWillPayload: 'offline',
          lastWillQos: 1,
          lastWillRetain: true,
          properties: { correlationData: Buffer.from('corr-bytes', 'utf8') },
        },
      },
    ],
  })

describe('connectionPackageCrypto', () => {
  it('encrypts the entire payload and round-trips with the right passphrase', () => {
    const pkg = samplePackage()
    const encrypted = encryptPackage(pkg, 'correct-horse-battery')

    expect(encrypted.options.encrypted).to.equal(true)
    expect(encrypted.counts).to.deep.equal(pkg.counts)
    expect(encrypted).to.not.have.property('connections')
    expect(encrypted).to.not.have.property('collections')
    expect(encrypted.payload).to.not.include('super-secret-password')
    expect(encrypted.payload).to.not.include('Secret Group')

    const decrypted = decryptPackage(encrypted, 'correct-horse-battery')
    expect(decrypted.options.encrypted).to.equal(false)
    expect(decrypted.collections[0].name).to.equal('Secret Group')
    expect(decrypted.connections[0].password).to.equal('super-secret-password')
    expect((decrypted.connections[0].properties?.authenticationData as Buffer | undefined)?.toString('utf8')).to.equal(
      'auth-bytes',
    )
    expect(
      (decrypted.connections[0].will?.properties?.correlationData as Buffer | undefined)?.toString('utf8'),
    ).to.equal('corr-bytes')
  })

  it('produces different ciphertext for identical plaintext via random salt and iv', () => {
    const pkg = samplePackage()
    const first = encryptPackage(pkg, 'same-passphrase')
    const second = encryptPackage(pkg, 'same-passphrase')

    expect(first.encryption.salt).to.not.equal(second.encryption.salt)
    expect(first.encryption.iv).to.not.equal(second.encryption.iv)
    expect(first.payload).to.not.equal(second.payload)
  })

  it('rejects wrong passphrase, tampered tag, and tampered ciphertext', () => {
    const encrypted = encryptPackage(samplePackage(), 'right-passphrase')

    for (const [label, envelope, pass] of [
      ['wrong passphrase', encrypted, 'wrong-passphrase'],
      [
        'tampered tag',
        {
          ...encrypted,
          encryption: {
            ...encrypted.encryption,
            tag: Buffer.from(
              Buffer.from(encrypted.encryption.tag, 'base64').map((byte, idx) => (idx === 0 ? byte ^ 0xff : byte)),
            ).toString('base64'),
          },
        },
        'right-passphrase',
      ],
      [
        'tampered payload',
        {
          ...encrypted,
          payload: Buffer.from(
            Buffer.from(encrypted.payload, 'base64').map((byte, idx) => (idx === 0 ? byte ^ 0xff : byte)),
          ).toString('base64'),
        },
        'right-passphrase',
      ],
    ] as const) {
      let caught: unknown
      try {
        decryptPackage(envelope, pass)
      } catch (err) {
        caught = err
      }
      expect(caught, label).to.be.instanceOf(ConnectionPackageCryptoError)
      expect((caught as ConnectionPackageCryptoError).code).to.equal('DECRYPTION_FAILED')
    }
  })

  it('rejects empty or whitespace-containing passphrases when encrypting', () => {
    const pkg = samplePackage()
    for (const badPassphrase of ['', '   ', 'pass word', ' pass', 'pass\t']) {
      let caught: unknown
      try {
        encryptPackage(pkg, badPassphrase)
      } catch (err) {
        caught = err
      }
      expect(caught, JSON.stringify(badPassphrase)).to.be.instanceOf(ConnectionPackageCryptoError)
      expect((caught as ConnectionPackageCryptoError).code).to.equal('INVALID_PASSPHRASE')
    }
  })

  it('rejects unsafe scrypt parameters and invalid envelopes', () => {
    const encrypted = encryptPackage(samplePackage(), 'right-passphrase')
    expect(() =>
      decryptPackage(
        {
          ...encrypted,
          encryption: {
            ...encrypted.encryption,
            kdfParams: { N: 1024 * 1024 * 64, r: 8, p: 1, keyLength: 32 },
          },
        },
        'right-passphrase',
      ),
    ).to.throw(ConnectionPackageCryptoError)
  })
})

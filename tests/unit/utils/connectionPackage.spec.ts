import { expect } from 'chai'
import {
  CONNECTION_PACKAGE_FORMAT,
  CONNECTION_PACKAGE_VERSION,
  buildPackage,
  decodeBinary,
  detectPackageFormat,
  encodeBinary,
  isConnectionPackage,
  parsePackage,
  serializePackage,
  validatePackage,
} from '@/utils/connectionPackage'

const makeConnection = (overrides: Record<string, any> = {}): ConnectionModel =>
  ({
    id: 'conn-1',
    name: 'Local Broker',
    clientId: 'mqttx_1234',
    host: '127.0.0.1',
    port: 1883,
    protocol: 'mqtt',
    clean: true,
    keepalive: 60,
    connectTimeout: 10,
    reconnect: true,
    reconnectPeriod: 4000,
    username: 'admin',
    password: 'secret-password',
    path: '',
    certType: '',
    ssl: false,
    ca: '',
    cert: '',
    key: '',
    mqttVersion: '5.0',
    unreadMessageCount: 42,
    isCollection: false,
    parentId: 'col-1',
    createAt: '2026-01-01 08:00:00',
    updateAt: '2026-01-01 08:00:00',
    messages: [
      {
        id: 'msg-1',
        topic: 'a/b',
        payload: 'hi',
        qos: 0,
        retain: false,
        out: false,
        createAt: '2026-01-01 08:00:00:000',
      },
    ],
    subscriptions: [
      {
        id: 'sub-1',
        topic: 'sensor/#',
        qos: 1,
        disabled: false,
        alias: 'Sensors',
        createAt: '2026-01-01 08:00:00',
      },
    ],
    will: {
      id: 'will-1',
      lastWillTopic: 'status/offline',
      lastWillPayload: 'bye',
      lastWillPayloadType: 'Plaintext',
      lastWillQos: 0,
      lastWillRetain: false,
      properties: {
        contentType: 'text/plain',
        correlationData: Buffer.from('will-correl', 'utf8'),
      },
    },
    properties: {
      sessionExpiryInterval: 0,
      authenticationMethod: 'SCRAM-SHA-256',
      authenticationData: Buffer.from('secret-auth', 'utf8'),
    },
    ...overrides,
  }) as ConnectionModel

const makeCollection = (overrides: Record<string, any> = {}) => ({
  id: 'col-1',
  name: 'Production',
  isCollection: true as const,
  parentId: null,
  orderId: 0,
  ...overrides,
})

describe('connectionPackage', () => {
  it('round-trips Buffer binary fields cleanly without [object Object]', () => {
    const pkg = buildPackage({
      collections: [makeCollection()],
      connections: [
        makeConnection({
          publishDraft: { topic: 'cmd/1', qos: 0, retain: false, payload: '{}', payloadType: 'JSON' },
          publishProperties: { contentType: 'application/json', correlationData: Buffer.from('pub-correl', 'utf8') },
        }),
      ],
    })

    const json = serializePackage(pkg)
    const raw = JSON.parse(json)
    expect(raw.connections[0].properties.authenticationData).to.deep.equal({
      $binary: Buffer.from('secret-auth', 'utf8').toString('base64'),
    })
    expect(raw.connections[0].will.properties.correlationData).to.deep.equal({
      $binary: Buffer.from('will-correl', 'utf8').toString('base64'),
    })
    expect(raw.connections[0].publishProperties.correlationData).to.deep.equal({
      $binary: Buffer.from('pub-correl', 'utf8').toString('base64'),
    })
    expect(raw.connections[0]).to.not.have.property('messages')
    expect(raw.connections[0].unreadMessageCount).to.equal(0)
    expect(raw.connections[0].subscriptions[0]).to.not.have.property('id')
    expect(raw.connections[0].will).to.not.have.property('id')

    const parsed = parsePackage(json)
    const authData = parsed.connections[0].properties?.authenticationData
    const willCorrel = parsed.connections[0].will?.properties?.correlationData
    const pubCorrel = parsed.connections[0].publishProperties?.correlationData

    expect(Buffer.isBuffer(authData)).to.equal(true)
    expect((authData as Buffer).toString('utf8')).to.equal('secret-auth')
    expect(Buffer.isBuffer(willCorrel)).to.equal(true)
    expect((willCorrel as Buffer).toString('utf8')).to.equal('will-correl')
    expect(Buffer.isBuffer(pubCorrel)).to.equal(true)
    expect((pubCorrel as Buffer).toString('utf8')).to.equal('pub-correl')
  })

  it('redacts password, authData, and certificate private key when includeSecrets is false', () => {
    const pkg = buildPackage({
      collections: [makeCollection()],
      connections: [
        makeConnection({
          certType: 'self',
          ssl: true,
          ca: '/tmp/ca.pem',
          key: '/tmp/client.key',
          certificates: {
            ca: { fileName: 'ca.pem', content: Buffer.from('CA').toString('base64'), sourcePath: '/tmp/ca.pem' },
            cert: null,
            key: {
              fileName: 'client.key',
              content: Buffer.from('KEY').toString('base64'),
              sourcePath: '/tmp/client.key',
            },
          },
        }),
      ],
      options: { includeSecrets: false },
    })

    expect(pkg.options.includesSecrets).to.equal(false)
    expect(pkg.connections[0].password).to.equal(null)
    expect(pkg.connections[0].properties?.authenticationData).to.equal(null)
    expect(pkg.connections[0].certificates?.key?.content).to.equal(null)
    expect(pkg.connections[0].certificates?.ca?.content).to.equal(Buffer.from('CA').toString('base64'))
    expect(pkg.counts.redactedSecrets).to.equal(3)
  })

  it('encodes and decodes binary helpers and rejects raw Node Buffer JSON objects', () => {
    expect(encodeBinary(null)).to.equal(null)
    expect(encodeBinary(undefined)).to.equal(undefined)
    expect(decodeBinary(null)).to.equal(null)
    expect(decodeBinary(undefined)).to.equal(undefined)
    expect(encodeBinary(Buffer.from('abc'))).to.deep.equal({ $binary: 'YWJj' })
    expect(decodeBinary({ $binary: 'YWJj' })?.toString('utf8')).to.equal('abc')
    expect(() => decodeBinary({ type: 'Buffer', data: [97, 98, 99] })).to.throw(/Invalid binary encoding/)
    expect(() => decodeBinary({ $binary: 'not!base64!' })).to.throw(/Invalid base64/)
  })

  it('detects package formats accurately', () => {
    const pkg = buildPackage({ collections: [makeCollection()], connections: [makeConnection()] })
    expect(detectPackageFormat(pkg)).to.equal('connection-package')
    expect(isConnectionPackage(pkg)).to.equal(true)
    expect(detectPackageFormat([{ id: '1' }])).to.equal('legacy-backup')
    expect(isConnectionPackage([{ id: '1' }])).to.equal(false)
    expect(detectPackageFormat({ format: CONNECTION_PACKAGE_FORMAT, formatVersion: 99 })).to.equal(
      'unsupported-version',
    )
    expect(
      detectPackageFormat({
        format: CONNECTION_PACKAGE_FORMAT,
        formatVersion: CONNECTION_PACKAGE_VERSION,
        options: { encrypted: true },
      }),
    ).to.equal('encrypted-connection-package')
    expect(detectPackageFormat({ hello: 'world' })).to.equal('unknown')
  })

  it('rejects duplicate IDs, missing parents, cycles, count mismatch, bad base64, and future versions', () => {
    const valid = buildPackage({ collections: [makeCollection()], connections: [makeConnection()] })

    expect(() => validatePackage({ ...valid, formatVersion: 2 })).to.throw(/Unsupported connection package version/)
    expect(() => validatePackage({ ...valid, counts: { ...valid.counts, connections: 9 } })).to.throw(/count mismatch/)

    const dup = buildPackage({
      collections: [makeCollection()],
      connections: [makeConnection({ id: 'same' }), makeConnection({ id: 'same', name: 'Other' })],
    })
    expect(() => validatePackage(dup)).to.throw(/duplicate/i)

    const missingParent = buildPackage({
      collections: [makeCollection()],
      connections: [makeConnection({ parentId: 'missing' })],
    })
    expect(() => validatePackage(missingParent)).to.throw(/Missing connection parent/)

    const cyclic = buildPackage({
      collections: [makeCollection({ id: 'a', parentId: 'b' }), makeCollection({ id: 'b', parentId: 'a' })],
      connections: [],
    })
    expect(() => validatePackage(cyclic)).to.throw(/Cyclic collection hierarchy/)

    const badCert = JSON.parse(serializePackage(valid))
    badCert.connections[0].certificates = {
      ca: { fileName: 'ca.pem', sourcePath: '/ca.pem', content: '***invalid***' },
      cert: null,
      key: null,
    }
    expect(() => validatePackage(badCert)).to.throw(/Invalid certificate base64/)

    const rawBuf = JSON.parse(serializePackage(valid))
    rawBuf.connections[0].properties.authenticationData = { type: 'Buffer', data: [1, 2, 3] }
    expect(() => validatePackage(rawBuf)).to.throw(/Invalid binary encoding/)
  })
})

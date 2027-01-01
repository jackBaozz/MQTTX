import 'reflect-metadata'
import { expect } from 'chai'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { app } from 'electron'
import { Container } from 'typedi'
import { Connection, createConnection, useContainer } from 'typeorm'
import ORMConfig from '@/database/database.config'
import ConnectionEntity from '@/database/models/ConnectionEntity'
import CollectionEntity from '@/database/models/CollectionEntity'
import WillEntity from '@/database/models/WillEntity'
import SubscriptionEntity from '@/database/models/SubscriptionEntity'
import MessageEntity from '@/database/models/MessageEntity'
import TopicNodeEntity from '@/database/models/TopicNodeEntity'
import DashboardEntity from '@/database/models/DashboardEntity'
import WidgetEntity from '@/database/models/WidgetEntity'
import ConnectionTransferService from '@/database/services/ConnectionTransferService'
import { buildPackage, parsePackage, serializePackage } from '@/utils/connectionPackage'

describe('ConnectionTransferService (SQLite)', () => {
  let connection: Connection
  let service: ConnectionTransferService
  let tempDir: string
  let originalGetPath: typeof app.getPath

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-transfer-test-'))
    originalGetPath = app.getPath
    app.getPath = () => tempDir

    useContainer(Container)
    connection = await createConnection({
      ...ORMConfig,
      name: `transfer-${Date.now()}-${Math.random()}`,
      database: ':memory:',
      synchronize: true,
      migrationsRun: false,
    } as never)
    await connection.query('PRAGMA foreign_keys = ON')

    service = new ConnectionTransferService(
      connection.getRepository(ConnectionEntity),
      connection.getRepository(CollectionEntity),
    )
  })

  afterEach(async () => {
    if (connection?.isConnected) {
      await connection.close()
    }
    app.getPath = originalGetPath
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  const seedFullConnection = async () => {
    const colRepo = connection.getRepository(CollectionEntity)
    const connRepo = connection.getRepository(ConnectionEntity)
    const willRepo = connection.getRepository(WillEntity)
    const subRepo = connection.getRepository(SubscriptionEntity)
    const msgRepo = connection.getRepository(MessageEntity)
    const topicRepo = connection.getTreeRepository(TopicNodeEntity)
    const dashRepo = connection.getRepository(DashboardEntity)
    const widgetRepo = connection.getRepository(WidgetEntity)

    const caPath = path.join(tempDir, 'ca.pem')
    const keyPath = path.join(tempDir, 'client.key')
    fs.writeFileSync(caPath, '---CA-CONTENT---')
    fs.writeFileSync(keyPath, '---KEY-CONTENT---')

    const parentCol = await colRepo.save({ id: 'col-root', name: 'Root', isCollection: true, orderId: 0 })
    const childCol = await colRepo.save({
      id: 'col-child',
      name: 'Child',
      isCollection: true,
      parent: parentCol,
      orderId: 1,
    })

    const will = await willRepo.save({
      id: 'will-1',
      lastWillTopic: 'status/offline',
      lastWillPayload: 'bye',
      lastWillPayloadType: 'Plaintext',
      lastWillQos: 1,
      lastWillRetain: true,
      correlationData: 'will-corr',
      userProperties: JSON.stringify({ reason: 'drop' }),
    })

    const conn = await connRepo.save({
      id: 'conn-1',
      name: 'Primary',
      clientId: 'cid-primary',
      clean: true,
      protocol: 'mqtts',
      host: '127.0.0.1',
      port: 8883,
      keepalive: 60,
      connectTimeout: 10,
      reconnect: true,
      reconnectPeriod: 4000,
      username: 'alice',
      password: 'alice-password',
      path: '',
      certType: 'self',
      ssl: true,
      ca: caPath,
      cert: '',
      key: keyPath,
      mqttVersion: '5.0',
      unreadMessageCount: 7,
      isCollection: false,
      parentId: childCol.id,
      orderId: 3,
      authenticationMethod: 'SCRAM',
      authenticationData: 'auth-secret',
      will,
      pushMessage: { topic: 'cmd/1', qos: 1, retain: true, payload: '{"ok":true}', payloadType: 'JSON' },
      pushPropsContentType: 'application/json',
      pushPropsCorrelationData: 'pub-corr',
      pushPropsUserProperties: JSON.stringify({ env: 'prod' }),
      createAt: '2026-01-01 00:00:00',
      updateAt: '2026-01-01 00:00:00',
    })

    await subRepo.save({
      id: 'sub-1',
      topic: 'sensor/#',
      qos: 1,
      disabled: false,
      alias: 'Sensors',
      connectionId: conn.id,
      userProperties: JSON.stringify({ tag: 'v1' }),
      createAt: '2026-01-01 00:00:00',
    })

    const message = await msgRepo.save({
      id: 'msg-1',
      topic: 'sensor/1',
      payload: '25',
      qos: 0,
      retain: false,
      out: false,
      connectionId: conn.id,
      createAt: '2026-01-01 00:00:01:000',
    })

    await topicRepo.save({
      id: 'conn-1_sensor',
      label: 'sensor',
      messageCount: 1,
      subTopicCount: 0,
      connection: conn,
      message,
    })

    const dashboard = await dashRepo.save({ id: 'dash-1', name: 'Ops' })
    await widgetRepo.save({
      id: 'widget-1',
      dashboardId: dashboard.id,
      dashboard,
      x: 0,
      y: 0,
      w: 2,
      h: 2,
      type: 'BigNumber',
      connectionId: conn.id,
      fallbackValue: 0,
    })

    return { caPath, keyPath }
  }

  it('exports full config with ancestors, drafts, pushProps, certs, binary fields, and excludes messages', async () => {
    const { caPath, keyPath } = await seedFullConnection()
    fs.unlinkSync(keyPath) // Simulate missing key file on export host.

    const pkg = await service.buildConnectionPackage(['conn-1'], {
      includeSecrets: true,
      includeCertificates: true,
      includeDrafts: true,
    })

    expect(pkg.counts).to.deep.equal({ collections: 2, connections: 1, subscriptions: 1 })
    expect(pkg.collections.map((c) => c.id)).to.deep.equal(['col-root', 'col-child'])
    const exported = pkg.connections[0]
    expect(exported).to.not.have.property('messages')
    expect(exported.password).to.equal('alice-password')
    expect(exported.unreadMessageCount).to.equal(0)
    expect(exported.publishDraft).to.deep.equal({
      topic: 'cmd/1',
      qos: 1,
      retain: true,
      payload: '{"ok":true}',
      payloadType: 'JSON',
    })
    expect(exported.publishProperties?.contentType).to.equal('application/json')
    expect(exported.will?.properties?.userProperties).to.deep.equal({ reason: 'drop' })
    expect(exported.certificates?.ca?.content).to.equal(fs.readFileSync(caPath).toString('base64'))
    expect(exported.certificates?.key?.missing).to.equal(true)
    expect(exported.certificates?.key?.content).to.equal(null)

    const roundTripped = parsePackage(serializePackage(pkg))
    expect(
      (roundTripped.connections[0].properties?.authenticationData as Buffer | undefined)?.toString('utf8'),
    ).to.equal('auth-secret')
    expect(
      (roundTripped.connections[0].will?.properties?.correlationData as Buffer | undefined)?.toString('utf8'),
    ).to.equal('will-corr')
    expect(
      (roundTripped.connections[0].publishProperties?.correlationData as Buffer | undefined)?.toString('utf8'),
    ).to.equal('pub-corr')
  })

  it('appends the same package twice with unique names, new clientIds, managed certs, and no child ID conflicts', async () => {
    await seedFullConnection()
    const pkg = await service.buildConnectionPackage(undefined, {
      includeSecrets: true,
      includeCertificates: true,
      includeDrafts: true,
    })

    pkg.connections[0].certificates!.cert = {
      ...pkg.connections[0].certificates!.ca!,
      content: Buffer.from('CLIENT').toString('base64'),
    }
    const progressValues: number[] = []
    const res1 = await service.importPackage(pkg, { mode: 'append-all', regenerateClientId: true }, (p) =>
      progressValues.push(p),
    )
    const res2 = await service.importPackage(pkg, { mode: 'append-all', regenerateClientId: true })

    expect(res1.added).to.equal(1)
    expect(res2.added).to.equal(1)
    expect(progressValues[progressValues.length - 1]).to.equal(1)

    const all = await connection
      .getRepository(ConnectionEntity)
      .createQueryBuilder('cn')
      .addSelect('cn.pushMessage')
      .leftJoinAndSelect('cn.subscriptions', 'sub')
      .leftJoinAndSelect('cn.will', 'will')
      .getMany()
    expect(all).to.have.length(3)
    expect(all.map((c) => c.name).sort()).to.deep.equal(['Primary', 'Primary (2)', 'Primary (3)'])

    const imported = all.find((c) => c.id === res1.addedIds[0])!
    expect(imported.clientId).to.not.equal('cid-primary')
    expect(imported.authenticationData).to.equal('auth-secret')
    expect(imported.will?.correlationData).to.equal('will-corr')
    expect(imported.will?.userProperties).to.equal(JSON.stringify({ reason: 'drop' }))
    expect(imported.pushMessage?.topic).to.equal('cmd/1')
    expect(imported.pushPropsCorrelationData).to.equal('pub-corr')
    expect(imported.subscriptions).to.have.length(1)
    expect(imported.ca.startsWith(path.join(tempDir, 'MQTTX', 'certs', imported.id!))).to.equal(true)
    expect(fs.readFileSync(imported.cert, 'utf8')).to.equal('CLIENT')
    expect(fs.readFileSync(imported.ca, 'utf8')).to.equal('---CA-CONTENT---')
    if (process.platform !== 'win32') {
      expect(fs.statSync(imported.key).mode & 0o777).to.equal(0o600)
    }

    // Original connection remains untouched.
    const original = all.find((c) => c.id === 'conn-1')!
    expect(original.clientId).to.equal('cid-primary')
    expect(original.unreadMessageCount).to.equal(7)
    expect(original.orderId).to.equal(3)
  })

  it('overwrites by name keeping local ID, widget reference, messages, and clears will safely without cascading', async () => {
    await seedFullConnection()

    const incoming = buildPackage({
      collections: [],
      connections: [
        {
          id: 'different-id',
          name: 'Primary',
          clientId: 'new-cid',
          host: '192.168.1.50',
          port: 1884,
          protocol: 'mqtt',
          clean: false,
          keepalive: 30,
          connectTimeout: 5,
          reconnect: false,
          reconnectPeriod: 1000,
          username: 'bob',
          password: 'bob-password',
          path: '',
          certType: '',
          ssl: false,
          ca: '',
          cert: '',
          key: '',
          mqttVersion: '5.0',
          unreadMessageCount: 0,
          isCollection: false,
          parentId: null,
          createAt: '2026-02-01 00:00:00',
          updateAt: '2026-02-01 00:00:00',
          subscriptions: [{ topic: 'updated/#', qos: 2, disabled: false, createAt: '2026-02-01 00:00:00' }],
          // No will -> must clear existing will without CASCADE-deleting the connection.
        },
      ],
    })

    const preview = await service.previewImport(incoming, 'overwrite')
    expect(preview[0]).to.deep.include({ action: 'overwrite', targetId: 'conn-1', matchReason: 'name' })

    const failure = await service
      .importPackage(incoming, { mode: 'overwrite', confirmedOverwrites: [] })
      .catch((e: Error) => e.message)
    expect(failure).to.include('Import targets changed')
    const result = await service.importPackage(incoming, {
      mode: 'overwrite',
      clearMessages: false,
      confirmedOverwrites: [{ sourceId: preview[0].sourceId, targetId: 'conn-1' }],
    })
    expect(result.overwritten).to.equal(1)
    expect(result.overwrittenIds).to.deep.equal(['conn-1'])

    const updated = await connection
      .getRepository(ConnectionEntity)
      .createQueryBuilder('cn')
      .leftJoinAndSelect('cn.will', 'will')
      .leftJoinAndSelect('cn.subscriptions', 'sub')
      .where('cn.id = :id', { id: 'conn-1' })
      .getOne()

    expect(updated).to.not.equal(undefined)
    expect(updated!.host).to.equal('192.168.1.50')
    expect(updated!.password).to.equal('bob-password')
    expect(updated!.will).to.equal(null)
    expect(updated!.subscriptions.map((s) => s.topic)).to.deep.equal(['updated/#'])
    expect(updated!.orderId).to.equal(3)
    expect(updated!.unreadMessageCount).to.equal(7)
    expect(await connection.getRepository(WillEntity).count()).to.equal(0)
    expect(await connection.getRepository(MessageEntity).count({ connectionId: 'conn-1' })).to.equal(1)
    expect(await connection.getRepository(TopicNodeEntity).count()).to.equal(1)
    expect((await connection.getRepository(WidgetEntity).findOne('widget-1'))?.connectionId).to.equal('conn-1')

    // Now clear messages and topic nodes explicitly on overwrite.
    await service.importPackage(incoming, { mode: 'overwrite', clearMessages: true })
    expect(await connection.getRepository(MessageEntity).count({ connectionId: 'conn-1' })).to.equal(0)
    expect(await connection.getRepository(TopicNodeEntity).count()).to.equal(0)
  })

  it('supports unified smart merge: overwrites checked matches, adds checked new rows, and skips unchecked matches', async () => {
    await seedFullConnection()
    await connection.getRepository(ConnectionEntity).save({
      id: 'conn-2',
      name: 'Secondary',
      clientId: 'cid-secondary',
      clean: true,
      protocol: 'mqtt',
      host: '127.0.0.2',
      port: 1883,
      keepalive: 60,
      connectTimeout: 10,
      reconnect: true,
      reconnectPeriod: 4000,
      username: '',
      password: 'keep-password',
      path: '',
      certType: '',
      ssl: false,
      ca: '',
      cert: '',
      key: '',
      mqttVersion: '5.0',
      unreadMessageCount: 0,
      isCollection: false,
      parentId: null,
      createAt: '2026-01-01 00:00:00',
      updateAt: '2026-01-01 00:00:00',
    })

    const incoming = buildPackage({
      collections: [],
      connections: [
        {
          id: 'conn-1',
          name: 'Primary',
          clientId: 'cid-primary',
          host: '192.168.10.1',
          port: 1883,
          protocol: 'mqtt',
          clean: true,
          keepalive: 60,
          connectTimeout: 10,
          reconnect: true,
          reconnectPeriod: 4000,
          username: '',
          password: 'new-password',
          path: '',
          certType: '',
          ssl: false,
          ca: '',
          cert: '',
          key: '',
          mqttVersion: '5.0',
          unreadMessageCount: 0,
          isCollection: false,
          parentId: null,
          createAt: '2026-02-01 00:00:00',
          updateAt: '2026-02-01 00:00:00',
          subscriptions: [],
        },
        {
          id: 'conn-2',
          name: 'Secondary',
          clientId: 'cid-secondary',
          host: '192.168.10.2',
          port: 1883,
          protocol: 'mqtt',
          clean: true,
          keepalive: 60,
          connectTimeout: 10,
          reconnect: true,
          reconnectPeriod: 4000,
          username: '',
          password: 'should-not-apply',
          path: '',
          certType: '',
          ssl: false,
          ca: '',
          cert: '',
          key: '',
          mqttVersion: '5.0',
          unreadMessageCount: 0,
          isCollection: false,
          parentId: null,
          createAt: '2026-02-01 00:00:00',
          updateAt: '2026-02-01 00:00:00',
          subscriptions: [],
        },
        {
          id: 'conn-new',
          name: 'Brand New',
          clientId: 'orig-new-cid',
          host: '192.168.10.3',
          port: 1883,
          protocol: 'mqtt',
          clean: true,
          keepalive: 60,
          connectTimeout: 10,
          reconnect: true,
          reconnectPeriod: 4000,
          username: '',
          password: '',
          path: '',
          certType: '',
          ssl: false,
          ca: '',
          cert: '',
          key: '',
          mqttVersion: '5.0',
          unreadMessageCount: 0,
          isCollection: false,
          parentId: null,
          createAt: '2026-02-01 00:00:00',
          updateAt: '2026-02-01 00:00:00',
          subscriptions: [],
        },
      ],
    })

    const selectedIds = ['conn-1', 'conn-new']
    const preview = await service.previewImport(incoming, 'overwrite', { selectedIds })
    expect(preview.map((row) => row.action)).to.deep.equal(['overwrite', 'skip', 'add'])

    const result = await service.importPackage(incoming, {
      mode: 'overwrite',
      selectedIds,
      regenerateClientId: true,
      clearMessages: false,
    })
    expect(result.overwritten).to.equal(1)
    expect(result.added).to.equal(1)
    expect(result.skipped).to.equal(1)

    const connRepo = connection.getRepository(ConnectionEntity)
    const conn1 = await connRepo.findOne('conn-1')
    const conn2 = await connRepo.findOne('conn-2')
    const connNew = await connRepo.findOne({ where: { name: 'Brand New' } })

    expect(conn1?.host).to.equal('192.168.10.1')
    expect(conn1?.password).to.equal('new-password')
    expect(conn2?.host).to.equal('127.0.0.2')
    expect(conn2?.password).to.equal('keep-password')
    expect(connNew).to.not.equal(undefined)
    expect(connNew?.clientId).to.not.equal('orig-new-cid')
  })

  it('rolls back entire transaction and certificate writes when overwriting an active connection', async () => {
    await seedFullConnection()

    const incoming = buildPackage({
      collections: [],
      connections: [
        {
          id: 'new-before-fail',
          name: 'Temp New',
          clientId: 'tmp-cid',
          host: '127.0.0.1',
          port: 1883,
          protocol: 'mqtt',
          clean: true,
          keepalive: 60,
          connectTimeout: 10,
          reconnect: true,
          reconnectPeriod: 4000,
          username: '',
          password: '',
          path: '',
          certType: 'self',
          ssl: true,
          ca: '/ca.pem',
          cert: '',
          key: '',
          mqttVersion: '5.0',
          unreadMessageCount: 0,
          isCollection: false,
          parentId: null,
          createAt: '2026-01-01 00:00:00',
          updateAt: '2026-01-01 00:00:00',
          subscriptions: [],
          certificates: {
            ca: { fileName: 'ca.pem', content: Buffer.from('TMP-CA').toString('base64'), sourcePath: '/ca.pem' },
            cert: null,
            key: null,
          },
        },
        {
          id: 'conn-1',
          name: 'Primary',
          clientId: 'cid-primary',
          host: '127.0.0.1',
          port: 8883,
          protocol: 'mqtt',
          clean: true,
          keepalive: 60,
          connectTimeout: 10,
          reconnect: true,
          reconnectPeriod: 4000,
          username: '',
          password: '',
          path: '',
          certType: '',
          ssl: false,
          ca: '',
          cert: '',
          key: '',
          mqttVersion: '5.0',
          unreadMessageCount: 0,
          isCollection: false,
          parentId: null,
          createAt: '2026-01-01 00:00:00',
          updateAt: '2026-01-01 00:00:00',
          subscriptions: [],
        },
      ],
    })

    let caught: Error | undefined
    try {
      await service.importPackage(incoming, { mode: 'overwrite', activeConnectionIds: ['conn-1'] })
    } catch (err) {
      caught = err as Error
    }
    expect(caught?.message).to.match(/active connection/i)
    expect(await connection.getRepository(ConnectionEntity).count()).to.equal(1)
    expect(fs.existsSync(path.join(tempDir, 'MQTTX', 'certs', 'new-before-fail', 'ca', 'ca.pem'))).to.equal(false)
  })
})

import { expect } from 'chai'
import { buildPackage } from '@/utils/connectionPackage'
import {
  LocalSnapshot,
  buildLocalIndex,
  collectAncestorCollectionIds,
  makeUniqueName,
  planImport,
  remapIds,
  resolveMatch,
} from '@/utils/connectionPackageMatch'

const baseConn = (overrides: Record<string, any> = {}) => ({
  id: 'incoming-1',
  name: 'Alpha',
  clientId: 'client-a',
  host: '127.0.0.1',
  port: 1883,
  protocol: 'mqtt' as const,
  clean: true,
  keepalive: 60,
  connectTimeout: 10,
  reconnect: true,
  reconnectPeriod: 4000,
  username: '',
  password: '',
  path: '',
  certType: '' as const,
  ssl: false,
  ca: '',
  cert: '',
  key: '',
  mqttVersion: '5.0',
  unreadMessageCount: 0,
  isCollection: false as const,
  parentId: null as string | null,
  createAt: '2026-01-01 00:00:00',
  updateAt: '2026-01-01 00:00:00',
  subscriptions: [],
  ...overrides,
})

describe('connectionPackageMatch', () => {
  const snapshot: LocalSnapshot = {
    collectionIds: ['local-col'],
    activeConnectionIds: ['local-active'],
    connections: [
      { id: 'local-1', name: 'Alpha', host: '10.0.0.1', port: 1883, clientId: 'cid-1', parentId: null },
      { id: 'local-2', name: 'Beta', host: '10.0.0.2', port: 1883, clientId: 'cid-2', parentId: null },
      { id: 'local-active', name: 'Live', host: '10.0.0.3', port: 1883, clientId: 'cid-live', parentId: null },
    ],
  }

  it('matches in priority order: id -> name -> host:port+clientId', () => {
    const index = buildLocalIndex(snapshot)

    expect(resolveMatch(baseConn({ id: 'local-2', name: 'Alpha' }), index)).to.deep.include({
      reason: 'id',
    })
    expect(resolveMatch(baseConn({ id: 'other', name: 'Alpha', host: '9.9.9.9' }), index)).to.deep.include({
      reason: 'name',
    })
    expect(
      resolveMatch(baseConn({ id: 'other', name: 'Gamma', host: '10.0.0.2', port: 1883, clientId: 'cid-2' }), index),
    ).to.deep.include({
      reason: 'host-port-clientId',
    })
    // Same host:port with different clientId must NOT match.
    expect(
      resolveMatch(
        baseConn({ id: 'other', name: 'Gamma', host: '10.0.0.2', port: 1883, clientId: 'cid-other' }),
        index,
      ),
    ).to.equal(null)
  })

  it('generates unique names with incrementing numeric suffixes', () => {
    const taken = new Set(['Broker', 'Broker (2)', 'Broker (3)'])
    expect(makeUniqueName('New', taken)).to.equal('New')
    expect(makeUniqueName('Broker', taken)).to.equal('Broker (4)')
  })

  it('remaps conflicting collection IDs and updates child collection and connection parentIds', () => {
    let colCounter = 0
    let connCounter = 0
    const result = remapIds(
      [
        { id: 'taken-id', name: 'Root', isCollection: true, parentId: null, orderId: 0 },
        { id: 'child-col', name: 'Child', isCollection: true, parentId: 'taken-id', orderId: 1 },
      ],
      [
        baseConn({
          id: 'taken-id',
          parentId: 'child-col',
          subscriptions: [{ id: 'sub-1', topic: 't', qos: 0, disabled: false, createAt: '2026-01-01 00:00:00' }],
          will: { id: 'will-1', lastWillTopic: 'lwt', lastWillPayload: '', lastWillQos: 0, lastWillRetain: false },
        }),
      ],
      new Set(['taken-id']),
      {
        collectionIdGenerator: () => `new-col-${++colCounter}`,
        idGenerator: () => `new-conn-${++connCounter}`,
      },
    )

    expect(result.collections[0].id).to.equal('new-col-1')
    expect(result.collections[1].id).to.equal('child-col')
    expect(result.collections[1].parentId).to.equal('new-col-1')
    expect(result.connections[0].id).to.equal('new-conn-1')
    expect(result.connections[0].parentId).to.equal('child-col')
    expect(result.connections[0].subscriptions[0]).to.not.have.property('id')
    expect(result.connections[0].will).to.not.have.property('id')
  })

  it('collects ancestor collection IDs safely even with cycles', () => {
    const ancestors = collectAncestorCollectionIds(
      [
        { id: 'root', name: 'Root', isCollection: true, parentId: 'leaf', orderId: 0 },
        { id: 'leaf', name: 'Leaf', isCollection: true, parentId: 'root', orderId: 1 },
        { id: 'unrelated', name: 'Other', isCollection: true, parentId: null, orderId: 2 },
      ],
      [{ parentId: 'leaf' }],
    )
    expect([...ancestors].sort()).to.deep.equal(['leaf', 'root'])
  })

  it('plans append-all, append-selected, and overwrite preview rows including active blocking', () => {
    const pkg = buildPackage({
      collections: [],
      connections: [
        baseConn({ id: 'new-1', name: 'Alpha' }),
        baseConn({ id: 'local-active', name: 'Live' }),
        baseConn({
          id: 'new-2',
          name: 'CertConn',
          certType: 'self',
          ssl: true,
          ca: '/missing.pem',
          certificates: {
            ca: { fileName: 'missing.pem', sourcePath: '/missing.pem', content: null, missing: true },
            cert: null,
            key: null,
          },
        }),
      ],
    })

    const appendAll = planImport(pkg, snapshot, 'append-all')
    expect(appendAll.map((row) => row.action)).to.deep.equal(['add', 'add', 'add'])
    expect(appendAll[0].resolvedName).to.equal('Alpha (2)')
    expect(appendAll[0].warnings).to.include('duplicate-name')
    expect(appendAll[2].warnings).to.include('missing-certificate')

    const appendSelected = planImport(pkg, snapshot, 'append-selected', ['new-2'])
    expect(appendSelected.map((row) => row.action)).to.deep.equal(['skip', 'skip', 'add'])

    const overwrite = planImport(pkg, snapshot, 'overwrite')
    expect(overwrite[0]).to.deep.include({ action: 'overwrite', targetId: 'local-1', matchReason: 'name' })
    expect(overwrite[0].warnings).to.include('existing-connection')
    expect(overwrite[1]).to.deep.include({ action: 'blocked', targetId: 'local-active', matchReason: 'id' })
    expect(overwrite[1].warnings).to.include('active-connection')
    expect(overwrite[2]).to.deep.include({ action: 'add', matchReason: null })
  })

  it('keeps match info and existing-connection warning on unchecked rows without claiming targets', () => {
    const pkg = buildPackage({
      collections: [],
      connections: [
        baseConn({ id: 'local-1', name: 'Alpha' }),
        baseConn({ id: 'dup-of-local-1', name: 'Alpha' }),
        baseConn({ id: 'brand-new', name: 'Fresh' }),
      ],
    })

    const rows = planImport(pkg, snapshot, 'overwrite', ['dup-of-local-1'])
    expect(rows[0]).to.deep.include({
      action: 'skip',
      selected: false,
      targetId: 'local-1',
      matchReason: 'id',
    })
    expect(rows[0].warnings).to.include('existing-connection')

    // Because row 0 is unchecked, it must not block row 1 from matching local-1.
    expect(rows[1]).to.deep.include({
      action: 'overwrite',
      selected: true,
      targetId: 'local-1',
      matchReason: 'name',
    })
    expect(rows[1].warnings).to.include('existing-connection')

    expect(rows[2]).to.deep.include({
      action: 'skip',
      selected: false,
      matchReason: null,
    })
    expect(rows[2].warnings).to.not.include('existing-connection')
  })
})

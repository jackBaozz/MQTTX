import '../mocks/browserStorage'
import { expect } from 'chai'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import MsgPublish from '@/components/MsgPublish.vue'
import { prepareHistoryDraft } from '@/utils/historyDraft'

const detailOptions = ConnectionsDetail as any
const detailMethods = detailOptions.methods
const publishOptions = MsgPublish as any
const publishMethods = publishOptions.methods

const makeMsg = (id: string, out = false): MessageModel => ({
  id,
  topic: 'test/topic',
  payload: `payload-${id}`,
  qos: 0,
  retain: false,
  out,
  createAt: '2027-01-02 15:00:00:000',
})

describe('KeepAlive lifecycle ordering regressions', () => {
  it('preserves autoScroll and pending reloadOnVisible across Monitor round-trip on ConnectionsDetail', () => {
    const loadCalls: Array<{ flush?: boolean } | undefined> = []
    const unreadUpdates: Array<{ id: string; unreadMessageCount?: number; increasedCount?: number }> = []
    let resetCalls = 0
    let cancelCalls = 0
    let layoutCalls = 0
    let searchAttachCalls = 0
    let searchDetachCalls = 0

    const ctx: any = {
      curConnectionId: 'conn-1',
      $route: { path: '/recent_connections/conn-1', name: 'ConnectionDetails', params: { id: 'conn-1' } },
      isViewActive: true,
      lastActiveConnectionId: 'conn-1',
      autoScroll: true,
      followingBottom: true,
      reloadOnVisible: false,
      countersConnectionId: 'conn-1',
      moreMsgAfter: false,
      newMsgsCount: 0,
      setMessageListHeightFrame: null,
      recordMsgs: { list: [makeMsg('m1')], total: 1, receivedTotal: 1, publishedTotal: 0 },
      unreadPending: new Map<string, number>(),
      unreadFlushTimer: null,
      $refs: { msgPublish: { handleLayout: () => (layoutCalls += 1) } },
      $nextTick: (cb: () => void) => cb(),
      $log: { error: () => {}, info: () => {} },
      getMsgListRef: () => ({ resetState: () => (resetCalls += 1) }),
      messageScroll: { cancel: () => (cancelCalls += 1) },
      resetTopicFilter: () => {},
      stopTimedSend: () => {},
      forceStopToReconnect: () => {},
      setMessageListHeight: () => {},
      attachSearchShortcut: () => (searchAttachCalls += 1),
      detachSearchShortcut: () => (searchDetachCalls += 1),
      unreadMessageIncrement: (payload: { id: string; unreadMessageCount?: number; increasedCount?: number }) => {
        unreadUpdates.push(payload)
      },
      loadMessages: (opts?: { flush?: boolean }) => {
        loadCalls.push(opts)
      },
    }

    // 1. Leave /recent_connections/conn-1 -> /monitor/board (pre-flush watch fires BEFORE deactivated()).
    ctx.curConnectionId = undefined
    ctx.$route = { path: '/monitor/board', name: 'MonitorBoard', params: {} }
    detailOptions.watch.curConnectionId.handler.call(ctx, undefined)
    expect(ctx.lastActiveConnectionId).to.equal('conn-1')
    expect(resetCalls).to.equal(0)

    detailOptions.deactivated.call(ctx)
    expect(ctx.isViewActive).to.equal(false)
    expect(searchDetachCalls).to.equal(1)
    expect(cancelCalls).to.equal(1)

    // 2. Message arrives for conn-1 while user is on Monitor.
    detailMethods.renderMessage.call(ctx, 'conn-1', [makeMsg('m2')], 'received')
    expect(ctx.reloadOnVisible).to.equal(true)
    expect(ctx.countersConnectionId).to.equal('')

    // 3. Return to /recent_connections/conn-1 (pre-flush watch fires BEFORE activated()).
    ctx.curConnectionId = 'conn-1'
    ctx.$route = { path: '/recent_connections/conn-1', name: 'ConnectionDetails', params: { id: 'conn-1' } }
    detailOptions.watch.curConnectionId.handler.call(ctx, 'conn-1')
    expect(ctx.reloadOnVisible).to.equal(true)
    expect(resetCalls).to.equal(0)

    detailOptions.activated.call(ctx)
    expect(ctx.isViewActive).to.equal(true)
    expect(ctx.reloadOnVisible).to.equal(false)
    expect(searchAttachCalls).to.equal(1)
    expect(layoutCalls).to.equal(1)
    expect(loadCalls).to.deep.equal([{ flush: true }])
    expect(unreadUpdates).to.deep.equal([{ id: 'conn-1', unreadMessageCount: 0 }])

    // Calling activated() while already active is a no-op (guards initial mounted -> activated double fire).
    detailOptions.activated.call(ctx)
    expect(searchAttachCalls).to.equal(1)
    expect(layoutCalls).to.equal(1)
  })

  it('keeps autoScroll=false and updates tab counters when messages arrive while deactivated', () => {
    const loadCalls: Array<{ flush?: boolean } | undefined> = []
    let resetCalls = 0
    const ctx: any = {
      curConnectionId: 'conn-2',
      $route: { path: '/recent_connections/conn-2', name: 'ConnectionDetails', params: { id: 'conn-2' } },
      isViewActive: true,
      lastActiveConnectionId: 'conn-2',
      autoScroll: false,
      followingBottom: false,
      reloadOnVisible: false,
      countersConnectionId: 'conn-2',
      moreMsgAfter: false,
      newMsgsCount: 0,
      setMessageListHeightFrame: null,
      recordMsgs: { list: [makeMsg('m1')], total: 1, receivedTotal: 1, publishedTotal: 0 },
      unreadPending: new Map<string, number>(),
      unreadFlushTimer: null,
      $refs: {},
      $nextTick: (cb: () => void) => cb(),
      $log: { error: () => {}, info: () => {} },
      getMsgListRef: () => ({ resetState: () => (resetCalls += 1) }),
      messageScroll: { cancel: () => {} },
      resetTopicFilter: () => {},
      stopTimedSend: () => {},
      forceStopToReconnect: () => {},
      setMessageListHeight: () => {},
      attachSearchShortcut: () => {},
      detachSearchShortcut: () => {},
      unreadMessageIncrement: () => {},
      loadMessages: (opts?: { flush?: boolean }) => {
        loadCalls.push(opts)
      },
    }

    ctx.curConnectionId = undefined
    ctx.$route = { path: '/monitor/board', name: 'MonitorBoard', params: {} }
    detailOptions.watch.curConnectionId.handler.call(ctx, undefined)
    expect(ctx.autoScroll).to.equal(false)
    expect(resetCalls).to.equal(0)

    detailOptions.deactivated.call(ctx)
    detailMethods.renderMessage.call(ctx, 'conn-2', [makeMsg('r1', false), makeMsg('p1', true)], 'received')
    expect(ctx.reloadOnVisible).to.equal(false)
    expect(ctx.moreMsgAfter).to.equal(true)
    expect(ctx.newMsgsCount).to.equal(1)
    expect(ctx.recordMsgs.total).to.equal(3)
    expect(ctx.recordMsgs.receivedTotal).to.equal(2)
    expect(ctx.recordMsgs.publishedTotal).to.equal(1)

    ctx.curConnectionId = 'conn-2'
    ctx.$route = { path: '/recent_connections/conn-2', name: 'ConnectionDetails', params: { id: 'conn-2' } }
    detailOptions.watch.curConnectionId.handler.call(ctx, 'conn-2')
    expect(ctx.autoScroll).to.equal(false)
    detailOptions.activated.call(ctx)
    expect(ctx.autoScroll).to.equal(false)
    expect(loadCalls).to.have.length(0)
  })

  it('re-initializes MsgPublish editor and applies replay draft after create -> Monitor -> connection', async () => {
    let initCalls = 0
    let destroyCalls = 0
    let saveCalls = 0
    let loadDataCalls = 0
    let loadPropsCalls = 0
    let layoutCalls = 0

    const ctx: any = {
      connectionId: 'conn-1',
      $route: { path: '/recent_connections/conn-1', name: 'ConnectionDetails', params: { id: 'conn-1' } },
      msgRecord: { topic: 'old', qos: 0, retain: false, batch: false, payload: 'old', payloadType: 'Plaintext' },
      savedMsgRecord: { topic: 'old', qos: 0, retain: false, batch: false, payload: 'old', payloadType: 'Plaintext' },
      historyIndex: 0,
      headerValue: {},
      $refs: {
        payloadEditor: {
          initEditor: () => (initCalls += 1),
          destroyEditor: () => (destroyCalls += 1),
          editorLayout: () => (layoutCalls += 1),
        },
      },
      $nextTick: (cb: () => void) => cb(),
      saveMsgRecord: () => (saveCalls += 1),
      loadData: () => (loadDataCalls += 1),
      loadProperties: () => (loadPropsCalls += 1),
      handleLayout: publishMethods.handleLayout,
      applyPendingHistoryDraft: publishMethods.applyPendingHistoryDraft,
    }

    // conn-1 -> create page (0): destroys editor.
    ctx.$route = { path: '/recent_connections/0', name: 'ConnectionDetails', params: { id: '0' } }
    await publishOptions.watch['$route.params.id'].handler.call(ctx, '0', 'conn-1')
    expect(destroyCalls).to.equal(1)
    expect(ctx.connectionId).to.equal('')

    // create page -> Monitor: saves without wiping state.
    ctx.$route = { path: '/monitor/board', name: 'MonitorBoard', params: {} }
    await publishOptions.watch['$route.params.id'].handler.call(ctx, undefined, '0')
    publishOptions.deactivated.call(ctx)
    expect(saveCalls).to.be.greaterThan(0)

    // Queue replay draft for conn-1 from History, then return directly from Monitor to conn-1.
    prepareHistoryDraft({
      id: 'h-1',
      connectionId: 'conn-1',
      topic: 'replay/topic',
      payload: '{"replayed":true}',
      qos: 1,
      retain: 1,
      out: 1,
      createAt: '2027-01-02 15:00:00:000',
    })
    ctx.$route = { path: '/recent_connections/conn-1', name: 'ConnectionDetails', params: { id: 'conn-1' } }
    await publishOptions.watch['$route.params.id'].handler.call(ctx, 'conn-1', undefined)
    expect(initCalls).to.equal(1)
    expect(loadDataCalls).to.be.greaterThan(0)
    expect(loadPropsCalls).to.be.greaterThan(0)

    publishOptions.activated.call(ctx)
    expect(initCalls).to.equal(2)
    expect(layoutCalls).to.equal(1)
    expect(ctx.msgRecord.topic).to.equal('replay/topic')
    expect(ctx.msgRecord.payload).to.equal('{"replayed":true}')
    expect(ctx.msgRecord.qos).to.equal(1)
    expect(ctx.msgRecord.retain).to.equal(true)
    expect(ctx.historyIndex).to.equal(-1)
  })
})

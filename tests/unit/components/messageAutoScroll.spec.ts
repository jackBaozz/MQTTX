import '../mocks/browserStorage'
import { expect } from 'chai'
import { Container } from 'typedi'
import MessageService from '@/database/services/MessageService'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'

const methods = (ConnectionsDetail as any).methods

const makeMsg = (id: string, out = false): MessageModel => ({
  id,
  topic: 'testtopic/1',
  payload: `payload-${id}`,
  qos: 0,
  retain: false,
  out,
  createAt: '2026-12-23 16:00:00:000',
})

const createContext = (overrides: Record<string, any> = {}) => {
  const appended: MessageModel[] = []
  const scrollRequests: number[] = []
  const loadCalls: Array<{ limit?: number; flush?: boolean } | undefined> = []
  let cancelCount = 0

  const context: any = {
    curConnectionId: 'conn-1',
    client: null,
    autoScroll: true,
    followingBottom: true,
    moreMsgBefore: false,
    moreMsgAfter: false,
    newMsgsCount: 0,
    reloadOnVisible: false,
    msgType: 'all',
    activeTopic: '',
    searchParams: { topic: '', payload: '' },
    messageQueryVersion: 0,
    recordMsgs: { list: [makeMsg('m1')], total: 1, receivedTotal: 1, publishedTotal: 0 },
    messageScroll: {
      pending: false,
      request: () => scrollRequests.push(1),
      cancel: () => {
        cancelCount++
      },
      dispose: () => {},
    },
    $nextTick: (cb: () => void) => cb(),
    $log: { error: () => {}, info: () => {} },
    isScrollBottom: () => true,
    batchUpdateMsgs: (msgs: MessageModel[]) => appended.push(...msgs),
    scrollToBottom: methods.scrollToBottom,
    loadMessages: async (opts?: { limit?: number; flush?: boolean }) => {
      loadCalls.push(opts)
    },
    flushPendingReceiveWrites: methods.flushPendingReceiveWrites,
    shouldSkipLoading: methods.shouldSkipLoading,
    fetchMoreMessages: methods.fetchMoreMessages,
    setLoadingState: () => {},
    updatePaginationFlags: methods.updatePaginationFlags,
    updateRecordMsgList: methods.updateRecordMsgList,
    scrollToMessage: () => {},
    getMsgListRef: () => ({ showBeforeLoadingIcon: false, showAfterLoadingIcon: false, $el: { scrollTop: 10 } }),
    ...overrides,
  }

  return { context, appended, scrollRequests, loadCalls, getCancelCount: () => cancelCount }
}

describe('ConnectionsDetail autoScroll toggle', () => {
  it('restores each connection independently on navigation and remount', async () => {
    const restore = (ConnectionsDetail as any).watch.curConnectionId
    expect(restore.immediate).to.equal(true)
    const { context } = createContext()
    const select = (id: string) => {
      context.curConnectionId = id
      restore.handler.call(context, id)
      return context.autoScroll
    }
    expect(select('scroll-a')).to.equal(true)
    await methods.handleAutoScrollChange.call(context, false)
    expect(select('scroll-b')).to.equal(true)
    expect(context.followingBottom).to.equal(true)
    expect(select('scroll-a')).to.equal(false)
    const reopened = createContext({ curConnectionId: 'scroll-a' }).context
    restore.handler.call(reopened, reopened.curConnectionId)
    expect(reopened.autoScroll).to.equal(false)
    await methods.handleAutoScrollChange.call(reopened, true)
    expect(select('scroll-a')).to.equal(true)
  })

  it('freezes the reading window and counts incoming received messages when autoScroll is false', () => {
    const { context, appended, scrollRequests } = createContext({ autoScroll: false })

    methods.renderMessage.call(context, 'conn-1', [makeMsg('m2'), makeMsg('m3')], 'received')

    expect(context.recordMsgs.total).to.equal(3)
    expect(context.recordMsgs.receivedTotal).to.equal(3)
    expect(context.moreMsgAfter).to.equal(true)
    expect(context.newMsgsCount).to.equal(2)
    expect(appended).to.have.length(0)
    expect(scrollRequests).to.have.length(0)
  })

  it('appends published messages without scrolling when autoScroll is false and already at tail', () => {
    const { context, appended, scrollRequests } = createContext({ autoScroll: false })

    methods.renderMessage.call(context, 'conn-1', [makeMsg('p1', true)], 'publish')

    expect(context.recordMsgs.publishedTotal).to.equal(1)
    expect(appended).to.have.length(1)
    expect(scrollRequests).to.have.length(0)
  })

  it('queues published messages behind unseen received messages when autoScroll is false', () => {
    const { context, appended, scrollRequests } = createContext({
      autoScroll: false,
      moreMsgAfter: true,
      newMsgsCount: 2,
    })

    methods.renderMessage.call(context, 'conn-1', [makeMsg('p1', true)], 'publish')

    expect(appended).to.have.length(0)
    expect(context.newMsgsCount).to.equal(3)
    expect(scrollRequests).to.have.length(0)
  })

  it('cancels pending scrolls and sets followingBottom false when turned off, and catches up when turned on', async () => {
    const { context, scrollRequests, loadCalls, getCancelCount } = createContext({ autoScroll: true })

    await methods.handleAutoScrollChange.call(context, false)
    expect(getCancelCount()).to.equal(1)
    expect(context.followingBottom).to.equal(false)

    // Re-enable without pending messages: just scroll to bottom.
    await methods.handleAutoScrollChange.call(context, true)
    expect(scrollRequests).to.have.length(1)
    expect(loadCalls).to.have.length(0)

    // Re-enable with unseen messages: reload & flush pending writes.
    context.newMsgsCount = 5
    await methods.handleAutoScrollChange.call(context, true)
    expect(loadCalls).to.deep.equal([{ flush: true }])
  })

  it('ignores non-forced scrollToBottom and hideNewMsgsTip while autoScroll is false', () => {
    const { context, scrollRequests, loadCalls } = createContext({
      autoScroll: false,
      newMsgsCount: 3,
      moreMsgAfter: false,
    })

    methods.scrollToBottom.call(context)
    expect(scrollRequests).to.have.length(0)

    methods.hideNewMsgsTip.call(context)
    expect(loadCalls).to.have.length(0)

    methods.scrollToBottom.call(context, true)
    expect(scrollRequests).to.have.length(1)
  })

  it('flushes and jumps to latest once on loadNewMsg without turning autoScroll back on', async () => {
    const { context, loadCalls } = createContext({
      autoScroll: false,
      msgType: 'received',
    })

    await methods.loadNewMsg.call(context)
    expect(context.msgType).to.equal('all')
    expect(context.autoScroll).to.equal(false)
    expect(loadCalls).to.deep.equal([{ flush: true }])
  })

  it('preserves reading position across visibility changes when autoScroll is false', () => {
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
    const setHidden = (hidden: boolean) =>
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    try {
      const { context, loadCalls } = createContext({ autoScroll: false, reloadOnVisible: false })
      setHidden(true)
      methods.renderMessage.call(context, 'conn-1', [makeMsg('h1')], 'received')
      expect(context.reloadOnVisible).to.equal(false)
      expect(context.moreMsgAfter).to.equal(true)
      expect(context.newMsgsCount).to.equal(1)

      context.reloadOnVisible = true
      setHidden(false)
      methods.handleVisibilityChange.call(context)
      expect(context.reloadOnVisible).to.equal(false)
      expect(loadCalls).to.have.length(0)
    } finally {
      if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden)
      else delete (document as any).hidden
    }
  })

  it('clears newMsgsCount when manual forward paging reaches the end', async () => {
    const originalGet = Container.get
    ;(Container as any).get = (type: any) =>
      type === MessageService
        ? {
            loadMore: async () => ({ list: [makeMsg('m2')], moreMsg: false }),
          }
        : {}
    try {
      const { context } = createContext({
        autoScroll: false,
        moreMsgAfter: true,
        newMsgsCount: 1,
      })

      await methods.loadMoreMessages.call(context, 'after')
      expect(context.moreMsgAfter).to.equal(false)
      expect(context.newMsgsCount).to.equal(0)
      expect(context.recordMsgs.list.map((m: MessageModel) => m.id)).to.deep.equal(['m1', 'm2'])
    } finally {
      Container.get = originalGet
    }
  })

  it('keeps backwards-compatible auto-scrolling when autoScroll is undefined (default stub context)', () => {
    const { context, appended, scrollRequests } = createContext()
    delete context.autoScroll

    methods.renderMessage.call(context, 'conn-1', [makeMsg('m2')], 'received')
    expect(appended).to.have.length(1)
    expect(scrollRequests).to.have.length(1)
  })
})

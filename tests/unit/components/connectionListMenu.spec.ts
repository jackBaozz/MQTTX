import '../mocks/browserStorage'
import { expect } from 'chai'
import { nextTick } from 'vue'
import { createStore } from 'vuex'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mount, VueWrapper } from '@vue/test-utils'
import { Container } from 'typedi'
import ElementPlus from '@/utils/element'
import CollectionService from '@/database/services/CollectionService'
import ConnectionsList from '@/views/connections/ConnectionsList.vue'
import Connections from '@/views/connections/index.vue'

const tree = [
  {
    id: 'offline',
    name: 'Offline',
    host: '127.0.0.1',
    port: 1883,
    isCollection: false,
  },
  {
    id: 'online',
    name: 'Online',
    host: '127.0.0.1',
    port: 1883,
    isCollection: false,
  },
]

const listMethods = (ConnectionsList as any).methods
const pageMethods = (Connections as any).methods

describe('connection context menu', () => {
  let originalGet: typeof Container.get
  let store: any
  let wrapper: VueWrapper<any>
  const activeConnection: ActiveConnection = {}
  const tick = async () => {
    await nextTick()
    await nextTick()
  }
  const openMenu = async (id: string) => {
    ;(wrapper.vm as any).handleContextMenu(
      tree.find((row) => row.id === id),
      { clientX: 20, clientY: 20 } as MouseEvent,
    )
    await tick()
  }
  const firstItem = () => wrapper.findAll('.context-menu__item')[0]

  beforeEach(async () => {
    originalGet = Container.get
    ;(Container as any).get = (type: any) =>
      type === CollectionService ? { getAll: async () => JSON.parse(JSON.stringify(tree)) } : {}
    store = createStore({
      state: { treeState: {} as ConnectionTreeStateMap },
      getters: {
        activeConnection: () => activeConnection,
        unreadMessageCount: () => ({}),
        currentTheme: () => 'light',
        connectionTreeState: (state: any) => state.treeState,
      },
      actions: {
        SET_CONNECTIONS_TREE: ({ state }: any, payload: ConnectionTreeState) => {
          state.treeState[payload.id] = { expanded: payload.expanded }
        },
        UNREAD_MESSAGE_COUNT_INCREMENT: () => {},
        TOGGLE_SHOW_CONNECTION_LIST: () => {},
      },
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/recent_connections/:id?', component: { render: () => null } }],
    })
    await router.push('/recent_connections/offline')
    await router.isReady()
    wrapper = mount(ConnectionsList, {
      global: {
        plugins: [store, router, ElementPlus],
        mocks: { $t: (key: string) => key },
        stubs: {
          Contextmenu: {
            props: ['visible'],
            template: '<div v-if="visible"><slot /></div>',
          },
          ConnectionTransferDialog: true,
        },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  })

  afterEach(async () => {
    await tick()
    wrapper?.unmount()
    Container.get = originalGet
    for (const id of Object.keys(activeConnection)) delete activeConnection[id]
  })

  it('offers Connect in green for a connection that is not running', async () => {
    await openMenu('offline')

    const item = firstItem()
    expect(item.text()).to.equal('connections.menuConnect')
    expect(item.classes()).to.include('connect')
    expect(item.classes()).to.not.include('danger')
  })

  it('offers Stop in red for a connected connection', async () => {
    activeConnection.online = { client: { connected: true } as any, connected: true }
    await openMenu('online')

    const item = firstItem()
    expect(item.text()).to.equal('connections.menuStop')
    expect(item.classes()).to.include('danger')
    expect(item.classes()).to.not.include('connect')
  })

  it('offers Stop for a client that is still retrying a lost link', async () => {
    activeConnection.online = { client: { connected: false, reconnecting: true } as any, connected: false }
    await openMenu('online')

    expect(firstItem().text()).to.equal('connections.menuStop')
  })

  it('keeps Connect when the entry only holds a placeholder client', async () => {
    activeConnection.online = { client: { connected: false } as any, connected: false }
    await openMenu('online')

    expect(firstItem().text()).to.equal('connections.menuConnect')
  })

  it('asks the parent to connect the row and closes the menu', async () => {
    await openMenu('offline')
    await firstItem().trigger('click')
    await tick()

    expect(wrapper.emitted('connect')).to.deep.equal([['offline']])
    expect((wrapper.vm as any).showContextmenu).to.equal(false)
  })

  it('asks the parent to stop the row and closes the menu', async () => {
    activeConnection.online = { client: { connected: true } as any, connected: true }
    await openMenu('online')
    await firstItem().trigger('click')
    await tick()

    expect(wrapper.emitted('stop')).to.deep.equal([['online']])
    expect((wrapper.vm as any).showContextmenu).to.equal(false)
  })

  it('reports nothing for a menu without a selection', () => {
    const context = { selectedConnection: null, showContextmenu: true }
    listMethods.handleConnectConnection.call(context)
    listMethods.handleStopConnection.call(context)
    expect(context.showContextmenu).to.equal(false)
    expect(listMethods.isSelectedConnectionActive.call(context)).to.equal(false)
  })
})

describe('connecting and stopping from the list', () => {
  const createContext = (overrides: Record<string, unknown> = {}) => {
    const pushes: unknown[] = []
    const warnings: string[] = []
    const changes: Client[] = []
    const context: any = {
      oper: undefined,
      connectionId: 'a',
      currentConnection: { id: 'a' },
      activeConnection: {} as ActiveConnection,
      $refs: {},
      $router: {
        push: async (route: unknown) => {
          pushes.push(route)
        },
      },
      $message: { warning: (message: string) => warnings.push(message) },
      $tc: (key: string) => key,
      $notify: () => {},
      $log: { info: () => {}, warn: () => {}, error: () => {} },
      changeActiveConnection: (payload: Client) => changes.push(payload),
      waitForConnectionDetail: pageMethods.waitForConnectionDetail,
      ...overrides,
    }
    return { context, pushes, warnings, changes }
  }

  const createClient = (connected = true) => {
    const client: any = {
      connected,
      disconnecting: false,
      reconnecting: false,
      ended: [] as boolean[],
      end(force: boolean, callback?: () => void) {
        client.ended.push(force)
        client.connected = false
        client.disconnecting = true
        callback?.()
      },
    }
    return client
  }

  it('opens the connection and lets its page connect', async () => {
    const { context, pushes } = createContext()
    let connects = 0
    let disconnects = 0
    let timedStops = 0
    const detail = { connect: () => connects++, disconnect: () => disconnects++, stopTimedSend: () => timedStops++ }
    context.$router.push = async (route: unknown) => {
      pushes.push(route)
      context.connectionId = 'b'
      // The page loads the record a moment after the route changed
      setTimeout(() => {
        context.currentConnection = { id: 'b' }
        context.$refs.connectionsDetail = detail
      }, 60)
    }

    await pageMethods.onConnectFromList.call(context, 'b')

    expect(pushes).to.deep.equal([{ path: '/recent_connections/b' }])
    expect(connects).to.equal(1)
    expect(disconnects).to.equal(0)
  })

  it('connects without navigating when the connection is already open', async () => {
    const { context, pushes } = createContext()
    let connects = 0
    context.$refs.connectionsDetail = { connect: () => connects++ }

    await pageMethods.onConnectFromList.call(context, 'a')

    expect(pushes).to.deep.equal([])
    expect(connects).to.equal(1)
  })

  it('does not connect while a connection form is open', async () => {
    const { context, pushes, warnings } = createContext({ oper: 'edit' })
    let connects = 0
    context.$refs.connectionsDetail = { connect: () => connects++ }

    await pageMethods.onConnectFromList.call(context, 'b')

    expect(pushes).to.deep.equal([])
    expect(connects).to.equal(0)
    expect(warnings).to.deep.equal(['connections.menuConnectWhileEditing'])
  })

  it('gives up when the page never loads the connection', async () => {
    const { context } = createContext({ connectionId: 'a' })
    let connects = 0
    context.$refs.connectionsDetail = { connect: () => connects++ }

    await pageMethods.waitForConnectionDetail.call(context, 'b', 100)

    expect(connects).to.equal(0)
  })

  it('lets the open page disconnect its own client', async () => {
    const client = createClient()
    const { context, changes } = createContext({ activeConnection: { a: { client, connected: true } } })
    let disconnects = 0
    let timedStops = 0
    context.$refs.connectionsDetail = { disconnect: () => disconnects++, stopTimedSend: () => timedStops++ }

    await pageMethods.onStopFromList.call(context, 'a')

    expect(disconnects).to.equal(1)
    expect(client.ended).to.deep.equal([])
    expect(changes).to.deep.equal([])
  })

  it('ends a connection that is not the open page and marks it disconnected', async () => {
    const client = createClient()
    const { context, changes } = createContext({ activeConnection: { b: { client, connected: true } } })
    let disconnects = 0
    context.$refs.connectionsDetail = { disconnect: () => disconnects++, stopTimedSend: () => {} }

    await pageMethods.onStopFromList.call(context, 'b')

    expect(disconnects).to.equal(0)
    expect(client.ended).to.deep.equal([false])
    expect(changes).to.deep.equal([{ id: 'b', client, connected: false }])
  })

  it('stops the timed publish of the open page when its client is only retrying', async () => {
    const client = createClient(false)
    client.reconnecting = true
    const { context, changes } = createContext({ activeConnection: { a: { client, connected: false } } })
    let disconnects = 0
    let timedStops = 0
    context.$refs.connectionsDetail = { disconnect: () => disconnects++, stopTimedSend: () => timedStops++ }

    await pageMethods.onStopFromList.call(context, 'a')

    expect(disconnects).to.equal(0)
    expect(timedStops).to.equal(1)
    expect(client.ended).to.deep.equal([true])
    expect(client.reconnecting).to.equal(false)
    expect(changes).to.deep.equal([{ id: 'a', client, connected: false }])
  })

  it('leaves a store entry alone when it already moved to another client', async () => {
    const stopped = createClient()
    const replacement = createClient(false)
    const active: any = { b: { client: stopped, connected: true } }
    const { context, changes } = createContext({ activeConnection: active })
    // The entry swaps its client while the stop is in flight
    stopped.end = (force: boolean, callback?: () => void) => {
      stopped.ended.push(force)
      stopped.connected = false
      stopped.disconnecting = true
      active.b.client = replacement
      callback?.()
    }

    await pageMethods.onStopFromList.call(context, 'b')

    expect(stopped.ended).to.deep.equal([false])
    expect(changes).to.deep.equal([])
  })

  it('does nothing for a connection without an active client', async () => {
    const { context, changes } = createContext()

    await pageMethods.onStopFromList.call(context, 'a')
    await pageMethods.onStopFromList.call(context, '')

    expect(changes).to.deep.equal([])
  })
})

import '../mocks/browserStorage'
import { expect } from 'chai'
import { nextTick } from 'vue'
import { createStore } from 'vuex'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mount } from '@vue/test-utils'
import { Container } from 'typedi'
import ElementPlus from '@/utils/element'
import CollectionService from '@/database/services/CollectionService'
import ConnectionsList from '@/views/connections/ConnectionsList.vue'
import app from '@/store/modules/app'

describe('unreadMessageCount lifecycle', () => {
  it('increments only while connected and clears when disconnected', () => {
    const state: any = { activeConnection: {}, unreadMessageCount: {} }

    // Absent connection: increment is ignored.
    app.mutations.UNREAD_MESSAGE_COUNT_INCREMENT(state, { id: 'c1', increasedCount: 3 })
    expect(state.unreadMessageCount.c1).to.equal(undefined)

    // Connected: increments accumulate.
    app.mutations.CHANGE_ACTIVE_CONNECTION(state, { id: 'c1', client: { connected: true }, connected: true })
    app.mutations.UNREAD_MESSAGE_COUNT_INCREMENT(state, { id: 'c1', increasedCount: 5 })
    app.mutations.UNREAD_MESSAGE_COUNT_INCREMENT(state, { id: 'c1', increasedCount: 2 })
    expect(state.unreadMessageCount.c1).to.equal(7)

    // Disconnected: resets unread count to 0.
    app.mutations.CHANGE_ACTIVE_CONNECTION(state, { id: 'c1', client: { connected: false }, connected: false })
    expect(state.unreadMessageCount.c1).to.equal(0)

    // Delayed increment arriving after disconnect is ignored.
    app.mutations.UNREAD_MESSAGE_COUNT_INCREMENT(state, { id: 'c1', increasedCount: 4 })
    expect(state.unreadMessageCount.c1).to.equal(0)

    // Explicit reset/assignment still works regardless of connection state.
    app.mutations.UNREAD_MESSAGE_COUNT_INCREMENT(state, { id: 'c1', unreadMessageCount: 9 as unknown as 0 })
    expect(state.unreadMessageCount.c1).to.equal(9)
    app.mutations.UNREAD_MESSAGE_COUNT_INCREMENT(state, { id: 'c1', unreadMessageCount: 0 })
    expect(state.unreadMessageCount.c1).to.equal(0)

    // Partial state without unreadMessageCount must not throw on disconnect.
    const partialState: any = { activeConnection: {} }
    expect(() =>
      app.mutations.CHANGE_ACTIVE_CONNECTION(partialState, {
        id: 'c2',
        client: { connected: false },
        connected: false,
      }),
    ).not.to.throw()
  })

  it('renders .new-msg-count in ConnectionsList only when connected and count > 0', async () => {
    const originalGet = Container.get
    const tree = [
      { id: 'online', name: 'Online', host: '127.0.0.1', port: 1883, isCollection: false },
      { id: 'offline', name: 'Offline', host: '127.0.0.1', port: 1883, isCollection: false },
    ]
    ;(Container as any).get = (type: any) =>
      type === CollectionService ? { getAll: async () => JSON.parse(JSON.stringify(tree)) } : {}
    const store = createStore({
      getters: {
        activeConnection: () => ({
          online: { client: { connected: true }, connected: true },
          offline: { client: { connected: false }, connected: false },
        }),
        unreadMessageCount: () => ({
          online: 12,
          offline: 1665,
        }),
        currentTheme: () => 'light',
        connectionTreeState: () => ({}),
      },
      actions: {
        SET_CONNECTIONS_TREE: () => {},
        UNREAD_MESSAGE_COUNT_INCREMENT: () => {},
        TOGGLE_SHOW_CONNECTION_LIST: () => {},
      },
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/recent_connections/:id?', component: { render: () => null } }],
    })
    await router.push('/recent_connections/other')
    await router.isReady()
    const wrapper = mount(ConnectionsList, {
      global: {
        plugins: [store, router, ElementPlus],
        mocks: { $t: (key: string) => key },
        stubs: {
          Contextmenu: true,
          ConnectionTransferDialog: true,
        },
      },
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 0))
      await nextTick()
      await nextTick()
      const badges = wrapper.findAll('.new-msg-count')
      expect(badges).to.have.length(1)
      expect(badges[0].text()).to.equal('12')
    } finally {
      wrapper.unmount()
      Container.get = originalGet
    }
  })
})

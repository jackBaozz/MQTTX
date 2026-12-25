import '../mocks/browserStorage'
import { expect } from 'chai'
import { mount, VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createStore } from 'vuex'
import { createMemoryHistory, createRouter } from 'vue-router'
import { Container } from 'typedi'
import ElementPlus from '@/utils/element'
import CollectionService from '@/database/services/CollectionService'
import ConnectionsList from '@/views/connections/ConnectionsList.vue'

const tree = [
  {
    id: 'outer',
    name: 'Outer',
    isCollection: true,
    children: [
      {
        id: 'inner',
        name: 'Inner',
        isCollection: true,
        children: [{ id: 'connection', name: 'Offline', host: '127.0.0.1', port: 1883, isCollection: false }],
      },
    ],
  },
  { id: 'other', name: 'Other', isCollection: true, children: [] },
]

describe('Desktop group expansion state', () => {
  let originalGet: typeof Container.get
  let store: any
  let wrapper: VueWrapper<any>
  const tick = async () => {
    await nextTick()
    await nextTick()
  }
  const nodes = () => (wrapper.vm.$refs.tree as any).store.nodesMap
  const open = async (id = 'connection') => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/recent_connections/:id?', component: { render: () => null } }],
    })
    await router.push(`/recent_connections/${id}`)
    await router.isReady()
    wrapper = mount(ConnectionsList, {
      global: {
        plugins: [store, router, ElementPlus],
        stubs: {
          Contextmenu: true,
          ConnectionTransferDialog: true,
        },
        mocks: {
          $t: (key: string) => key,
        },
      },
    })
    // mounted() runs loadData(true); let its async getAll and nextTick passes settle.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await tick()
  }

  beforeEach(() => {
    originalGet = Container.get
    ;(Container as any).get = (type: any) =>
      type === CollectionService ? { getAll: async () => JSON.parse(JSON.stringify(tree)) } : {}
    store = createStore({
      state: { treeState: {} as ConnectionTreeStateMap },
      getters: {
        activeConnection: () => ({}),
        unreadMessageCount: () => ({}),
        currentTheme: () => 'light',
        connectionTreeState: (state: any) => state.treeState,
      },
      actions: {
        SET_CONNECTIONS_TREE: ({ state }: any, payload: ConnectionTreeState) => {
          state.treeState[payload.id] = { expanded: payload.expanded }
        },
        UNREAD_MESSAGE_COUNT_INCREMENT: () => {},
      },
    })
  })

  afterEach(async () => {
    await tick()
    wrapper?.unmount()
    Container.get = originalGet
  })

  it('preserves collapsed nested ancestors when navigating away and returning', async () => {
    await open()
    for (const id of ['inner', 'outer']) {
      nodes()[id].expanded = false
      ;(wrapper.vm as any).handleNodeExpand(nodes()[id].data, false)
    }
    await tick()
    wrapper.unmount()
    await open()
    expect(nodes().outer.expanded).to.equal(false)
    expect(nodes().inner.expanded).to.equal(false)
    expect(store.state.treeState.outer.expanded).to.equal(false)
    expect(store.state.treeState.inner.expanded).to.equal(false)
  })

  it('preserves mixed expanded and collapsed ancestors on list refresh', async () => {
    store.state.treeState = { outer: { expanded: false }, inner: { expanded: true }, other: { expanded: false } }
    await open()
    await (wrapper.vm as any).loadData(false)
    await tick()
    expect(nodes().outer.expanded).to.equal(false)
    expect(nodes().inner.expanded).to.equal(true)
    expect(nodes().other.expanded).to.equal(false)
  })

  it('records collapsing with the expand arrow and restores it after navigation', async () => {
    await open()
    await wrapper.find('.el-tree-node__expand-icon').trigger('click')
    await tick()
    expect(nodes().outer.expanded).to.equal(false)
    expect(store.state.treeState.outer.expanded).to.equal(false)
    wrapper.unmount()
    await open()
    expect(nodes().outer.expanded).to.equal(false)
  })

  it('reveals both ancestors when explicitly switching to a hidden connection', async () => {
    store.state.treeState = { outer: { expanded: false }, inner: { expanded: false }, other: { expanded: false } }
    await open('another-connection')
    await wrapper.vm.$router.push('/recent_connections/connection')
    await tick()
    expect(nodes().outer.expanded).to.equal(true)
    expect(nodes().inner.expanded).to.equal(true)
    expect(nodes().other.expanded).to.equal(false)
    expect((wrapper.vm.$refs.tree as any).getCurrentKey()).to.equal('connection')
  })

  it('reveals a newly created connection when its node arrives after the route changes', async () => {
    store.state.treeState = { outer: { expanded: false }, inner: { expanded: false } }
    await open('connection')
    await wrapper.vm.$router.push('/recent_connections/created-connection')
    await tick()
    const updatedTree = JSON.parse(JSON.stringify(tree))
    updatedTree[0].children[0].children.push({ id: 'created-connection', name: 'Created', isCollection: false })
    ;(Container as any).get = (type: any) => (type === CollectionService ? { getAll: async () => updatedTree } : {})
    await (wrapper.vm as any).loadData(false)
    await tick()
    expect(nodes().outer.expanded).to.equal(true)
    expect(nodes().inner.expanded).to.equal(true)
    expect((wrapper.vm.$refs.tree as any).getCurrentKey()).to.equal('created-connection')
  })

  it('locates the selected connection when no expansion state exists after a fresh start', async () => {
    await open()
    expect(nodes().outer.expanded).to.equal(true)
    expect(nodes().inner.expanded).to.equal(true)
    expect(nodes().other.expanded).to.equal(false)
  })

  for (const id of ['', '0', 'deleted-connection']) {
    it(`preserves state when the route has no existing connection (${id || 'empty'})`, async () => {
      store.state.treeState = { outer: { expanded: false }, inner: { expanded: true }, removed: { expanded: true } }
      await open(id)
      expect(nodes().outer.expanded).to.equal(false)
      expect(nodes().inner.expanded).to.equal(true)
      expect(nodes().removed).to.equal(undefined)
    })
  }
})

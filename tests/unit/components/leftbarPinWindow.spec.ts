import { expect } from 'chai'
import { mount, flushPromises } from '@vue/test-utils'
import { createStore } from 'vuex'
import Leftbar from '@/components/Leftbar.vue'
import { ipcRenderer } from 'electron'

vi.mock('electron', () => ({
  ipcRenderer: {
    on: vi.fn(),
    removeListener: vi.fn(),
    invoke: vi.fn(),
  },
}))

const buildWrapper = () => {
  const store = createStore({
    getters: {
      currentLang: () => 'zh',
    },
  })
  return mount(Leftbar, {
    global: {
      plugins: [store],
      mocks: {
        $t: (key: string) => key,
        $route: { path: '/recent_connections', name: 'Connections', query: {} },
        $router: { push: vi.fn(() => Promise.resolve()) },
      },
      stubs: {
        'el-tooltip': { template: '<div><slot/></div>' },
      },
    },
  })
}

describe('Leftbar window pin button', () => {
  it('starts unpinned, pins with animation and calls IPC to set always-on-top', async () => {
    const invokeMock = ipcRenderer.invoke as unknown as ReturnType<typeof vi.fn>
    invokeMock.mockReset()
    invokeMock.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'window:getAlwaysOnTop') return false
      if (channel === 'window:setAlwaysOnTop') return Boolean(args[0])
      return undefined
    })

    const wrapper = buildWrapper()
    await flushPromises()

    const btn = wrapper.find('.pin-window-btn')
    expect(btn.exists()).to.equal(true)
    expect(btn.attributes('aria-pressed')).to.equal('false')
    expect(btn.classes()).to.not.include('is-pinned')

    await btn.trigger('click')
    expect(wrapper.find('.pin-window-item').classes()).to.include('anim-pin')
    expect(wrapper.vm.isAlwaysOnTop).to.equal(true)

    await flushPromises()
    expect(invokeMock.mock.calls).to.deep.include(['window:setAlwaysOnTop', true])
    expect(btn.classes()).to.include('is-pinned')

    // Unpin -> unpin animation and IPC false
    await btn.trigger('click')
    expect(wrapper.find('.pin-window-item').classes()).to.include('anim-unpin')
    await flushPromises()
    expect(invokeMock.mock.calls).to.deep.include(['window:setAlwaysOnTop', false])
    expect(wrapper.vm.isAlwaysOnTop).to.equal(false)

    wrapper.unmount()
  })

  it('syncs pin state when window:alwaysOnTopChanged event fires', async () => {
    const invokeMock = ipcRenderer.invoke as unknown as ReturnType<typeof vi.fn>
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(false)

    const wrapper = buildWrapper()
    await flushPromises()

    const onMock = ipcRenderer.on as unknown as ReturnType<typeof vi.fn>
    const matchingCalls = onMock.mock.calls.filter((c) => c[0] === 'window:alwaysOnTopChanged')
    expect(matchingCalls.length).to.be.greaterThan(0)
    matchingCalls[matchingCalls.length - 1][1]({}, true)
    await flushPromises()
    expect(wrapper.find('.pin-window-btn').classes()).to.include('is-pinned')

    wrapper.unmount()
  })
})

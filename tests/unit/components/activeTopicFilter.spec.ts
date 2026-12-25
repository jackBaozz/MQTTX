import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount } from '@vue/test-utils'
import { createStore } from 'vuex'
import ElementPlus from '@/utils/element'
import ClipboardPlugin from '@/plugins/clipboard'
import SubscriptionsList from '@/components/SubscriptionsList.vue'

const sub = (topic: string) => ({ topic, qos: 0, color: '#34c388', createAt: '2026', disabled: false })
const a = sub('a/#'),
  b = sub('b/#')
const popover = { template: '<div><slot/><slot name="reference"/></div>' }

const mountList = (activeTopic = '') => {
  const store = createStore({
    getters: {
      multiTopics: () => false,
      topicWhitespaceDetection: () => false,
      autoResub: () => true,
      currentTheme: () => 'light',
      activeConnection: () => ({}),
      showConnectionList: () => true,
    },
  })
  return shallowMount(
    {
      ...(SubscriptionsList as any),
      methods: {
        ...(SubscriptionsList as any).methods,
        getCurrentConnection: () => {},
      },
    },
    {
      props: { connectionId: 'test', record: { subscriptions: [a, b], mqttVersion: '5.0' }, activeTopic },
      global: {
        plugins: [store, ElementPlus, ClipboardPlugin],
        mocks: { $t: (key: string) => key, $tc: (key: string) => key },
        stubs: {
          'el-card': { template: '<div><slot name="header"/><slot/></div>' },
          'el-popover': popover,
        },
      },
    },
  )
}

describe('Subscription filter state', () => {
  it('renders the selected topic and clears its highlight when the parent clears', async () => {
    const wrapper = mountList('a/#')
    await wrapper.setData({ subsList: [a, b] })
    expect(wrapper.findAll('.topics-item.active').length).to.equal(1)
    await wrapper.setProps({ activeTopic: '' })
    expect(wrapper.find('.topics-item.active').exists()).to.equal(false)
    wrapper.unmount()
  })

  it('keeps the selected topic highlighted when earlier subscriptions are removed', async () => {
    const wrapper = mountList('b/#')
    await wrapper.setData({ subsList: [a, b] })
    await wrapper.setData({ subsList: [b] })
    expect(wrapper.find('.topics-item.active').text()).to.include('b/#')
    wrapper.unmount()
  })

  it('clicking a row emits its subscription', async () => {
    const wrapper = mountList()
    await wrapper.setData({ subsList: [a, b] })
    await wrapper.find('.topics-item').trigger('click')
    expect(wrapper.emitted('onClickTopic')![0]).to.deep.equal([a])
    wrapper.unmount()
  })

  it('clicking topic text keeps the clipboard action and does not filter', async () => {
    const wrapper = mountList()
    await wrapper.setData({ subsList: [a, b] })
    await wrapper.find('.topic').trigger('click')
    expect(wrapper.emitted('onClickTopic')).to.equal(undefined)
    wrapper.unmount()
  })
})

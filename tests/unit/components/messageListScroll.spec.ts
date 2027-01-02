import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount, VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import MessageList from '@/components/MessageList.vue'

describe('MessageList scroll listener lifecycle', () => {
  let wrapper: VueWrapper<any>
  let scrollCalls: number
  let scrollErrors: Error[]
  const getScrollOffset = (MessageList as any).methods.getScrollOffset
  const waitForThrottle = () => new Promise((resolve) => setTimeout(resolve, 250))

  beforeEach(async () => {
    scrollCalls = 0
    scrollErrors = []
    wrapper = shallowMount(
      {
        ...(MessageList as any),
        methods: {
          ...(MessageList as any).methods,
          getScrollOffset(this: any) {
            scrollCalls += 1
            try {
              getScrollOffset.call(this)
            } catch (error) {
              // Record asynchronous failures so the regression is reported by an assertion.
              scrollErrors.push(error as Error)
            }
          },
        },
      },
      {
        props: {
          messages: [],
          height: 100,
          subscriptions: [],
          marginTop: 0,
        },
      },
    )
    await nextTick()
  })

  afterEach(() => {
    wrapper.unmount()
  })

  it('stops handling scroll events on the old element after destroy', async () => {
    const element = wrapper.element
    element.dispatchEvent(new Event('scroll'))
    expect(scrollCalls).to.equal(1)

    wrapper.unmount()
    element.dispatchEvent(new Event('scroll'))
    await waitForThrottle()

    expect(scrollCalls).to.equal(1)
    expect(scrollErrors).to.deep.equal([])
  })

  it('cancels a pending trailing scroll call before refs are removed', async () => {
    const element = wrapper.element
    element.dispatchEvent(new Event('scroll'))
    element.dispatchEvent(new Event('scroll'))
    expect(scrollCalls).to.equal(1)

    wrapper.unmount()
    await waitForThrottle()

    expect(scrollErrors.map((error) => error.message)).to.deep.equal([])
    expect(scrollCalls).to.equal(1)
  })

  it('resetState cancels pending throttled scroll callbacks and resets loading flags', async () => {
    const element = wrapper.element
    const vm = wrapper.vm as any
    vm.showBeforeLoadingIcon = true
    vm.showAfterLoadingIcon = true
    vm.loadSwitch = false
    vm.scrollOffset = { offset: 0, mode: 'after' }

    element.dispatchEvent(new Event('scroll'))
    element.dispatchEvent(new Event('scroll'))
    expect(scrollCalls).to.equal(1)

    vm.resetState()
    expect(vm.showBeforeLoadingIcon).to.equal(false)
    expect(vm.showAfterLoadingIcon).to.equal(false)
    expect(vm.loadSwitch).to.equal(true)
    expect(vm.scrollOffset).to.deep.equal({ offset: Number.MAX_SAFE_INTEGER, mode: 'before' })

    await waitForThrottle()
    expect(scrollCalls).to.equal(1)
  })
})

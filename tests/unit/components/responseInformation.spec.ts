import { expect } from 'chai'
import { mount } from '@vue/test-utils'
import ElementPlus from '@/utils/element'
import ResponseInformation from '@/views/connections/ResponseInformation.vue'

const originalResizeObserver = window.ResizeObserver

function render(responseInformation: string, { previewClipped = true } = {}) {
  const copied: string[] = []
  const messages: string[] = []
  window.ResizeObserver = class implements ResizeObserver {
    constructor(private callback: ResizeObserverCallback) {}

    observe(target: Element): void {
      Object.defineProperties(target, {
        clientWidth: { configurable: true, value: previewClipped ? 100 : 200 },
        scrollWidth: { configurable: true, value: 200 },
      })
      this.callback([], this)
    }

    unobserve(): void {}

    disconnect(): void {}
  }
  const wrapper = mount(ResponseInformation, {
    attachTo: document.body,
    props: { responseInformation },
    global: {
      plugins: [ElementPlus],
      mocks: {
        $t: (key: string) => key,
        $tc: (key: string) => key,
        $copyText: async (value: string) => {
          copied.push(value)
          return { text: value, action: 'copy' }
        },
        $message: {
          success: (msg: string) => messages.push(msg),
        },
      },
    },
  })
  return { wrapper, copied, messages }
}

const flushPopover = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('Desktop Response Information display', () => {
  afterEach(async () => {
    await flushPopover()
    window.ResizeObserver = originalResizeObserver
  })

  it('preserves the full value with a single clipboard control and no repeated popover actions', async () => {
    const value = 'responses/' + 'x'.repeat(5000)
    const { wrapper, copied, messages } = render(value)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.response-information-preview').text()).to.equal(value)
    expect(document.body.querySelector('.response-information-value')!.textContent).to.equal(value)
    expect(wrapper.findAll('.copy-response-information').length).to.equal(1)
    const copyButton = wrapper.find('.copy-response-information')
    expect(copyButton.attributes('aria-label')).to.equal('common.copyTarget')
    await copyButton.trigger('click')
    await wrapper.vm.$nextTick()
    expect(copied).to.deep.equal([value])
    expect(messages).to.deep.equal(['common.copyTargetSuccess'])
    wrapper.unmount()
  })

  it('opens full details and dismisses them with Escape, the same trigger, or an outside click', async () => {
    const { wrapper } = render('responses/client-1')
    await wrapper.vm.$nextTick()
    const reference = wrapper.find('.response-information-reference')
    expect(reference.attributes('aria-expanded')).to.equal('false')
    await reference.trigger('click')
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(reference.attributes('aria-expanded')).to.equal('true')
    const popover = document.body.querySelector('.response-information-popover') as HTMLElement
    expect(popover.style.display).not.to.equal('none')
    expect(popover.querySelector('.response-information-value')!.textContent).to.equal('responses/client-1')
    await reference.trigger('keydown', { key: 'Escape', keyCode: 27 })
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(reference.attributes('aria-expanded')).to.equal('false')
    expect(document.activeElement).to.equal(reference.element)
    await reference.trigger('click')
    await flushPopover()
    await wrapper.vm.$nextTick()
    await reference.trigger('click')
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(reference.attributes('aria-expanded')).to.equal('false')
    await reference.trigger('click')
    await flushPopover()
    await wrapper.vm.$nextTick()
    const detail = popover.querySelector('.response-information-value') as HTMLElement
    detail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(reference.attributes('aria-expanded')).to.equal('false')
    expect(document.activeElement).to.equal(reference.element)
    await reference.trigger('click')
    await flushPopover()
    await wrapper.vm.$nextTick()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    document.body.click()
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(reference.attributes('aria-expanded')).to.equal('false')
    wrapper.unmount()
  })

  it('shows a complete short value without an unnecessary duplicate popover', async () => {
    const { wrapper, copied } = render('responses/client-1', { previewClipped: false })
    await wrapper.vm.$nextTick()
    const reference = wrapper.find('.response-information-reference')
    ;(reference.element as HTMLButtonElement).click()
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(reference.attributes('aria-expanded')).to.equal('false')
    await wrapper.find('.copy-response-information').trigger('click')
    await wrapper.vm.$nextTick()
    expect(copied).to.deep.equal(['responses/client-1'])
    wrapper.unmount()
  })

  it('dismisses details with Escape from the copy button or popup container', async () => {
    const { wrapper } = render('responses/client-1')
    try {
      await wrapper.vm.$nextTick()
      const reference = wrapper.find('.response-information-reference')
      await reference.trigger('click')
      await flushPopover()
      await wrapper.vm.$nextTick()
      const copy = wrapper.find('.copy-response-information').element as HTMLButtonElement
      copy.focus()
      copy.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
      await flushPopover()
      await wrapper.vm.$nextTick()
      expect(reference.attributes('aria-expanded')).to.equal('false')
      expect(document.activeElement).to.equal(reference.element)
      await reference.trigger('click')
      await flushPopover()
      await wrapper.vm.$nextTick()
      const popover = document.body.querySelector('.response-information-popover') as HTMLElement
      popover.focus()
      popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
      await flushPopover()
      await wrapper.vm.$nextTick()
      expect(reference.attributes('aria-expanded')).to.equal('false')
      expect(document.activeElement).to.equal(reference.element)
    } finally {
      wrapper.unmount()
    }
  })

  it('closes an open popover when the response changes and copies the new value', async () => {
    const { wrapper, copied } = render('responses/A')
    await wrapper.vm.$nextTick()
    await wrapper.find('.response-information-reference').trigger('click')
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.response-information-reference').attributes('aria-expanded')).to.equal('true')
    await wrapper.setProps({ responseInformation: 'responses/B' })
    await flushPopover()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.response-information-reference').attributes('aria-expanded')).to.equal('false')
    expect(wrapper.find('.response-information-preview').text()).to.equal('responses/B')
    await wrapper.find('.copy-response-information').trigger('click')
    await wrapper.vm.$nextTick()
    expect(copied).to.deep.equal(['responses/B'])
    wrapper.unmount()
  })

  it('hides absent information', async () => {
    const { wrapper } = render('responses/A')
    expect(wrapper.find('.response-information').exists()).to.equal(true)
    await wrapper.setProps({ responseInformation: '' })
    expect(wrapper.find('.response-information').exists()).to.equal(false)
    wrapper.unmount()
  })
})

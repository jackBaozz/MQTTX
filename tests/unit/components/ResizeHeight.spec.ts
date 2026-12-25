import { expect } from 'chai'
import { nextTick } from 'vue'
import { shallowMount, VueWrapper } from '@vue/test-utils'
import ResizeHeight from '@/components/ResizeHeight.vue'

describe('ResizeHeight.vue', () => {
  let wrapper: VueWrapper<any>

  beforeEach(() => {
    wrapper = shallowMount(ResizeHeight, {
      props: {
        modelValue: 100,
      },
    })
  })

  afterEach(() => {
    wrapper.unmount()
    document.body.classList.remove('select-none')
  })

  const startDrag = (clientY = 100) => {
    wrapper.vm.handleMousedown({ clientX: 0, clientY } as MouseEvent)
  }

  const moveTo = (clientY: number) => {
    document.dispatchEvent(new MouseEvent('mousemove', { clientY }))
  }

  it('renders correctly', () => {
    expect(wrapper.find('.resize-height').exists()).to.be.true
  })

  it('emits change on mousemove, measured from the drag start', async () => {
    startDrag(100)
    moveTo(150)

    await nextTick()

    const emitted = wrapper.emitted('change')
    expect(emitted).to.exist
    expect(emitted![0][0]).to.equal(50)
    expect(wrapper.emitted('update:modelValue')![0][0]).to.equal(50)
  })
})

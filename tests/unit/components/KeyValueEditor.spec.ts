import { expect } from 'chai'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import KeyValueEditor from '@/components/KeyValueEditor.vue'

describe('desktop KeyValueEditor', () => {
  it('clears the visible draft when the parent resets the user properties', async () => {
    const wrapper = mount(KeyValueEditor, {
      props: { modelValue: { 'stream-offset': 'earliest' } },
      global: { plugins: [ElementPlus] },
    })
    try {
      await wrapper.setProps({ modelValue: undefined })
      await nextTick()
      expect(
        (wrapper.find('.user-prop-key input, .user-prop-key textarea').element as HTMLInputElement).value,
      ).to.equal('')
      await wrapper.setProps({ modelValue: { 'stream-offset': 'latest' } })
      await nextTick()
      expect(
        (wrapper.find('.user-prop-value input, .user-prop-value textarea').element as HTMLInputElement).value,
      ).to.equal('latest')
    } finally {
      await nextTick()
      wrapper.unmount()
    }
  })

  it('preserves repeated user properties when the first value is empty', async () => {
    const wrapper = mount(KeyValueEditor, {
      props: { modelValue: { tag: ['', 'second'] } },
      global: { plugins: [ElementPlus] },
    })
    try {
      await wrapper.findAll('.user-prop-value')[1].find('input, textarea').setValue('updated')
      await nextTick()
      expect(wrapper.emitted('change')?.pop()?.[0]).to.deep.equal({ tag: ['', 'updated'] })
    } finally {
      await nextTick()
      wrapper.unmount()
    }
  })

  it('treats JavaScript prototype names as ordinary user property keys', async () => {
    const wrapper = mount(KeyValueEditor, {
      props: { modelValue: JSON.parse('{"__proto__":"first","constructor":"second"}') },
      global: { plugins: [ElementPlus] },
    })
    try {
      await wrapper.findAll('.user-prop-value')[1].find('input, textarea').setValue('updated')
      await nextTick()
      expect(JSON.stringify(wrapper.emitted('change')?.pop()?.[0])).to.equal(
        '{"__proto__":"first","constructor":"updated"}',
      )
    } finally {
      await nextTick()
      wrapper.unmount()
    }
  })
})

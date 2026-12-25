import { expect } from 'chai'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import KeyValueEditor from '@/components/KeyValueEditor.vue'
import WebKeyValueEditor from '../../../web/src/components/KeyValueEditor.vue'

for (const [name, component, propName] of [
  ['desktop', KeyValueEditor, 'modelValue'],
  ['web', WebKeyValueEditor, 'value'],
] as const) {
  describe(`${name} KeyValueEditor`, () => {
    it('clears the visible draft when the parent resets the user properties', async () => {
      const wrapper = mount(component, {
        props: { [propName]: { 'stream-offset': 'earliest' } },
        global: { plugins: [ElementPlus] },
      })
      try {
        await wrapper.setProps({ [propName]: undefined })
        await nextTick()
        expect(
          (wrapper.find('.user-prop-key input, .user-prop-key textarea').element as HTMLInputElement).value,
        ).to.equal('')
        await wrapper.setProps({ [propName]: { 'stream-offset': 'latest' } })
        await nextTick()
        expect(
          (wrapper.find('.user-prop-value input, .user-prop-value textarea').element as HTMLInputElement).value,
        ).to.equal('latest')
      } finally {
        wrapper.unmount()
      }
    })

    it('preserves repeated user properties when the first value is empty', async () => {
      const wrapper = mount(component, {
        props: { [propName]: { tag: ['', 'second'] } },
        global: { plugins: [ElementPlus] },
      })
      try {
        await wrapper.findAll('.user-prop-value')[1].find('input, textarea').setValue('updated')
        await nextTick()
        expect(wrapper.emitted('change')?.pop()?.[0]).to.deep.equal({ tag: ['', 'updated'] })
      } finally {
        wrapper.unmount()
      }
    })

    it('treats JavaScript prototype names as ordinary user property keys', async () => {
      const wrapper = mount(component, {
        props: { [propName]: JSON.parse('{"__proto__":"first","constructor":"second"}') },
        global: { plugins: [ElementPlus] },
      })
      try {
        await wrapper.findAll('.user-prop-value')[1].find('input, textarea').setValue('updated')
        await nextTick()
        expect(JSON.stringify(wrapper.emitted('change')?.pop()?.[0])).to.equal(
          '{"__proto__":"first","constructor":"updated"}',
        )
      } finally {
        wrapper.unmount()
      }
    })
  })
}

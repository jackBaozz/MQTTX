import { expect } from 'chai'
import { shallowMount } from '@vue/test-utils'
import MqttProperties from '@/components/MqttProperties.vue'

describe('Read-only MQTT User Properties', () => {
  it('renders repeated keys in entry and value order as selectable text', () => {
    const wrapper = shallowMount(MqttProperties, {
      props: { properties: { userProperties: { first: ['one', 'two'], second: 'three', empty: '' } } },
      global: { mocks: { $t: (key: string) => key } },
    })
    expect(
      wrapper
        .findAll('.property-row')
        .map((row) => [row.find('.property-key').text(), row.find('.property-value').text()]),
    ).to.deep.equal([
      ['first', 'one'],
      ['first', 'two'],
      ['second', 'three'],
      ['empty', ''],
    ])
    expect(wrapper.find('textarea').exists()).to.equal(false)
    wrapper.unmount()
  })

  it('escapes markup and preserves multiline property values', () => {
    const wrapper = shallowMount(MqttProperties, {
      props: { properties: { userProperties: { key: '<script>\nvalue' } } },
      global: { mocks: { $t: (key: string) => key } },
    })
    expect(wrapper.find('.property-value').element.textContent).to.equal('<script>\nvalue')
    expect(wrapper.find('script').exists()).to.equal(false)
    wrapper.unmount()
  })
})

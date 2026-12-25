import { expect } from 'chai'
import { mount } from '@vue/test-utils'
import AgentStep from '@/components/agent/AgentStep.vue'
import AgentStepGroup from '@/components/agent/AgentStepGroup.vue'

/** Mounts the step with stubbed translations */
const mountStep = (toolName: string, state = 'done') => {
  const part = { type: 'tool', toolCallId: 'c1', toolName, input: {}, state }
  return mount(AgentStep, {
    props: { part: part as any },
    global: { mocks: { $t: (key: string) => key, $tc: (key: string) => key } },
  })
}

/** Mounts the group with stubbed translations */
const mountGroup = (toolNames: string[]) => {
  const steps = toolNames.map((toolName, index) => ({
    type: 'tool',
    toolCallId: `c${index}`,
    toolName,
    input: {},
    state: 'done',
  }))
  return mount(AgentStepGroup, {
    props: { steps: steps as any },
    global: { mocks: { $t: (key: string) => key, $tc: (key: string) => key } },
  })
}

describe('AgentStep tool name', () => {
  it('should show the tool name in every state of a MQTT tool step', () => {
    for (const state of ['running', 'done', 'error', 'denied']) {
      const wrapper = mountStep('get_settings', state)
      const tag = wrapper.find('.tool-name')

      expect(tag.exists(), state).to.equal(true)
      expect(tag.text(), state).to.equal('get_settings')
      wrapper.unmount()
    }
  })

  it('should not repeat the tool name of an MCP step, whose label already names the server and tool', () => {
    const wrapper = mountStep('srv__do_it')

    expect(wrapper.find('.tool-name').exists()).to.equal(false)
    wrapper.unmount()
  })

  it('should name the tools of a collapsed group once each, in the order they first ran', () => {
    const wrapper = mountGroup(['connect', 'subscribe', 'connect'])

    expect(wrapper.find('.tool-names').text()).to.equal('connect, subscribe')
    wrapper.unmount()
  })

  it('should show only the tool part of an MCP tool in the group title', () => {
    const wrapper = mountGroup(['srv__do_it'])

    expect(wrapper.find('.tool-names').text()).to.equal('do_it')
    wrapper.unmount()
  })
})

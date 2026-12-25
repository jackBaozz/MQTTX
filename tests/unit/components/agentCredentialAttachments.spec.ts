import { expect } from 'chai'
import { shallowMount } from '@vue/test-utils'
import AgentComposer from '@/components/agent/AgentComposer.vue'

describe('Agent credential attachments', () => {
  it('directs credential files and pasted PEM to the private card', async () => {
    const warnings: string[] = []
    const wrapper = shallowMount(AgentComposer, {
      props: { value: '-----BEGIN PRIVATE KEY-----' },
      global: {
        mocks: {
          $t: (key: string) => key,
          $message: { warning: (message: string) => warnings.push(message) },
        },
      },
    })
    const composer = wrapper.vm as unknown as {
      addFiles(files: File[]): Promise<void>
      snapshotDraft(): { attachments: unknown[] } | null
      send(): unknown
    }
    const file = (name: string, data: string) =>
      ({
        name,
        size: data.length,
        slice: (from: number, to: number) => ({
          arrayBuffer: async () => new TextEncoder().encode(data.slice(from, to)).buffer,
        }),
      } as File)
    await composer.addFiles([
      file('client.key', ''),
      file('notes.txt', 'x'.repeat(5000) + '-----BEGIN CERTIFICATE-----'),
    ])
    expect(composer.snapshotDraft()!.attachments).to.be.empty
    expect(composer.send()).to.equal('')

    await wrapper.setProps({ isResponseStreaming: true })
    await wrapper.find('[data-test="queue-send"]').trigger('click')
    expect(wrapper.emitted('enqueue')).to.equal(undefined)
    expect(warnings).to.deep.equal(Array(4).fill('agent.attachments.needsFile'))
    wrapper.unmount()
  })
})

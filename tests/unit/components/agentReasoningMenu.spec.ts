import { expect } from 'chai'
import fs from 'fs'
import path from 'path'
import { parse } from '@vue/compiler-sfc'
import AgentComposer from '@/components/agent/AgentComposer.vue'
import { AGENT_REASONING_LEVELS, DEFAULT_AGENT_REASONING } from '@/utils/ai/reasoning'

// Event names the panel listens for on <agent-composer>
const panelComposerEvents = (): string[] => {
  const source = fs.readFileSync(path.resolve(process.cwd(), 'src/components/agent/AgentPanel.vue'), 'utf8')
  const ast = parse(source).descriptor.template!.ast!
  const find = (node: any): any =>
    node?.type === 1 && node?.tag === 'agent-composer' ? node : (node?.children ?? []).map(find).find(Boolean)
  return (find(ast)?.props ?? [])
    .filter((entry: any) => entry.type === 7 && entry.name === 'on' && entry.arg?.content)
    .map((entry: any) => entry.arg.content as string)
}

const computed = (name: string, ctx: any) => (AgentComposer as any).computed[name].call(ctx)

describe('Agent reasoning menu', () => {
  it('should send the chosen strength under an event name the panel listens for', () => {
    const emitted: Array<{ name: string; level: string }> = []
    const composer = { $emit: (name: string, level: string) => emitted.push({ name, level }) }

    ;(AgentComposer as any).methods.chooseReasoning.call(composer, 'high')

    expect(emitted).to.have.length(1)
    expect(emitted[0].level).to.equal('high')
    expect(panelComposerEvents()).to.include(emitted[0].name)
  })

  it('should offer every level, starting with the provider default', () => {
    const levels = computed('reasoningLevels', {})

    expect(levels).to.deep.equal([...AGENT_REASONING_LEVELS])
    expect(levels[0]).to.equal(DEFAULT_AGENT_REASONING)
  })

  it('should only offer the levels the current model honours', () => {
    expect(computed('reasoningLevels', { model: 'gpt-5' })).to.deep.equal(['provider-default', 'low', 'medium', 'high'])
  })

  it('should highlight the level that applies to the current model', () => {
    expect(computed('currentReasoning', { model: 'gpt-5', agentReasoning: 'max' })).to.equal('high')
    expect(computed('currentReasoning', { model: 'gpt-5.2', agentReasoning: 'max' })).to.equal('max')
  })

  it('should hide the strength control for a model that cannot control it', () => {
    expect(computed('showReasoning', { model: 'gpt-5.2' })).to.equal(true)
    expect(computed('showReasoning', { model: 'gpt-4o' })).to.equal(false)
    expect(computed('showReasoning', { model: 'my-custom-model' })).to.equal(true)
  })

  it('should show the level next to the model name only when one is chosen', () => {
    expect(computed('showModelLevel', { model: 'gpt-5.2', currentReasoning: 'high' })).to.equal(true)
    expect(computed('showModelLevel', { model: 'gpt-4o', currentReasoning: 'high' })).to.equal(false)
    expect(computed('showModelLevel', { model: 'gpt-5.2', currentReasoning: DEFAULT_AGENT_REASONING })).to.equal(false)
  })

  it('should render the strength as a select of the offered levels wired to chooseReasoning', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/components/agent/AgentComposer.vue'), 'utf8')
    const ast = parse(source).descriptor.template!.ast!
    const attr = (node: any, name: string) =>
      (node?.props ?? []).find((entry: any) => entry.type === 6 && entry.name === name)?.value?.content as
        | string
        | undefined
    const directive = (node: any, name: string, arg?: string) =>
      (node?.props ?? []).find(
        (entry: any) => entry.type === 7 && entry.name === name && (!arg || entry.arg?.content === arg),
      )
    const findSelect = (node: any): any => {
      if (node?.type === 1 && attr(node, 'data-test') === 'reasoning-select') return node
      for (const child of node?.children ?? []) {
        const found = findSelect(child)
        if (found) return found
      }
      return undefined
    }

    const select = findSelect(ast)
    expect(select?.tag, 'reasoning select').to.equal('select')
    expect(directive(select, 'bind', 'value')?.exp?.content).to.equal('currentReasoning')
    expect(directive(select, 'on', 'change')?.exp?.content).to.include('chooseReasoning')
    // One option per offered level
    const option = select.children.find((child: any) => child.type === 1 && child.tag === 'option')
    expect(directive(option, 'for')?.exp?.content).to.include('reasoningLevels')
  })
})

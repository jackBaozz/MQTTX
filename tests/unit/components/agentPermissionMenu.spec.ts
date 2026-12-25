import { expect } from 'chai'
import fs from 'fs'
import path from 'path'
import { parse } from '@vue/compiler-sfc'
import AgentComposer from '@/components/agent/AgentComposer.vue'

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

describe('Agent permission menu', () => {
  it('should send the chosen mode under an event name the panel listens for', () => {
    const emitted: string[] = []
    const composer = { $emit: (name: string, mode: string) => mode === 'auto' && emitted.push(name) }

    ;(AgentComposer as any).methods.chooseMode.call(composer, 'auto')

    expect(emitted).to.have.length(1)
    expect(panelComposerEvents()).to.include(emitted[0])
  })
})

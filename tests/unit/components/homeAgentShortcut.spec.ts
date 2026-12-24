import '../mocks/browserStorage'
import { expect } from 'chai'
import Home from '@/views/Home.vue'
import { agentRouteLocation } from '@/utils/ai/agent/agentRoute'

describe('Home global Agent shortcut', () => {
  const onGlobalAgentKeydown = (Home as any).options.methods.onGlobalAgentKeydown as (event: KeyboardEvent) => void

  const createContext = (overrides: Record<string, any> = {}) => {
    const pushed: unknown[] = []
    const ctx: any = {
      enableAgent: true,
      agentActivated: false,
      $refs: {},
      $router: {
        push: (location: unknown) => {
          pushed.push(location)
          return Promise.resolve()
        },
      },
      ...overrides,
    }
    return { ctx, pushed }
  }

  const createShortcutEvent = () => {
    let prevented = false
    const event = {
      metaKey: true,
      ctrlKey: false,
      key: 'j',
      preventDefault: () => {
        prevented = true
      },
    } as unknown as KeyboardEvent
    return { event, wasPrevented: () => prevented }
  }

  it('activates Agent and navigates to the Agent route on first Cmd/Ctrl+J when enabled', () => {
    const { ctx, pushed } = createContext({ enableAgent: true, agentActivated: false })
    const { event, wasPrevented } = createShortcutEvent()

    onGlobalAgentKeydown.call(ctx, event)

    expect(wasPrevented()).to.equal(true)
    expect(ctx.agentActivated).to.equal(true)
    expect(pushed).to.deep.equal([agentRouteLocation()])
  })

  it('ignores Cmd/Ctrl+J when Agent is disabled or already activated', () => {
    const disabled = createContext({ enableAgent: false, agentActivated: false })
    const disabledEvent = createShortcutEvent()
    onGlobalAgentKeydown.call(disabled.ctx, disabledEvent.event)
    expect(disabledEvent.wasPrevented()).to.equal(false)
    expect(disabled.ctx.agentActivated).to.equal(false)
    expect(disabled.pushed).to.deep.equal([])

    const activated = createContext({ enableAgent: true, agentActivated: true })
    const activatedEvent = createShortcutEvent()
    onGlobalAgentKeydown.call(activated.ctx, activatedEvent.event)
    expect(activatedEvent.wasPrevented()).to.equal(false)
    expect(activated.pushed).to.deep.equal([])
  })
})

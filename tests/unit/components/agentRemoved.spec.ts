import '../mocks/browserStorage'
import { expect } from 'chai'
import Leftbar from '@/components/Leftbar.vue'
import Home from '@/views/Home.vue'
import routes from '@/router/routes'

// jsdom lacks an API Monaco calls while registering its clipboard contribution
if (typeof document !== 'undefined' && typeof document.queryCommandSupported !== 'function') {
  ;(document as any).queryCommandSupported = () => false
}
const Settings = require('@/views/settings/index.vue').default

describe('MQTTX Agent removal', () => {
  it('removes Agent icon and actions from Leftbar', () => {
    const options = (Leftbar as any).options
    expect(options.components?.AgentIcon).to.equal(undefined)
    expect(options.methods?.openAgent).to.equal(undefined)
  })

  it('removes AgentPanel and global Agent shortcut from Home', () => {
    const options = (Home as any).options
    expect(options.components?.AgentPanel).to.equal(undefined)
    expect(options.methods?.onGlobalAgentKeydown).to.equal(undefined)
  })

  it('removes MCPSettings and AiProviderIcon from Settings', () => {
    const options = (Settings as any).options
    expect(options.components?.MCPSettings).to.equal(undefined)
    expect(options.components?.AiProviderIcon).to.equal(undefined)
    expect(options.methods?.handleInstallCLI).to.equal(undefined)
  })

  it('redirects /agent routes back to /recent_connections', () => {
    const homeRoute = routes.find((route) => route.name === 'Home')
    const agentRoute = homeRoute?.children?.find((route) => route.name === 'Agent')
    expect(agentRoute?.path).to.equal('/agent/:conversationId?')
    expect(agentRoute?.redirect).to.equal('/recent_connections')
  })
})

import '../mocks/browserStorage'
import { expect } from 'chai'
import Leftbar from '@/components/Leftbar.vue'
import Home from '@/views/Home.vue'
import routes from '@/router/routes'

// jsdom lacks an API Monaco calls while registering its clipboard contribution
if (typeof document !== 'undefined' && typeof document.queryCommandSupported !== 'function') {
  ;(document as any).queryCommandSupported = () => false
}
const getComponentOptions = (comp: any) => comp?.options ?? comp

describe('MQTTX Agent removal', () => {
  it('removes Agent icon and actions from Leftbar', () => {
    const options = getComponentOptions(Leftbar)
    expect(options.components?.AgentIcon).to.equal(undefined)
    expect(options.methods?.openAgent).to.equal(undefined)
  })

  it('removes AgentPanel and global Agent shortcut from Home', () => {
    const options = getComponentOptions(Home)
    expect(options.components?.AgentPanel).to.equal(undefined)
    expect(options.methods?.onGlobalAgentKeydown).to.equal(undefined)
  })

  it('removes MCPSettings and AiProviderIcon from Settings', async () => {
    const Settings = (await import('@/views/settings/index.vue')).default
    const options = getComponentOptions(Settings)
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

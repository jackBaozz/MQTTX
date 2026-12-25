import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import routes from './routes'
import useServices from '@/database/useServices'
import store from '@/store'

const router = createRouter({
  history: createWebHashHistory(),
  scrollBehavior(to, _from, savedPosition) {
    if (to.meta?.keepAlive && savedPosition) {
      return savedPosition
    }
    return { left: 0, top: 0 }
  },
  routes: routes as RouteRecordRaw[],
})

router.beforeEach(async (to, _from, next) => {
  // The Agent panel is not mounted while the Agent is disabled, so send the user to the switch in Settings
  if (to.name === 'Agent' && !store.getters.enableAgent) {
    next({ name: 'Settings' })
    return
  }
  if (to.name === 'Connections') {
    const { currentConnectionId } = store.state.app || {}
    const { connectionService } = useServices()
    const lastestId: string | undefined = await connectionService.getLeatestId()
    if (lastestId) {
      next({ path: `/recent_connections/${currentConnectionId || lastestId}` })
    } else {
      next()
    }
  } else {
    next()
  }
})

export default router

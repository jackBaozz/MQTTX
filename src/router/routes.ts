import Home from '@/views/Home.vue'

const routes: Routes[] = [
  {
    path: '/',
    redirect: '/recent_connections',
    name: 'Home',
    component: Home,
    children: [
      { path: '/recent_connections', name: 'Connections', component: () => import('@/views/connections/index.vue') },
      {
        path: '/recent_connections/:id',
        name: 'ConnectionDetails',
        component: () => import('@/views/connections/index.vue'),
      },
      {
        path: '/viewer',
        name: 'Viewer',
        component: () => import('@/views/viewer/index.vue'),
        redirect: '/viewer/topic_tree',
        children: [
          {
            path: 'topic_tree',
            name: 'TopicTree',
            component: () => import('@/views/viewer/TopicTree.vue'),
          },
          {
            path: 'dashboard',
            name: 'Dashboard',
            component: () => import('@/views/viewer/dashboard/index.vue'),
          },
          {
            path: 'traffic_monitor',
            name: 'TrafficMonitor',
            component: () => import('@/views/viewer/TrafficMonitor.vue'),
          },
          {
            path: 'payload_inspector',
            name: 'PayloadInspector',
            component: () => import('@/views/viewer/PayloadInspector.vue'),
          },
        ],
      },
      {
        path: '/monitor',
        name: 'Monitor',
        component: () => import('@/views/monitor/index.vue'),
        redirect: '/monitor/board',
        children: [
          {
            path: 'dashboard',
            name: 'MonitorDashboard',
            component: () => import('@/views/monitor/MonitorDashboard.vue'),
          },
          {
            path: 'producer',
            name: 'MonitorProducer',
            component: () => import('@/views/monitor/MonitorProducer.vue'),
          },
          {
            path: 'board',
            name: 'MonitorBoard',
            component: () => import('@/views/monitor/MonitorBoard.vue'),
          },
        ],
      },
      { path: '/history', name: 'MessageHistory', component: () => import('@/views/history/index.vue') },
      { path: '/settings', name: 'Settings', component: () => import('@/views/settings/index.vue') },
      { path: '/about', name: 'About', component: () => import('@/views/about/index.vue') },
      { path: '/script', name: 'Script', component: () => import('@/views/script/index.vue') },
      { path: '/log', name: 'Log', component: () => import('@/views/log/index.vue') },
      { path: '/new_window/:id', name: 'newWindow', component: () => import('@/views/window/Window.vue') },
      // The Agent, Cloud and Help pages were removed from the sidebar; old bookmarks
      // and typed addresses land on the connections page instead of a blank view.
      // The redirect resolves before render, so `component` is never mounted.
      { path: '/agent/:conversationId?', name: 'Agent', redirect: '/recent_connections', component: Home },
      { path: '/cloud', name: 'Cloud', redirect: '/recent_connections', component: Home },
      { path: '/help', name: 'Help', redirect: '/recent_connections', component: Home },
    ],
  },
]

export default routes

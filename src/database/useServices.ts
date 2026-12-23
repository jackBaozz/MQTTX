import { Container } from 'typedi'
import ConnectionService from './services/ConnectionService'
import ConnectionTransferService from './services/ConnectionTransferService'
import WillService from './services/WillService'
import SettingService from './services/SettingService'
import CollectionService from './services/CollectionService'
import SubscriptionService from './services/SubscriptionService'
import HistoryMessageHeaderService from './services/HistoryMessageHeaderService'
import HistoryMessagePayloadService from './services/HistoryMessagePayloaderService'
import MessageService from './services/MessageService'
import ScriptService from './services/ScriptService'
import AgentMessageService from './services/AgentMessageService'
import AgentConversationService from './services/AgentConversationService'
import TopicNodeService from './services/TopicNodeService'
import DashboardService from './services/DashboardService'
import WidgetService from './services/WidgetService'

type Services = {
  connectionService: ConnectionService
  connectionTransferService: ConnectionTransferService
  willService: WillService
  settingService: SettingService
  collectionService: CollectionService
  subscriptionService: SubscriptionService
  historyMessageHeaderService: HistoryMessageHeaderService
  historyMessagePayloadService: HistoryMessagePayloadService
  messageService: MessageService
  scriptService: ScriptService
  agentMessageService: AgentMessageService
  agentConversationService: AgentConversationService
  topicNodeService: TopicNodeService
  dashboardService: DashboardService
  widgetService: WidgetService
}

export default function useServices(): Services {
  // Renderers reach the services through the main process (the only one with a
  // TypeORM connection); see main/databaseBridge.ts. Main-process callers (export,
  // update check) and the unit-test runtime (where process.type is undefined)
  // keep using the instances directly.
  if (process.type === 'renderer') {
    // Required lazily so the main-process bundle never runs the renderer module
    // (it touches `ipcRenderer`, which does not exist there).
    const { createServiceProxy } = require('./rendererServices') as typeof import('./rendererServices')
    return createRendererServices(createServiceProxy)
  }
  const connectionService = Container.get(ConnectionService)
  const connectionTransferService = Container.get(ConnectionTransferService)
  const willService = Container.get(WillService)
  const settingService = Container.get(SettingService)
  const collectionService = Container.get(CollectionService)
  const subscriptionService = Container.get(SubscriptionService)
  const historyMessageHeaderService = Container.get(HistoryMessageHeaderService)
  const historyMessagePayloadService = Container.get(HistoryMessagePayloadService)
  const messageService = Container.get(MessageService)
  const scriptService = Container.get(ScriptService)
  const agentMessageService = Container.get(AgentMessageService)
  const agentConversationService = Container.get(AgentConversationService)
  const topicNodeService = Container.get(TopicNodeService)
  const dashboardService = Container.get(DashboardService)
  const widgetService = Container.get(WidgetService)

  return {
    connectionService,
    connectionTransferService,
    willService,
    settingService,
    collectionService,
    subscriptionService,
    historyMessageHeaderService,
    historyMessagePayloadService,
    messageService,
    scriptService,
    agentMessageService,
    agentConversationService,
    topicNodeService,
    dashboardService,
    widgetService,
  }
}

/** One proxy per service, built once: the proxies are lazy and hold no state. */
let rendererServices: Services | undefined
const createRendererServices = (
  createServiceProxy: typeof import('./rendererServices').createServiceProxy,
): Services => {
  rendererServices ??= {
    connectionService: createServiceProxy<ConnectionService>('connectionService'),
    connectionTransferService: createServiceProxy<ConnectionTransferService>('connectionTransferService'),
    willService: createServiceProxy<WillService>('willService'),
    settingService: createServiceProxy<SettingService>('settingService'),
    collectionService: createServiceProxy<CollectionService>('collectionService'),
    subscriptionService: createServiceProxy<SubscriptionService>('subscriptionService'),
    historyMessageHeaderService: createServiceProxy<HistoryMessageHeaderService>('historyMessageHeaderService'),
    historyMessagePayloadService: createServiceProxy<HistoryMessagePayloadService>('historyMessagePayloadService'),
    messageService: createServiceProxy<MessageService>('messageService'),
    scriptService: createServiceProxy<ScriptService>('scriptService'),
    agentMessageService: createServiceProxy<AgentMessageService>('agentMessageService'),
    agentConversationService: createServiceProxy<AgentConversationService>('agentConversationService'),
    topicNodeService: createServiceProxy<TopicNodeService>('topicNodeService'),
    dashboardService: createServiceProxy<DashboardService>('dashboardService'),
    widgetService: createServiceProxy<WidgetService>('widgetService'),
  }
  return rendererServices
}

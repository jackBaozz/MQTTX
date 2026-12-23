import { isTauri } from '@/platform/tauri'
import { createServiceProxy } from './rendererServices'
import type ConnectionService from './services/ConnectionService'
import type ConnectionTransferService from './services/ConnectionTransferService'
import type WillService from './services/WillService'
import type SettingService from './services/SettingService'
import type CollectionService from './services/CollectionService'
import type SubscriptionService from './services/SubscriptionService'
import type HistoryMessageHeaderService from './services/HistoryMessageHeaderService'
import type HistoryMessagePayloadService from './services/HistoryMessagePayloaderService'
import type MessageService from './services/MessageService'
import type ScriptService from './services/ScriptService'
import type AgentMessageService from './services/AgentMessageService'
import type AgentConversationService from './services/AgentConversationService'
import type TopicNodeService from './services/TopicNodeService'
import type DashboardService from './services/DashboardService'
import type WidgetService from './services/WidgetService'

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

/** One proxy per service, built once: the proxies are lazy and hold no state. */
let rendererServices: Services | undefined
const getRendererServices = (): Services => {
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

export default function useServices(): Services {
  // Guarded with NODE_ENV !== 'test' so webpack dead-code eliminates TypeORM,
  // typedi, and sqlite3 service imports from browser/Tauri builds while Node
  // unit tests keep using Container.get(...) directly.
  if (process.env.NODE_ENV !== 'test') {
    return getRendererServices()
  }
  if (isTauri() || (typeof window !== 'undefined' && typeof process?.versions?.node === 'undefined')) {
    return getRendererServices()
  }

  const { Container } = require('typedi') as typeof import('typedi')
  const ConnectionServiceCtor = require('./services/ConnectionService').default as typeof ConnectionService
  const ConnectionTransferServiceCtor =
    require('./services/ConnectionTransferService').default as typeof ConnectionTransferService
  const WillServiceCtor = require('./services/WillService').default as typeof WillService
  const SettingServiceCtor = require('./services/SettingService').default as typeof SettingService
  const CollectionServiceCtor = require('./services/CollectionService').default as typeof CollectionService
  const SubscriptionServiceCtor = require('./services/SubscriptionService').default as typeof SubscriptionService
  const HistoryMessageHeaderServiceCtor =
    require('./services/HistoryMessageHeaderService').default as typeof HistoryMessageHeaderService
  const HistoryMessagePayloadServiceCtor =
    require('./services/HistoryMessagePayloaderService').default as typeof HistoryMessagePayloadService
  const MessageServiceCtor = require('./services/MessageService').default as typeof MessageService
  const ScriptServiceCtor = require('./services/ScriptService').default as typeof ScriptService
  const AgentMessageServiceCtor = require('./services/AgentMessageService').default as typeof AgentMessageService
  const AgentConversationServiceCtor =
    require('./services/AgentConversationService').default as typeof AgentConversationService
  const TopicNodeServiceCtor = require('./services/TopicNodeService').default as typeof TopicNodeService
  const DashboardServiceCtor = require('./services/DashboardService').default as typeof DashboardService
  const WidgetServiceCtor = require('./services/WidgetService').default as typeof WidgetService

  return {
    connectionService: Container.get(ConnectionServiceCtor),
    connectionTransferService: Container.get(ConnectionTransferServiceCtor),
    willService: Container.get(WillServiceCtor),
    settingService: Container.get(SettingServiceCtor),
    collectionService: Container.get(CollectionServiceCtor),
    subscriptionService: Container.get(SubscriptionServiceCtor),
    historyMessageHeaderService: Container.get(HistoryMessageHeaderServiceCtor),
    historyMessagePayloadService: Container.get(HistoryMessagePayloadServiceCtor),
    messageService: Container.get(MessageServiceCtor),
    scriptService: Container.get(ScriptServiceCtor),
    agentMessageService: Container.get(AgentMessageServiceCtor),
    agentConversationService: Container.get(AgentConversationServiceCtor),
    topicNodeService: Container.get(TopicNodeServiceCtor),
    dashboardService: Container.get(DashboardServiceCtor),
    widgetService: Container.get(WidgetServiceCtor),
  }
}

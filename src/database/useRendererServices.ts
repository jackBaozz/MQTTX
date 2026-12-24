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

export type Services = {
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

export default function useServices(): Services {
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

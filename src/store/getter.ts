import { effectiveLowGraphicsMode, type LowGraphicsPreference } from '@/utils/lowGraphics'

const getters = {
  currentTheme: (state: State) => state.app.currentTheme,
  currentLang: (state: State) => state.app.currentLang,
  autoCheck: (state: State) => state.app.autoCheck,
  autoResub: (state: State) => state.app.autoResub,
  syncOsTheme: (state: State) => state.app.syncOsTheme,
  maxReconnectTimes: (state: State) => state.app.maxReconnectTimes,
  connectionTreeState: (state: State) => state.app.connectionTreeState,
  activeConnection: (state: State) => state.app.activeConnection,
  showClientInfo: (state: State) => state.app.showClientInfo,
  unreadMessageCount: (state: State) => state.app.unreadMessageCount,
  willMessageVisible: (state: State) => state.app.willMessageVisible,
  advancedVisible: (state: State) => state.app.advancedVisible,
  allConnections: (state: State) => state.app.allConnections,
  currentScript: (state: State) => state.app.currentScript,
  multiTopics: (state: State) => state.app.multiTopics,
  jsonHighlight: (state: State) => state.app.jsonHighlight,
  logLevel: (state: State) => state.app.logLevel,
  showConnectionList: (state: State) => state.app.showConnectionList,
  connectDatabaseFailMessage: (state: State) => state.app.connectDatabaseFailMessage,
  ignoreQoS0Message: (state: State) => state.app.ignoreQoS0Message,
  topicWhitespaceDetection: (state: State) => state.app.topicWhitespaceDetection,
  decompressGzip: (state: State) => state.app.decompressGzip,
  maxPayloadDisplaySize: (state: State) => state.app.maxPayloadDisplaySize,
  enableHardwareAcceleration: (state: State) => state.app.enableHardwareAcceleration,
  lowGraphicsPreference: (state: State): LowGraphicsPreference => state.app.lowGraphicsPreference,
  lowGraphicsDetected: (state: State): boolean => state.app.lowGraphicsDetected,
  lowGraphicsMode: (state: State): boolean =>
    effectiveLowGraphicsMode(state.app.lowGraphicsPreference, state.app.lowGraphicsDetected),
  batchPublishEnabled: (state: State): boolean => state.app.batchPublishEnabled,
  batchStorageMode: (state: State): App['batchStorageMode'] => state.app.batchStorageMode,
  batchMaxItems: (state: State): number => state.app.batchMaxItems,
  batchMaxBytes: (state: State): number => state.app.batchMaxBytes,
}

export default getters

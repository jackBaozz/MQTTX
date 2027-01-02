import { ipcMain } from 'electron'
import { ConsumerConfig, ConsumerSourceConfig, MonitorWindowMinutes, ProducerTaskConfig } from '@/utils/monitorProtocol'
import { TestCollectorInput, monitorManager } from './MonitorManager'

let registered = false

export const registerMonitorIpc = (): void => {
  if (registered) return
  registered = true

  ipcMain.handle('monitor:getState', () => monitorManager.getState())
  ipcMain.on('monitor:subscribe', (event) => {
    monitorManager.subscribeWindow(event.sender)
  })
  ipcMain.on('monitor:unsubscribe', (event) => {
    monitorManager.unsubscribeWindow(event.sender)
  })
  ipcMain.handle('monitor:saveProducerTask', (_event, task: ProducerTaskConfig) => {
    if (!task || typeof task !== 'object') {
      throw new Error('Invalid producer task payload')
    }
    return monitorManager.saveProducerTask(task)
  })
  ipcMain.handle('monitor:deleteProducerTask', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('Invalid task ID')
    return monitorManager.deleteProducerTask(taskId)
  })
  ipcMain.handle('monitor:startProducer', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('Invalid task ID')
    return monitorManager.startProducer(taskId)
  })
  ipcMain.handle('monitor:stopProducer', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('Invalid task ID')
    return monitorManager.stopProducer(taskId)
  })
  ipcMain.handle('monitor:testCollector', (_event, input: TestCollectorInput) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid collector test input')
    return monitorManager.testCollector(input)
  })
  ipcMain.handle('monitor:testConnection', (_event, connectionId: unknown) => {
    if (typeof connectionId !== 'string' || !connectionId) throw new Error('Invalid connection ID')
    return monitorManager.testConnection(connectionId)
  })
  ipcMain.handle('monitor:testConnections', (_event, connectionIds: unknown) => {
    if (!Array.isArray(connectionIds)) throw new Error('Invalid connection ID list')
    return monitorManager.testConnections(connectionIds.filter((id): id is string => typeof id === 'string'))
  })
  ipcMain.handle('monitor:getConsumerSources', () => monitorManager.getState().consumerSources)
  ipcMain.handle('monitor:saveConsumerSources', (_event, sources: ConsumerSourceConfig[]) => {
    if (!Array.isArray(sources)) throw new Error('Invalid consumer sources payload')
    return monitorManager.saveConsumerSources(sources)
  })
  ipcMain.handle('monitor:upsertConsumerSource', (_event, source: ConsumerSourceConfig) => {
    if (!source || typeof source !== 'object') throw new Error('Invalid consumer source payload')
    return monitorManager.upsertConsumerSource(source)
  })
  ipcMain.handle('monitor:deleteConsumerSource', (_event, sourceId: unknown) => {
    if (typeof sourceId !== 'string' || !sourceId) throw new Error('Invalid source ID')
    return monitorManager.deleteConsumerSource(sourceId)
  })
  ipcMain.handle('monitor:startConsumerSources', (_event, sourceIds?: unknown) =>
    monitorManager.startAllConsumerSources(Array.isArray(sourceIds) ? (sourceIds as string[]) : undefined),
  )
  ipcMain.handle('monitor:stopConsumerSources', (_event, sourceIds?: unknown) =>
    monitorManager.stopAllConsumerSources(Array.isArray(sourceIds) ? (sourceIds as string[]) : undefined),
  )
  ipcMain.handle('monitor:startConsumer', (_event, config?: Partial<ConsumerConfig>) =>
    monitorManager.startConsumer(config),
  )
  ipcMain.handle('monitor:stopConsumer', () => monitorManager.stopConsumer())
  ipcMain.handle('monitor:saveConsumerConfig', (_event, config: Partial<ConsumerConfig>) => {
    if (!config || typeof config !== 'object') throw new Error('Invalid consumer config')
    return monitorManager.saveConsumerConfig(config)
  })
  ipcMain.handle(
    'monitor:getNodeHistory',
    (_event, nodeId: unknown, windowMinutes?: MonitorWindowMinutes, sourceId?: unknown, nodeKey?: unknown) => {
      if (typeof nodeId !== 'string' || !nodeId) return []
      return monitorManager.getNodeHistory(
        nodeId,
        windowMinutes,
        typeof sourceId === 'string' ? sourceId : undefined,
        typeof nodeKey === 'string' ? nodeKey : undefined,
      )
    },
  )
  ipcMain.handle('monitor:getAllNodeHistories', (_event, windowMinutes?: MonitorWindowMinutes) =>
    monitorManager.getAllNodeHistories(windowMinutes),
  )
  ipcMain.handle('monitor:getNodeMessages', (_event, nodeId: unknown, sourceId?: unknown, nodeKey?: unknown) => {
    if (typeof nodeId !== 'string' || !nodeId) return []
    return monitorManager.getNodeMessages(
      nodeId,
      typeof sourceId === 'string' ? sourceId : undefined,
      typeof nodeKey === 'string' ? nodeKey : undefined,
    )
  })
  ipcMain.handle('monitor:getWindowMessages', (_event, windowMinutes?: MonitorWindowMinutes) =>
    monitorManager.getWindowMessages(windowMinutes),
  )
  ipcMain.handle('monitor:getProducerLogs', (_event, taskId: unknown, limit?: unknown) => {
    if (typeof taskId !== 'string' || !taskId) return []
    const parsedLimit = typeof limit === 'number' && Number.isFinite(limit) ? limit : undefined
    return monitorManager.getProducerLogs(taskId, parsedLimit)
  })
  ipcMain.handle('monitor:clearProducerLogs', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('Invalid task ID')
    monitorManager.clearProducerLogs(taskId)
    return true
  })
}

export const cleanupMonitor = async (): Promise<void> => {
  await monitorManager.cleanup()
}

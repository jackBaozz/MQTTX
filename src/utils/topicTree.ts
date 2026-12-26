import { Buffer } from 'buffer'
import { IPublishPacket } from 'mqtt-packet/types'
import time from '@/utils/time'

export const MAX_TOPIC_TREE_PAYLOAD_LENGTH = 64 * 1024
export const MAX_TOPIC_TREE_NODES = 10000

// Label-to-child cache kept off the node so Vue does not observe it.
const childIndex = new WeakMap<TopicTreeNode, Map<string, TopicTreeNode>>()
// Total node count per host root, kept off the node so Vue does not observe it.
const hostNodeCount = new WeakMap<TopicTreeNode, number>()

function countTreeNodes(root: TopicTreeNode): number {
  let count = 0
  const stack: TopicTreeNode[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    count++
    if (node.children) {
      for (const child of node.children) stack.push(child)
    }
  }
  return count
}

function getChildIndex(node: TopicTreeNode): Map<string, TopicTreeNode> {
  const cached = childIndex.get(node)
  if (cached && cached.size === (node.children?.length ?? 0)) {
    return cached
  }
  const map = new Map<string, TopicTreeNode>()
  // First match wins for duplicate labels.
  node.children?.forEach((child) => {
    if (!map.has(child.label)) map.set(child.label, child)
  })
  childIndex.set(node, map)
  return map
}

export function splitTopicLevels(topic: string): string[] {
  const segments = topic.split('/').filter(Boolean)
  return segments.length > 0 ? segments : [topic || '/']
}

/**
 * Updates the topic tree structure with new message data.
 *
 * Mutates `currentTree` in place.
 *
 * @param currentTree - The current state of the topic tree.
 * @param rawData - An object containing the MQTT packet and connection information.
 * @returns The updated nodes and `newNodeParentId`.
 */
export function updateTopicTreeNode(
  currentTree: TopicTreeNode[],
  rawData: {
    packet: IPublishPacket
    connectionInfo: ConnectionModel
  },
  options?: {
    maxPayloadLength?: number
    maxNodes?: number
  },
): {
  updatedNodes: TopicTreeNode[]
  newNodeParentId?: string
  truncated?: boolean
} {
  const { packet, connectionInfo } = rawData
  const { topic, payload, qos, retain, properties } = packet
  const maxPayloadLength = options?.maxPayloadLength ?? MAX_TOPIC_TREE_PAYLOAD_LENGTH
  const maxNodes = options?.maxNodes ?? MAX_TOPIC_TREE_NODES
  const rawPayloadString = Buffer.from(payload).toString()
  const payloadString =
    rawPayloadString.length > maxPayloadLength
      ? `${rawPayloadString.slice(0, maxPayloadLength)}… (${Buffer.byteLength(rawPayloadString, 'utf8')} bytes)`
      : rawPayloadString
  const topicLevels = splitTopicLevels(topic)
  const currentTime = time.getNowDate()
  const currentProperties = properties ?? {}

  let hostNode = currentTree.find((node) => node.id === connectionInfo.id)
  const updatedNodes: TopicTreeNode[] = []
  let isNewHost = false

  if (!hostNode) {
    hostNode = {
      id: connectionInfo.id ?? '',
      label: connectionInfo.host,
      message: undefined,
      messageCount: 0,
      subTopicCount: 0,
      connectionInfo,
      children: [],
    }
    currentTree.push(hostNode)
    hostNodeCount.set(hostNode, 1)
    isNewHost = true
  }

  let totalNodes = hostNodeCount.get(hostNode)
  if (totalNodes === undefined) {
    totalNodes = countTreeNodes(hostNode)
    hostNodeCount.set(hostNode, totalNodes)
  }

  hostNode.messageCount++

  // Nodes on the topic path, host first, leaf last.
  const pathNodes: TopicTreeNode[] = [hostNode]
  let newNodeCount = 0
  let newNodeParentId: string | undefined
  let truncated = false

  let currentNode = hostNode
  let currentId = connectionInfo.id

  for (let i = 0; i < topicLevels.length; i++) {
    const level = topicLevels[i]
    const siblings = getChildIndex(currentNode)
    let childNode = siblings.get(level)

    if (!childNode) {
      const missingNodes = topicLevels.length - i
      if (totalNodes + missingNodes > maxNodes) {
        truncated = true
        break
      }
      currentId = `${currentId}_${currentNode.children?.length ?? 0}`
      childNode = {
        id: currentId,
        label: level,
        message: undefined,
        messageCount: 0,
        subTopicCount: 0,
        children: [],
        parentId: currentNode.id,
      }
      if (currentNode.children) {
        currentNode.children.push(childNode)
      } else {
        currentNode.children = [childNode]
      }
      siblings.set(level, childNode)
      newNodeCount++
      totalNodes++
      // First new node's parent is the only node el-tree must sync.
      if (newNodeParentId === undefined && !isNewHost) {
        newNodeParentId = currentNode.id
      }
    } else {
      currentId = childNode.id
    }

    childNode.messageCount++

    if (i === topicLevels.length - 1) {
      childNode.message = {
        payload: payloadString,
        qos,
        retain,
        createAt: currentTime,
        out: false,
        topic,
        properties: currentProperties,
      }
    }

    updatedNodes.push(childNode)

    pathNodes.push(childNode)
    currentNode = childNode
  }

  // Each path node gains the nodes newly created below it.
  if (newNodeCount > 0) {
    hostNodeCount.set(hostNode, totalNodes)
    const firstNewNodeIndex = pathNodes.length - newNodeCount
    for (let i = 0; i < pathNodes.length; i++) {
      const newNodesBelow = i < firstNewNodeIndex ? newNodeCount : pathNodes.length - 1 - i
      pathNodes[i].subTopicCount += newNodesBelow
    }
  }

  updatedNodes.push(hostNode)

  // Updated nodes are now flattened data; including children here would be redundant
  const simplifiedUpdatedNodes = updatedNodes.map((node) => ({
    id: node.id,
    label: node.label,
    message: node.message,
    messageCount: node.messageCount,
    subTopicCount: node.subTopicCount,
    parentId: node.parentId,
    connectionInfo: node.connectionInfo,
  }))

  return truncated
    ? { updatedNodes: simplifiedUpdatedNodes, newNodeParentId, truncated: true }
    : { updatedNodes: simplifiedUpdatedNodes, newNodeParentId }
}

/**
 * Recursively updates the subTopicCount for each node in the topic tree.
 *
 * @param node - The current node in the topic tree to update.
 * @returns The total number of subtopics for the current node and its children.
 */
export function updateSubTopicCounts(node: TopicTreeNode): number {
  if (!node.children || node.children.length === 0) {
    node.subTopicCount = 0
    hostNodeCount.set(node, 1)
    return 1
  }

  let totalSubTopics = 0
  for (const child of node.children) {
    totalSubTopics += updateSubTopicCounts(child)
  }
  node.subTopicCount = totalSubTopics
  hostNodeCount.set(node, totalSubTopics + 1)
  return totalSubTopics + 1
}

/**
 * Finds the full topic path for a given node ID in the topic tree.
 *
 * @param treeData - The entire topic tree data structure.
 * @param targetId - The ID of the node to find the full path for.
 * @returns The full topic path as a string, or null if the node is not found.
 */
export function findFullTopicPath(treeData: TopicTreeNode[], targetId: string): string | null {
  const currentPath: string[] = []

  function findPath(node: TopicTreeNode): boolean {
    if (node.id === targetId) {
      return true
    }
    if (node.children) {
      for (const child of node.children) {
        currentPath.push(child.label)
        if (findPath(child)) {
          return true
        }
        currentPath.pop()
      }
    }
    return false
  }
  for (const rootNode of treeData) {
    if (rootNode.connectionInfo) {
      if (findPath(rootNode)) {
        return currentPath.join('/')
      }
    }
  }
  return null
}

/**
 * Retrieves all IDs from the given topic tree nodes and their children.
 *
 * @param nodes - An array of TopicTreeNode representing the topic tree nodes.
 * @returns An array of strings containing all IDs from the nodes and their children.
 */
export function getAllIDs(nodes: TopicTreeNode[]): string[] {
  const ids: string[] = []
  const collect = (node: TopicTreeNode) => {
    ids.push(node.id)
    node.children?.forEach(collect)
  }
  nodes.forEach(collect)
  return ids
}

/**
 * Checks if the given payload is empty.
 *
 * @param payload - The payload to check. Can be a string, Buffer, null, or undefined.
 * @returns True if the payload is null or undefined, false otherwise.
 */
export function isPayloadEmpty(payload: string | Buffer | null | undefined): boolean {
  return payload === null || payload === undefined
}

/**
 * Build a topic tree from message statistics data
 * @param connection - Connection information
 * @param topicStats - Topic statistics data containing message counts and latest messages
 * @returns A tree structure representing the topic hierarchy
 */
export function buildTopicTreeFromStats(
  connection: ConnectionModel,
  topicStats: Array<TopicNodeStats & { latestMessage?: MessageModel }>,
): TopicTreeNode {
  const connectionId = connection.id ?? ''

  // Create root node
  const rootNode: TopicTreeNode = {
    id: connectionId,
    label: connection.host,
    messageCount: 0,
    subTopicCount: 0,
    children: [],
    connectionInfo: connection,
  }

  function insertTopic(
    parentNode: TopicTreeNode,
    segments: string[],
    stat: TopicNodeStats & { latestMessage?: MessageModel },
  ) {
    if (segments.length === 0) return

    const currentSegment = segments[0]
    let currentNode = parentNode.children?.find((child) => child.label === currentSegment)

    if (!currentNode) {
      const childIndex = parentNode.children?.length
      currentNode = {
        id: `${parentNode.id}_${childIndex}`,
        label: currentSegment,
        messageCount: 0,
        subTopicCount: 0,
        children: [],
      }
      parentNode.children?.push(currentNode)
    }

    if (segments.length === 1) {
      currentNode.messageCount = stat.msgCount
      currentNode.message = stat.latestMessage
    } else {
      insertTopic(currentNode, segments.slice(1), stat)
    }
  }

  // Insert all topics
  topicStats.forEach((stat) => {
    const segments = splitTopicLevels(stat.msgTopic)
    insertTopic(rootNode, segments, stat)
  })

  // Calculate subTopicCount and messageCount for all nodes
  function calculateCounts(node: TopicTreeNode): { subCount: number; msgCount: number } {
    let subCount = node.children?.length ?? 0
    let msgCount = node.message ? node.messageCount : 0

    for (const child of node.children ?? []) {
      const counts = calculateCounts(child)
      subCount += counts.subCount
      msgCount += counts.msgCount
    }

    node.subTopicCount = subCount
    node.messageCount = msgCount

    return { subCount, msgCount }
  }
  calculateCounts(rootNode)
  return rootNode
}

/**
 * Merges legacy empty-label topic nodes (created when leading `/` topics were split
 * with `topic.split('/')`) into their parent and re-keys affected subtrees.
 */
export function normalizeEmptyLabelNodes(root: TopicTreeNode): boolean {
  let changed = false

  function mergeChildIntoParent(parentChildren: TopicTreeNode[], incoming: TopicTreeNode): void {
    const existing = parentChildren.find((child) => child.label === incoming.label)
    if (!existing) {
      parentChildren.push(incoming)
      return
    }
    existing.messageCount = (existing.messageCount || 0) + (incoming.messageCount || 0)
    if (incoming.message) {
      const existingAt = existing.message?.createAt || ''
      const incomingAt = incoming.message.createAt || ''
      if (!existing.message || incomingAt >= existingAt) {
        existing.message = incoming.message
      }
    }
    if (incoming.children && incoming.children.length > 0) {
      if (!existing.children) existing.children = []
      for (const grandChild of incoming.children) {
        mergeChildIntoParent(existing.children, grandChild)
      }
    }
  }

  function walk(node: TopicTreeNode): void {
    if (!node.children || node.children.length === 0) return
    const nextChildren: TopicTreeNode[] = []
    for (const child of node.children) {
      walk(child)
      if (child.label === '') {
        changed = true
        if (child.children && child.children.length > 0) {
          for (const grandChild of child.children) {
            mergeChildIntoParent(nextChildren, grandChild)
          }
        } else if (child.message) {
          child.label = '/'
          mergeChildIntoParent(nextChildren, child)
        }
      } else {
        mergeChildIntoParent(nextChildren, child)
      }
    }
    node.children = nextChildren
  }

  walk(root)

  if (changed) {
    const rekey = (parent: TopicTreeNode) => {
      childIndex.delete(parent)
      if (!parent.children) return
      parent.children.forEach((child, index) => {
        child.id = `${parent.id}_${index}`
        child.parentId = parent.id
        rekey(child)
      })
    }
    rekey(root)
  }

  return changed
}

/**
 * Flattens a topic tree into an array of nodes
 * Each node in the result will have its children array emptied
 * and will have a parentId property set (except for the root node)
 * @param topicTree The root node of the topic tree to flatten
 * @returns Array of flattened topic tree nodes
 */
export function flattenTopicTree(topicTree: TopicTreeNode): TopicTreeNode[] {
  const result: TopicTreeNode[] = []
  function flatten(node: TopicTreeNode) {
    const flatNode: TopicTreeNode = { ...node, children: [] }
    result.push(flatNode)
    node.children?.forEach((child) => {
      child.parentId = node.id
      flatten(child)
    })
  }
  flatten(topicTree)
  return result
}

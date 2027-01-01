// MQTT.js emits packetreceive before message. Pair the tree changes with the
// processed message by object identity, never by topic or broker packet id.
// Dropped packets and ignored QoS 0 messages do not keep queued work alive.
const pending = new WeakMap<object, TopicTreeNode[]>()

export function stageTopicNodes(packet: object, nodes: TopicTreeNode[]) {
  pending.set(packet, nodes)
}

export function bindTopicMessage(packet: object, message: MessageModel) {
  const nodes = pending.get(packet)
  if (!nodes) return
  pending.delete(packet)
  pending.set(message, nodes)
}

export function takeTopicNodes(messages: MessageModel[]): TopicTreeNode[] {
  const latest = new Map<string, TopicTreeNode>()
  for (const message of messages) {
    const nodes = pending.get(message)
    if (!nodes) continue
    pending.delete(message)
    for (const node of nodes) {
      // An ancestor's own last message may not belong to this batch.
      const reference =
        node.message?.topic === message.topic && message.id
          ? ({ id: message.id } as MessageModel)
          : latest.get(node.id)?.message
      latest.set(node.id, { ...node, message: reference })
    }
  }
  return Array.from(latest.values())
}

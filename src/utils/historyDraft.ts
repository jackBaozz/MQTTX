import type { HistoryRow } from '@/database/messageHistory'

let pending: { connectionId: string; draft: PushMessageModel } | undefined

// Never put a message body in the URL, or automatically send a stored message.
export function prepareHistoryDraft(row: HistoryRow) {
  let payloadType: PayloadType = 'Plaintext'
  try {
    const meta = JSON.parse(row.meta || '{}')
    const type = meta.msgType ?? meta.payloadType
    if (!meta.batch && !meta.msgError && ['Base64', 'Hex', 'JSON', 'CBOR', 'MsgPack'].includes(type)) payloadType = type
  } catch {
    /* Legacy rows can have unstructured metadata. */
  }
  pending = {
    connectionId: row.connectionId,
    draft: { topic: row.topic, payload: row.payload, qos: row.qos, retain: !!row.retain, payloadType, batch: false },
  }
}

export function takeHistoryDraft(connectionId: string) {
  if (!pending || pending.connectionId !== connectionId) return
  const { draft } = pending
  pending = undefined
  return draft
}

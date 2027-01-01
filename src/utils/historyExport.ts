import { promises as fs } from 'fs'
import { v4 as uuid } from 'uuid'
import type { HistoryRow } from '@/database/messageHistory'

const columns = [
  'id',
  'connectionId',
  'connection',
  'createAt',
  'out',
  'topic',
  'qos',
  'retain',
  'payload',
  'meta',
] as const
const quote = (value: unknown) => {
  let text = String(value ?? '')
  // A spreadsheet can interpret a quoted cell as a formula. JSON preserves the exact original.
  if (/^[\s]*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text
  return '"' + text.replace(/"/g, '""') + '"'
}

export async function exportHistory(
  path: string,
  format: 'csv' | 'json',
  names: Map<string, string>,
  load: (cursor?: Pick<HistoryRow, 'id' | 'createAt'>) => Promise<HistoryRow[]>,
  progress: (count: number) => void,
) {
  const temp = path + '.' + uuid() + '.tmp'
  const file = await fs.open(temp, 'wx', 0o600)
  let count = 0
  let cursor: Pick<HistoryRow, 'id' | 'createAt'> | undefined
  try {
    try {
      await file.writeFile(format === 'csv' ? '\uFEFF' + columns.join(',') + '\r\n' : '[\n')
      for (;;) {
        const rows = await load(cursor)
        if (!rows.length) break
        const chunk = rows.map((row) => {
          const data = { ...row, connection: names.get(row.connectionId) ?? '' }
          const prefix = count++ ? ',\n' : ''
          return format === 'csv'
            ? columns.map((key) => quote(data[key])).join(',') + '\r\n'
            : prefix + JSON.stringify(data)
        })
        await file.writeFile(chunk.join(''))
        const { id, createAt } = rows[rows.length - 1]
        cursor = { id, createAt }
        progress(count)
      }
      if (format === 'json') await file.writeFile('\n]\n')
    } finally {
      await file.close()
    }
    await fs.rename(temp, path)
    return count
  } catch (error) {
    await fs.unlink(temp).catch(() => {})
    throw error
  }
}

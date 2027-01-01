import { expect } from 'vitest'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { HistoryRow } from '@/database/messageHistory'
import { exportHistory } from '@/utils/historyExport'
import { prepareHistoryDraft, takeHistoryDraft } from '@/utils/historyDraft'

const row: HistoryRow = {
  id: '1',
  connectionId: 'a',
  topic: '=1+2',
  payload: '话,"\n',
  out: 0,
  qos: 1,
  retain: 1,
  createAt: '2026-01-01 00:00:00:123',
  meta: '{"msgType":"Hex"}',
}
describe('History output', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'history-test-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  it('streams pages with exact JSON and spreadsheet-safe CSV', async () => {
    for (const format of ['csv', 'json'] as const) {
      const file = join(dir, format)
      const n = await exportHistory(
        file,
        format,
        new Map([['a', 'A']]),
        async (cursor) => (!cursor ? [row] : cursor.id === '1' ? [{ ...row, id: '0' }] : []),
        () => {},
      )
      expect(n).to.equal(2)
      const text = await fs.readFile(file, 'utf8')
      if (format === 'json')
        expect(JSON.parse(text)).to.deep.equal([
          { ...row, connection: 'A' },
          { ...row, id: '0', connection: 'A' },
        ])
      else expect(text).to.include('"\'=1+2"').and.include('"话,""\n"')
    }
  })
  it('leaves an existing file intact on failure', async () => {
    const path = join(dir, 'test.json')
    await fs.writeFile(path, 'old')
    await expect(
      exportHistory(
        path,
        'json',
        new Map(),
        async (cursor) => {
          if (!cursor) return [row]
          throw Error('failed')
        },
        () => {},
      ),
    ).rejects.toThrow('failed')
    expect(await fs.readdir(dir)).to.deep.equal(['test.json'])
    expect(await fs.readFile(path, 'utf8')).to.equal('old')
  })
  it('passes an editable draft only once to the original connection', () => {
    prepareHistoryDraft(row)
    expect(takeHistoryDraft('b')).to.equal(undefined)
    expect(takeHistoryDraft('a')).to.deep.equal({
      topic: row.topic,
      payload: row.payload,
      payloadType: 'Hex',
      retain: true,
      qos: 1,
      batch: false,
    })
    expect(takeHistoryDraft('a')).to.equal(undefined)
  })
})

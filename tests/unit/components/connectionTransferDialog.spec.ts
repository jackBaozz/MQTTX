import { expect } from 'chai'
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import * as connectionPackage from '@/utils/connectionPackage'
import * as connectionPackageCrypto from '@/utils/connectionPackageCrypto'
import * as connectionPackageMatch from '@/utils/connectionPackageMatch'
import type { ImportPreviewRow } from '@/utils/connectionPackageMatch'

const nativeRequire = createRequire(path.join(process.cwd(), 'package.json'))
const ts: typeof import('typescript') = nativeRequire('typescript')
const source = fs
  .readFileSync(path.join(process.cwd(), 'src/components/ConnectionTransferDialog.vue'), 'utf8')
  .split('<script lang="ts">')[1]
  .split('</script>')[0]
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2019,
    experimentalDecorators: true,
    esModuleInterop: true,
  },
}).outputText

let previewImport: () => Promise<ImportPreviewRow[]> = async () => []
const isolated = { exports: {} as any }
const load = (name: string) => {
  if (name === '@/database/useServices') return () => ({ connectionTransferService: { previewImport } })
  if (name === '@/utils/connectionPackage') return connectionPackage
  if (name === '@/utils/connectionPackageCrypto') return connectionPackageCrypto
  if (name === '@/utils/connectionPackageMatch') return connectionPackageMatch
  if (
    name === './MyDialog.vue' ||
    name === './ConnectionPackageTree.vue' ||
    name === '@electron/remote' ||
    name === '@/utils/connections' ||
    name === '@/utils/ai/agent/agentEvents'
  ) {
    return {}
  }
  if (name === 'electron') return { ipcRenderer: { invoke: async () => ({ status: 'cancelled' }) } }
  return nativeRequire(name)
}
new Function('require', 'module', 'exports', compiled)(load, isolated, isolated.exports)

const {
  buildExportFilename,
  filterPreviewRows,
  getActiveConnectionIds,
  getDefaultSelectedImportIds,
  toggleVisibleSelection,
  validateExportPassphrase,
} = isolated.exports

const makeRow = (overrides: Partial<ImportPreviewRow> & { sourceId: string }): ImportPreviewRow => ({
  name: overrides.sourceId,
  resolvedName: overrides.sourceId,
  host: '127.0.0.1',
  port: 1883,
  clientId: `cid_${overrides.sourceId}`,
  subscriptionCount: 0,
  parentId: null,
  action: 'add',
  matchReason: null,
  warnings: [],
  selected: true,
  ...overrides,
})

describe('ConnectionTransferDialog helpers', () => {
  it('blocks submission while a preview is pending and ignores out-of-order responses', async () => {
    const component = isolated.exports.default
    const vm: any = {
      ...component.data.call({}),
      ...component.methods,
      mode: 'import',
      parsedPackage: { collections: [], connections: [], counts: {}, options: {} },
      importSelectedConnectionIds: ['a'],
      previewRows: [makeRow({ sourceId: 'old' })],
    }
    const pending: Array<(rows: ImportPreviewRow[]) => void> = []
    previewImport = () => new Promise((resolve) => pending.push(resolve))
    const first = vm.refreshPreview()
    expect(component.computed.isConfirmDisabled.call(vm)).to.equal(true)
    await vm.handleImport()
    const second = vm.refreshPreview()
    pending[1]([makeRow({ sourceId: 'new' })])
    await second
    pending[0]([makeRow({ sourceId: 'old' })])
    await first
    expect(vm.previewRows[0].sourceId).to.equal('new')
    expect(vm.previewPending).to.equal(false)
  })

  it('builds plaintext and encrypted filenames with timestamps', () => {
    const fixedDate = new Date(2026, 0, 2, 3, 4, 5)
    expect(buildExportFilename(false, fixedDate)).to.equal('mqttx-connections-20260102-030405.mqttx.json')
    expect(buildExportFilename(true, fixedDate)).to.equal('mqttx-connections-20260102-030405-encrypted.mqttx.json')
    expect(buildExportFilename(false, fixedDate, '临时测试')).to.equal('临时测试-20260102-030405.mqttx.json')
    expect(buildExportFilename(true, fixedDate, 'prod/a:b  c*')).to.equal(
      'prod-a-b-c-20260102-030405-encrypted.mqttx.json',
    )
    expect(buildExportFilename(false, fixedDate, '   ...  ')).to.equal('mqttx-connections-20260102-030405.mqttx.json')
  })

  it('validates export passphrases by emptiness, whitespace, and equality only', () => {
    expect(validateExportPassphrase('', '')).to.equal('empty')
    expect(validateExportPassphrase('123', '123')).to.equal(null)
    expect(validateExportPassphrase('   ', '   ')).to.equal('whitespace')
    expect(validateExportPassphrase('12 3', '12 3')).to.equal('whitespace')
    expect(validateExportPassphrase(' 123', '123')).to.equal('whitespace')
    expect(validateExportPassphrase('123', '123 ')).to.equal('whitespace')
    expect(validateExportPassphrase('123\t', '123\t')).to.equal('whitespace')
    expect(validateExportPassphrase('123', '456')).to.equal('mismatch')
  })

  it('detects active and reconnecting connections while ignoring idle placeholders', () => {
    const active: ActiveConnection = {
      live: { client: { connected: true } as any, connected: true },
      retrying: { client: { connected: false, reconnecting: true } as any, connected: false },
      idle: { client: { connected: false, reconnecting: false } as any, connected: false },
    }
    expect(getActiveConnectionIds(active).sort()).to.deep.equal(['live', 'retrying'])
  })

  it('selects only new (add) connections by default and skips existing matches', () => {
    const rows: ImportPreviewRow[] = [
      makeRow({ sourceId: 'existing-1', action: 'overwrite', matchReason: 'id' }),
      makeRow({ sourceId: 'new-1', action: 'add' }),
      makeRow({ sourceId: 'active-1', action: 'blocked', matchReason: 'id', warnings: ['active-connection'] }),
      makeRow({ sourceId: 'new-2', action: 'add' }),
    ]
    expect(getDefaultSelectedImportIds(rows)).to.deep.equal(['new-1', 'new-2'])
  })

  it('filters preview rows by name, resolvedName, host:port, and clientId', () => {
    const rows: ImportPreviewRow[] = [
      makeRow({ sourceId: 'a', name: 'Prod Broker', resolvedName: 'Prod Broker (2)', host: '10.0.0.1', port: 8883 }),
      makeRow({ sourceId: 'b', name: 'Dev', host: 'localhost', port: 1883, clientId: 'special_cid' }),
    ]

    expect(filterPreviewRows(rows, '')).to.have.length(2)
    expect(filterPreviewRows(rows, '  ').map((r: ImportPreviewRow) => r.sourceId)).to.deep.equal(['a', 'b'])
    expect(filterPreviewRows(rows, 'prod').map((r: ImportPreviewRow) => r.sourceId)).to.deep.equal(['a'])
    expect(filterPreviewRows(rows, '(2)').map((r: ImportPreviewRow) => r.sourceId)).to.deep.equal(['a'])
    expect(filterPreviewRows(rows, '10.0.0.1:8883').map((r: ImportPreviewRow) => r.sourceId)).to.deep.equal(['a'])
    expect(filterPreviewRows(rows, 'SPECIAL_CID').map((r: ImportPreviewRow) => r.sourceId)).to.deep.equal(['b'])
    expect(filterPreviewRows(rows, 'nomatch')).to.deep.equal([])
  })

  it('toggles only visible rows while preserving hidden selections without duplicates', () => {
    const visible: ImportPreviewRow[] = [makeRow({ sourceId: 'v1' }), makeRow({ sourceId: 'v2' })]

    expect(toggleVisibleSelection(['hidden', 'v1'], visible, true)).to.deep.equal(['hidden', 'v1', 'v2'])
    expect(toggleVisibleSelection(['hidden', 'v1', 'v2'], visible, false)).to.deep.equal(['hidden'])
    expect(toggleVisibleSelection([], visible, false)).to.deep.equal([])
  })
})

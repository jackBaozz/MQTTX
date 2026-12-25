import { expect } from 'chai'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { parse as csv } from 'json2csv'
import { Container } from 'typedi'
import { shallowMount, type VueWrapper } from '@vue/test-utils'
import { createStore } from 'vuex'
import ConnectionService from '@/database/services/ConnectionService'
import ImportData from '@/components/ImportData.vue'

describe('Desktop import form file loading', () => {
  let directory: string
  let wrapper: VueWrapper<any>
  let form: any
  let errors: string[]
  const legacy = { id: 'connection', clientId: 'client', name: 'Connection', host: 'localhost', port: 1883, ssl: false }
  const group = { id: 'group', name: 'Group', isCollection: true, parentId: null }

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-import-form-'))
    errors = []
    const store = createStore({ getters: { currentTheme: () => 'light' } })
    wrapper = shallowMount(ImportData, {
      global: {
        plugins: [store],
        mocks: {
          $t: (key: string) => key,
          $tc: (key: string) => key,
          $message: { error: (message: string) => errors.push(message), success: () => {} },
        },
        stubs: { 'my-dialog': true },
      },
    })
    form = wrapper.vm
  })
  afterEach(() => {
    wrapper.unmount()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  const load = async (content: string, format = 'JSON') => {
    form.record.importFormat = format
    await form.$nextTick()
    const file = path.join(directory, `backup.${format.toLowerCase()}`)
    fs.writeFileSync(file, content)
    await form.readFilePath(file, format.toLowerCase())
  }

  for (const [name, content] of [
    ['malformed', '{'],
    ['invalid', JSON.stringify([{ ...legacy, port: 70000 }])],
    ['unreadable', undefined],
  ]) {
    it(`clears the previous selection when the next file is ${name}`, async () => {
      await load(JSON.stringify([group, { ...legacy, parentId: 'group' }]))
      expect(form.record.fileContent).to.have.lengthOf(2)
      expect(form.record.filePath).to.equal(path.join(directory, 'backup.json'))
      const file = path.join(directory, `${name}.json`)
      if (content !== undefined) fs.writeFileSync(file, content)
      await form.readFilePath(file, 'json')
      expect(form.record.fileContent).to.deep.equal([])
      expect(form.record.fileName).to.equal('')
      expect(form.record.filePath).to.equal('')
      expect(errors).to.have.lengthOf(1)
    })
  }

  it('rejects a truncated XML backup even after a complete connection', async () => {
    const first =
      '<root><oneConnection><name>A</name><clientId>a</clientId><host>localhost</host><port>1883</port></oneConnection>'
    await load(first + '</root>', 'XML')
    expect(form.record.fileContent).to.have.lengthOf(1)

    await load(first, 'XML')
    expect(form.record.fileContent).to.deep.equal([])
    expect(form.record.filePath).to.equal('')
    expect(errors).to.have.lengthOf(1)
  })

  it('reports an unreadable Excel file and clears the previous selection', async () => {
    await load(JSON.stringify([group, { ...legacy, parentId: 'group' }]))
    expect(form.record.fileContent).to.have.lengthOf(2)
    await form.readFilePath(path.join(directory, 'missing.xlsx'), 'xlsx')
    expect(form.record.fileContent).to.deep.equal([])
    expect(form.record.fileName).to.equal('')
    expect(form.record.filePath).to.equal('')
    expect(errors).to.have.lengthOf(1)
    expect(errors[0]).to.match(/^connections\.readFileErr/)
  })

  it('accepts legacy single-connection JSON objects', async () => {
    await load(JSON.stringify(legacy))
    expect(form.record.fileContent).to.deep.equal([legacy])
    expect(errors).to.deep.equal([])
  })

  it('waits for CSV conversion before validating legacy connection rows', async () => {
    await load(csv([{ ...legacy, messages: 'EMPTY_ARRAY', subscriptions: 'EMPTY_ARRAY' }]), 'CSV')
    expect(form.record.fileContent).to.have.lengthOf(1)
    expect(form.record.fileContent[0]).to.include({ id: 'connection', port: 1883, ssl: false })
    expect(form.record.fileContent[0].messages).to.deep.equal([])
    expect(errors).to.deep.equal([])
  })

  it('accepts legacy YAML but restricts group records to JSON', async () => {
    await load(JSON.stringify([legacy]), 'YAML')
    expect(form.record.fileContent).to.deep.equal([legacy])
    await load(JSON.stringify([group]), 'YAML')
    expect(form.record.fileContent).to.deep.equal([])
    expect(errors).to.deep.equal(['connections.fileContentRequired'])
  })

  it('rejects an unverified typed JSON path without opening progress or calling importJsonFile', async () => {
    const originalGet = Container.get
    let called = false
    Container.get = ((type: unknown) =>
      type === ConnectionService
        ? {
            importJsonFile: async () => {
              called = true
              return 'ok'
            },
          }
        : {}) as typeof Container.get
    try {
      form.record.importFormat = 'JSON'
      form.record.filePath = '/tmp/unverified.json'
      form.record.fileName = ''
      form.record.fileContent = []
      await form.importData()
      expect(called).to.equal(false)
      expect(form.progressVisible).to.equal(false)
      expect(errors).to.deep.equal(['connections.uploadFileTip'])
    } finally {
      Container.get = originalGet
    }
  })

  it('clears fileContent before calling importJsonFile and hides progressVisible on error', async () => {
    const originalGet = Container.get
    const calls: Array<{ filePath: string; contentLengthAtCall: number }> = []
    Container.get = ((type: unknown) =>
      type === ConnectionService
        ? {
            importJsonFile: async (filePath: string) => {
              calls.push({ filePath, contentLengthAtCall: form.record.fileContent.length })
              return 'boom'
            },
          }
        : {}) as typeof Container.get
    try {
      await load(JSON.stringify([legacy]), 'JSON')
      expect(form.record.fileContent).to.have.lengthOf(1)
      await form.importData()
      expect(calls).to.deep.equal([{ filePath: path.join(directory, 'backup.json'), contentLengthAtCall: 0 }])
      expect(form.progressVisible).to.equal(false)
      expect(errors).to.deep.equal(['boom'])
    } finally {
      Container.get = originalGet
    }
  })
})

import '../mocks/browserStorage'
import { expect } from 'chai'
import { nextTick } from 'vue'
import { createStore } from 'vuex'
import { createI18n } from 'vue-i18n'
import { mount } from '@vue/test-utils'
import ElementPlus from '@/utils/element'
import { ipcRenderer } from 'electron'
import MsgLeftItem from '@/components/MsgLeftItem.vue'
import MsgRightItem from '@/components/MsgRightItem.vue'
import FullMsgDialog from '@/components/FullMsgDialog.vue'
import messages from '@/lang'
import app from '@/store/modules/app'

const i18n = createI18n({
  legacy: true,
  allowComposition: true,
  locale: 'en',
  messages: messages as any,
})
const i18nGlobal = i18n.global as unknown as {
  t: (key: string, values?: Record<string, unknown>) => string
  tc: (key: string, count?: number, values?: Record<string, unknown>) => string
}
const translate = (key: string, values = {}) => (key.startsWith('connections.') ? i18nGlobal.t(key, values) : key)
const props = (summary = false, error?: string) => ({
  topic: '$batch/250/demo',
  qos: 1,
  createAt: '',
  msgId: 'batch',
  payload: error
    ? '0000ff'
    : JSON.stringify(Array.from({ length: summary ? 20 : 250 }, (_, index) => `item ${index + 1}`)),
  meta: JSON.stringify({
    batch: {
      carrier: 'topic',
      logicalTopic: 'demo',
      count: 250,
      ...(summary ? { summary: true } : {}),
      ...(error ? { error } : {}),
    },
    payloadBytes: 12345,
    ...(error ? { msgError: error } : {}),
  }),
})
const mountMessage = (propsData: any, component: any = MsgLeftItem) => {
  const store = createStore({ getters: { jsonHighlight: () => false, currentTheme: () => 'light' } })
  return mount(component, {
    props: propsData,
    global: {
      plugins: [store, ElementPlus],
      stubs: { FullMsgDialog: true, MqttProperties: true },
      mocks: { $t: translate, $tc: i18nGlobal.tc.bind(i18nGlobal) },
    },
  })
}
const mountDialog = async (propsData: any) => {
  const wrapper = mount(FullMsgDialog, {
    props: { visible: true, msgId: 'batch', msgType: 'Plaintext', ...propsData },
    global: {
      plugins: [ElementPlus],
      stubs: { 'el-dialog': { template: '<div><slot/><slot name="footer"/></div>' } },
      mocks: { $t: translate },
    },
  })
  await nextTick()
  return wrapper
}

describe('Batch message display', () => {
  it('previews only the first five items', () => {
    const wrapper = mountMessage(props())
    expect(wrapper.findAll('.batch-content').map((row) => row.text())).to.deep.equal([
      'item 1',
      'item 2',
      'item 3',
      'item 4',
      'item 5',
    ])
    wrapper.unmount()
  })
  it('keeps an empty item as a numbered row', () => {
    const wrapper = mountMessage({ ...props(), payload: JSON.stringify(['one', '', 'three']) })
    expect(wrapper.findAll('.batch-row')[1].text()).to.equal('2')
    wrapper.unmount()
  })
  it('shows the full item text in its tooltip', () => {
    const text = JSON.stringify({ id: 'device-004', value: 'x'.repeat(400) })
    const wrapper = mountMessage({ ...props(), payload: JSON.stringify([text]) })
    expect(wrapper.find('.batch-content').attributes('title')).to.equal(text)
    wrapper.unmount()
  })
  it('offers no See More button when all items fit in the preview', () => {
    for (const count of [2, 5]) {
      const wrapper = mountMessage({ ...props(), payload: JSON.stringify(Array(count).fill('item')) })
      expect(wrapper.find('.see-more-btn').exists()).to.equal(false)
      wrapper.unmount()
    }
  })
  it('opens the full Batch with See More', async () => {
    const wrapper = mountMessage(props())
    expect(wrapper.find('.see-more-btn').text()).to.equal('common.seeMore')
    await wrapper.find('.see-more-btn').trigger('click')
    expect(wrapper.findComponent(FullMsgDialog).props('batchItems')).to.deep.equal(JSON.parse(props().payload))
    expect(wrapper.findComponent(FullMsgDialog).props('exportText')).to.equal(props().payload)
    wrapper.unmount()
  })
  it('renders binary items as a hex prefix with their decoded byte size', () => {
    const bytes = Buffer.concat([Buffer.from('4f2a9c', 'hex'), Buffer.alloc(61, 255)])
    const wrapper = mountMessage({ ...props(), payload: JSON.stringify([{ b64: bytes.toString('base64') }]) })
    expect(wrapper.find('.batch-content').text()).to.equal('4f2a9cffffff… (binary, 64 B)')
    expect(wrapper.find('.batch-content').attributes('title')).to.equal(bytes.toString('hex'))
    wrapper.unmount()
  })
  it('shows the logical topic in the header and the wire topic in its tooltip', () => {
    const wrapper = mountMessage(props())
    expect(wrapper.find('.topic').text()).to.equal('Topic: demo')
    expect(wrapper.find('.topic').attributes('title')).to.equal('$batch/250/demo')
    wrapper.unmount()
  })
  it('highlights searches in the displayed logical topic', () => {
    const wrapper = mountMessage({ ...props(), searchParams: { topic: 'emo', payload: '' } })
    expect(wrapper.find('.topic .search-highlight').text()).to.equal('emo')
    wrapper.unmount()
  })
  it('shows the saved summary count without See More', () => {
    for (const [count, saved, unit] of [
      [1, 1, 'item'],
      [250, 20, 'items'],
    ] as const) {
      const data = props(true)
      data.payload = JSON.stringify(Array(saved).fill('item'))
      data.meta = JSON.stringify({ ...JSON.parse(data.meta), batch: { ...JSON.parse(data.meta).batch, count } })
      const wrapper = mountMessage(data)
      expect(wrapper.find('.batch-summary').text()).to.equal(
        `Summary only: first ${saved} of ${count} ${unit}, up to the first 32 B each`,
      )
      expect(wrapper.find('.see-more-btn').exists()).to.equal(false)
      wrapper.unmount()
    }
  })
  it('renders failed batches as an error tag and hex preview with zero items', () => {
    const wrapper = mountMessage(props(false, 'BATCH_LIMIT_EXCEEDED'))
    expect(wrapper.findAll('.batch-row')).to.have.length(0)
    expect(wrapper.find('.msg-tag').text()).to.include('BATCH_LIMIT_EXCEEDED')
    expect(wrapper.find('.batch-hex').text()).to.equal('0000ff')
    expect(wrapper.find('.batch-notice').text()).to.equal('Batch validation failed. A hex preview was saved.')
    wrapper.unmount()
  })
  it('labels the hex preview length only when it is truncated', async () => {
    const message = props(false, 'TRUNCATED_ITEM')
    const meta = JSON.parse(message.meta)
    meta.payloadBytes = 3
    const wrapper = mountMessage({ ...message, meta: JSON.stringify(meta) })
    expect(wrapper.find('.batch-preview-note').exists()).to.equal(false)
    meta.payloadBytes = 10
    await wrapper.setProps({ meta: JSON.stringify(meta) })
    expect(wrapper.find('.batch-preview-note').text()).to.equal('Preview: 3 B of 10 B')
    wrapper.unmount()
  })
  it('shows when item conversion fails and text is saved', () => {
    const message = props()
    const wrapper = mountMessage({
      ...message,
      meta: JSON.stringify({ ...JSON.parse(message.meta), batchConversionFallback: true }),
    })
    expect(wrapper.find('.batch-notice').text()).to.equal('Some items could not be converted and were saved as text')
    wrapper.unmount()
  })
  it('rebuilds published Hex items as decoded binary previews', () => {
    const meta = JSON.parse(props().meta)
    meta.batch.payloadType = 'Hex'
    const wrapper = mountMessage(
      { ...props(), meta: JSON.stringify(meta), payload: '4f2a9c00010203\n4142' },
      MsgRightItem,
    )
    expect(wrapper.findAll('.batch-content').map((row) => row.text())).to.deep.equal([
      '4f2a9c000102… (binary, 7 B)',
      '4142 (binary, 2 B)',
    ])
    wrapper.unmount()
  })
  it('falls back to Plaintext lines for published legacy history', () => {
    const wrapper = mountMessage({ ...props(), payload: 'é\n\nlast\n' }, MsgRightItem)
    expect(wrapper.findAll('.batch-content').map((row) => row.text())).to.deep.equal(['é', '', 'last'])
    expect(wrapper.find('.batch-notice').exists()).to.equal(false)
    wrapper.unmount()
  })
  it('hides the pager for one page and navigates longer batches from the footer', async () => {
    const wrapper = await mountDialog({ batchItems: ['one', 'two', 'three', 'four', 'five'], exportText: '' })
    expect(wrapper.find('.batch-pager').exists()).to.equal(false)
    await wrapper.setProps({
      batchItems: JSON.parse(props().payload),
      exportText: props().payload,
      exportFormat: 'json',
    })
    const list = wrapper.find('.el-table__body-wrapper').element as HTMLElement
    list.scrollTop = 120
    expect((wrapper.find('.batch-pager .history-btn-left').element as HTMLButtonElement).disabled).to.equal(true)
    await wrapper.find('.batch-pager .history-btn-right').trigger('click')
    expect(wrapper.find('tbody .batch-content').text()).to.equal('item 101')
    expect(wrapper.find('.batch-pager .history-btn-center').text()).to.equal('2/3')
    expect(list.scrollTop).to.equal(0)
    wrapper.unmount()
  })
  it('shows 100 items per page through the last page', async () => {
    const wrapper = await mountDialog({
      batchItems: JSON.parse(props().payload),
      exportText: props().payload,
      exportFormat: 'json',
    })
    const vm = wrapper.vm as any
    expect(wrapper.findAll('tbody tr')).to.have.length(100)
    vm.batchPage = 3
    await vm.$nextTick()
    expect(wrapper.findAll('tbody tr')).to.have.length(50)
    expect(wrapper.find('tbody .batch-index').text()).to.equal('201')
    expect(wrapper.findAll('tbody .batch-content')[49].text()).to.equal('item 250')
    wrapper.unmount()
  })
  it('shows UTF-8 and binary byte sizes in the compact table', async () => {
    const wrapper = await mountDialog({ batchItems: ['é', { b64: '/w==' }], exportText: '' })
    expect(wrapper.findAll('tbody .batch-size').map((row) => row.text())).to.deep.equal(['2 B', '1 B'])
    expect(wrapper.find('tbody .batch-muted').text()).to.equal('(binary)')
    wrapper.unmount()
  })
  it('keeps the complete saved payload for export', async () => {
    const payload = props().payload
    const wrapper = await mountDialog({ batchItems: JSON.parse(payload), exportText: payload, exportFormat: 'json' })
    const originalSend = ipcRenderer.send
    let exported: any[] = []
    ipcRenderer.send = (...args: any[]) => {
      exported = args
    }
    try {
      ;(wrapper.vm as any).saveDataToLocal()
      expect(exported).to.deep.equal(['exportTextData', 'payload', payload, 'json'])
      await wrapper.setProps({ exportFormat: 'txt', exportText: 'first\n\nlast\n' })
      await (wrapper.vm as any).loadMsg()
      ;(wrapper.vm as any).saveDataToLocal()
      expect(exported).to.deep.equal(['exportTextData', 'payload', 'first\n\nlast\n', 'txt'])
    } finally {
      ipcRenderer.send = originalSend
      wrapper.unmount()
    }
  })
})

describe('Batch settings persistence', () => {
  it('uses defaults for missing settings and rejects invalid values', () => {
    expect(app.state).to.include({
      batchPublishEnabled: false,
      batchStorageMode: 'full',
      batchMaxItems: 256,
      batchMaxBytes: 65536,
    })
    const commits: any[] = []
    const context = { commit: (...args: any[]) => commits.push(args) }
    for (const value of [0, 65536, 1.5, NaN, Infinity])
      app.actions.SET_BATCH_MAX_ITEMS(context, { batchMaxItems: value } as App)
    for (const value of [0, 1023, 1048577, 1024.5, NaN, Infinity])
      app.actions.SET_BATCH_MAX_BYTES(context, { batchMaxBytes: value } as App)
    app.actions.SET_BATCH_STORAGE_MODE(context, { batchStorageMode: 'invalid' as any } as App)
    expect(commits).to.have.length(0)
    app.actions.SET_BATCH_MAX_ITEMS(context, { batchMaxItems: 65535 } as App)
    app.actions.SET_BATCH_MAX_BYTES(context, { batchMaxBytes: 1048576 } as App)
    app.actions.SET_BATCH_STORAGE_MODE(context, { batchStorageMode: 'summary' } as App)
    expect(commits).to.deep.equal([
      ['SET_BATCH_MAX_ITEMS', 65535],
      ['SET_BATCH_MAX_BYTES', 1048576],
      ['SET_BATCH_STORAGE_MODE', 'summary'],
    ])
  })
})

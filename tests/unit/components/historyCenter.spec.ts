import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import ElementPlus from 'element-plus'
import { expect, vi } from 'vitest'
import messages from '@/lang'
import History from '@/views/history/index.vue'
import historyLabels from '@/lang/historyCenter'

const service = vi.hoisted(() => ({
  historyConnections: vi.fn(async () => [{ id: 'c', name: 'Broker A', days: 0 }]),
  historyPage: vi.fn(async () => ({
    rows: [
      {
        id: 'm',
        connectionId: 'c',
        topic: 'sensors/room',
        payload: 'hello',
        qos: 0,
        retain: 0,
        out: 0,
        createAt: '2026-01-01 00:00:00:000',
      },
    ],
    total: 130,
    snapshot: { maxRowId: 500, revision: 0 },
  })),
  historyDetail: vi.fn(async () => ({
    id: 'm',
    connectionId: 'c',
    topic: 'sensors/room',
    payload: 'full message',
    qos: 0,
    retain: 0,
    out: 0,
  })),
}))
vi.mock('@/database/useServices', () => ({ default: () => ({ messageService: service }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

describe('Message history page', () => {
  it('loads translations in every locale', () => {
    for (const locale of ['zh', 'en', 'ja', 'tr', 'hu', 'ko']) {
      for (const key of Object.keys(historyLabels)) expect(messages[locale].connections.historyCenter[key]).toBeTruthy()
    }
  })
  it('renders the table, applies search, pages the same filter, and loads full detail only on click', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    const wrapper = mount(History, {
      global: { plugins: [ElementPlus, createI18n({ legacy: true, locale: 'zh', messages })] },
    })
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('历史消息')
      expect(wrapper.text()).toContain('sensors/room')
      expect(service.historyDetail).not.toHaveBeenCalled()
      await wrapper.get('input[placeholder="Topic"]').setValue('sensors')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      await wrapper.get('input[placeholder="Topic"]').setValue('unsubmitted')
      await wrapper.get('.btn-next').trigger('click')
      await flushPromises()
      expect(service.historyPage).toHaveBeenLastCalledWith(
        { topic: 'sensors' },
        { snapshot: { maxRowId: 500, revision: 0 }, offset: 50, limit: 50 },
      )
      await wrapper.get('.el-table__row').trigger('click')
      await flushPromises()
      expect(service.historyDetail).toHaveBeenCalledWith('m')
      expect(wrapper.text()).toContain('full message')
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })
})

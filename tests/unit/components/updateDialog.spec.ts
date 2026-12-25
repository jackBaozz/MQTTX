import { expect } from 'chai'
import { ElDialog } from 'element-plus'
import { mount } from '@vue/test-utils'
import Update from '@/views/update/index.vue'

describe('Desktop update dialog', () => {
  it('shows the available version in the title when the release notes omit it', async () => {
    const wrapper = mount(Update, {
      global: {
        mocks: {
          $store: { getters: { autoCheck: false } },
          $t: (key: string) => (key === 'update.updateTitle' ? '有可用更新' : key),
        },
        stubs: { 'el-dialog': ElDialog, 'el-button': true, 'el-progress': true, teleport: true },
      },
    })

    try {
      await wrapper.setData({ showDialog: true, version: 'v1.13.3' })
      expect(wrapper.find('.update-dialog .el-dialog__title').text()).to.equal('有可用更新 v1.13.3')
    } finally {
      wrapper.unmount()
    }
  })
})

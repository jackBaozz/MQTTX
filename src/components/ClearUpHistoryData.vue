<template>
  <my-dialog
    :title="$t('connections.cleanHistoryData')"
    v-model:visible="showDialog"
    class="clean-data"
    width="450px"
    @confirm="cleanHistoryData"
    @close="resetData"
  >
    <el-icon class="el-icon-warning"><el-icon-warning /></el-icon>{{ $t('settings.cleanHistoryDialogMessage') }}
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import MyDialog from './MyDialog.vue'
import useServices from '@/database/useServices'

export default defineComponent({
  name: 'ClearUpHistoryData',
  components: {
    MyDialog,
  },
  props: {
    visible: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['update:visible'],
  data() {
    return {
      showDialog: this.visible,
    }
  },
  watch: {
    visible(val: boolean) {
      this.showDialog = val
    },
  },
  methods: {
    async cleanHistoryData() {
      const {
        connectionService,
        historyMessageHeaderService,
        historyMessagePayloadService,
        messageService,
        topicNodeService,
      } = useServices()

      await Promise.all([
        connectionService.cleanLeatest(),
        historyMessageHeaderService.clean(),
        historyMessagePayloadService.clean(),
        messageService.cleanAll(),
        topicNodeService.clearTree(),
      ])

      this.$message.success(this.$tc('connections.cleanHistorySuccess'))
      this.$log.info('History cleared successfully')
      this.resetData()
    },
    resetData() {
      this.showDialog = false
      this.$emit('update:visible', false)
    },
  },
})
</script>

<style lang="scss">
.clean-data {
  .el-icon-warning {
    color: var(--color-main-yellow);
    margin-right: 5px;
    font-size: 20px;
  }
  .el-dialog__body {
    padding-bottom: 0px;
    word-break: normal;
    color: var(--color-text-default);
  }
}
</style>

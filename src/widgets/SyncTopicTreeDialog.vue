<template>
  <my-dialog
    class="sync-connection-dialog"
    :visible="visible"
    :title="$t('viewer.syncConnectionTitle')"
    width="380px"
    :confirm-loading="syncConnectionLoading"
    destroy-on-close
    @confirm="handleSyncConnection"
    @update:visible="$emit('update:visible', $event)"
    @open="autoSyncConnection"
  >
    <div>
      <connection-select v-model="selectedConnectionId" size="small" :disabled="syncConnectionId !== ''" />
      <span class="ml-3 cursor-pointer">
        <el-tooltip
          :content="$t('viewer.syncConnectionToTopicTreeTips')"
          placement="top"
          :effect="theme !== 'light' ? 'light' : 'dark'"
        >
          <i class="iconfont icon-about"></i>
        </el-tooltip>
      </span>
    </div>
    <el-alert v-if="syncConnectionTip" type="warning" class="sync-connection-tip">{{ syncConnectionTip }}</el-alert>
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import ConnectionSelect from '@/components/ConnectionSelect.vue'
import MyDialog from '@/components/MyDialog.vue'
import useServices from '@/database/useServices'
import { buildTopicTreeFromStats } from '@/utils/topicTree'

export default defineComponent({
  name: 'SyncTopicTreeDialog',
  components: {
    ConnectionSelect,
    MyDialog,
  },
  props: {
    visible: {
      type: Boolean,
      default: false,
    },
    syncConnectionId: {
      type: String,
      default: '',
    },
  },
  emits: ['update:visible', 'success'],
  data() {
    return {
      selectedConnectionId: '',
      syncConnectionLoading: false,
      syncConnectionTip: '',
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
    }),
  },
  methods: {
    async handleSyncConnection() {
      const { messageService, topicNodeService } = useServices()
      try {
        this.syncConnectionLoading = true
        setTimeout(() => {
          if (this.syncConnectionLoading) {
            this.syncConnectionTip = this.$tc('viewer.syncTakeLongTime')
          }
        }, 3000)
        const messageTopicNodeStats = await messageService.getMessageTopicNodeStats(this.selectedConnectionId)
        if (messageTopicNodeStats === null) return
        const { connection, topicStats } = messageTopicNodeStats
        const syncedTopicTree = buildTopicTreeFromStats(connection, topicStats)
        await topicNodeService.updateTopicNodes(syncedTopicTree)
        this.$emit('success', syncedTopicTree)
        this.$message.success(
          this.$tc('viewer.syncConnectionToTopicTreeSuccess', 0, {
            connectionName: `${connection.name}@${connection.host}`,
          }),
        )
        this.$log.info(`Topic Tree: Successfully sync connection (${connection.name}@${connection.host}) to topic tree`)
      } catch (error) {
        this.$message.error(
          this.$tc('viewer.syncConnectionToTopicTreeFailed', 0, {
            connectionId: this.selectedConnectionId,
          }),
        )
        this.$log.error(
          `Topic Tree: Failed to sync connection (${this.selectedConnectionId}) to topic tree: ${(
            error as Error
          ).toString()}`,
        )
      } finally {
        this.$emit('update:visible', false)
        this.syncConnectionLoading = false
        this.syncConnectionTip = ''
      }
    },
    async autoSyncConnection() {
      if (this.syncConnectionId) {
        this.selectedConnectionId = this.syncConnectionId
      }
    },
  },
})
</script>

<style lang="scss">
.sync-connection-dialog {
  .sync-connection-tip {
    margin-top: 12px;
    word-break: break-word;
    &.el-alert .el-alert__description {
      margin-top: 0px;
    }
  }
}
</style>

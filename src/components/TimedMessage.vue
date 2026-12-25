<template>
  <my-dialog
    :title="$t('connections.timedMessage')"
    v-model:visible="showDialog"
    class="timed-message"
    width="340px"
    @confirm="publishTimedMsg"
    @close="resetData"
  >
    <el-form ref="form" label-position="left" label-width="160px" :model="record" size="small">
      <el-row :gutter="20">
        <el-col :span="24">
          <el-form-item :label="$t('connections.msgFrequency')">
            <el-input-number v-model="record.sendFrequency" controls-position="right" :min="1"> </el-input-number>
          </el-form-item>
        </el-col>
      </el-row>
    </el-form>
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import MyDialog from './MyDialog.vue'

interface TimedForm {
  sendFrequency: number | undefined
}

export default defineComponent({
  name: 'TimedMessage',
  components: {
    MyDialog,
  },
  props: {
    visible: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['setTimerSuccess', 'update:visible'],
  data() {
    return {
      showDialog: this.visible,
      record: {
        sendFrequency: undefined,
      } as TimedForm,
    }
  },
  watch: {
    visible(val: boolean) {
      this.showDialog = val
    },
  },
  methods: {
    publishTimedMsg() {
      const { sendFrequency } = this.record
      if (sendFrequency) {
        this.$emit('setTimerSuccess', sendFrequency)
        this.$message.success(this.$tc('connections.setTimerSuccess'))
      }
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
.timed-message {
  .el-input-number--small {
    width: 100%;
  }
}
</style>

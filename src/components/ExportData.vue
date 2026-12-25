<template>
  <my-dialog
    :title="$t('connections.exportData')"
    v-model:visible="showDialog"
    class="export-data"
    width="350px"
    :confirmLoading="confirmLoading"
    @confirm="exportData"
    @close="resetData"
    @keyupEnter="exportData"
  >
    <el-form ref="form" label-position="left" label-width="190px" :model="record">
      <el-row :gutter="20">
        <el-col :span="24">
          <el-form-item :label="$t('connections.exportFormat')" prop="exportFormat">
            <el-select size="small" v-model="record.exportFormat">
              <el-option
                v-for="(format, index) in ['JSON', 'YAML', 'CSV', 'XML', 'Excel']"
                :key="index"
                :value="format"
              >
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="24">
          <el-form-item class="swtich-item" :label="$t('connections.allConnections')" prop="allConnections">
            <el-tooltip
              v-if="connection"
              placement="top"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :show-after="500"
              :content="$t('connections.allConnectionsTips')"
            >
              <a href="javascript:;" class="icon-tip">
                <el-icon class="el-icon-question"><el-icon-question /></el-icon>
              </a>
            </el-tooltip>
            <el-switch v-model="record.allConnections" :disabled="!connection"></el-switch>
          </el-form-item>
        </el-col>
      </el-row>
    </el-form>
    <el-dialog
      width="50%"
      :title="$t('settings.exportProgress')"
      :close-on-click-modal="false"
      v-model="progressVisible"
      append-to-body
    >
      <el-progress :percentage="getProgressNumber(exportProgress)" color="var(--color-main-green)"></el-progress>
    </el-dialog>
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { mapGetters } from 'vuex'
import { ipcRenderer } from 'electron'
import MyDialog from './MyDialog.vue'

type ExportFormat = 'JSON' | 'YAML' | 'XML' | 'CSV' | 'Excel'

interface ExportForm {
  exportFormat: ExportFormat
  allConnections: boolean
}

export default defineComponent({
  name: 'ExportData',
  components: {
    MyDialog,
  },
  props: {
    connection: {
      type: Object as PropType<ConnectionModel | undefined>,
      default: undefined,
    },
    visible: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['update:visible'],
  data() {
    return {
      showDialog: this.visible,
      confirmLoading: false,
      progressVisible: false,
      exportProgress: 0,
      record: {
        exportFormat: 'JSON',
        allConnections: false,
      } as ExportForm,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
    }),
  },
  watch: {
    visible(val: boolean) {
      this.showDialog = val
    },
  },
  created() {
    this.record.allConnections = !this.connection ? true : false
  },
  methods: {
    exportData() {
      // Use stream export for all formats to avoid memory issues
      this.streamExportData()
    },
    streamExportData() {
      this.confirmLoading = true

      let filename = this.$t('connections.allConnections') as string
      if (!this.record.allConnections && this.connection) {
        filename = this.connection.name
      }

      const connectionId = this.record.allConnections ? undefined : this.connection?.id

      ipcRenderer.send('streamExportData', filename, this.record.exportFormat, connectionId)

      // Listen for progress updates
      ipcRenderer.on('exportProgress', (_event, progress: number) => {
        // Show progress dialog when first progress event is received (after user selects save location)
        if (!this.progressVisible) {
          this.progressVisible = true
        }
        this.exportProgress = progress
      })

      ipcRenderer.on('saved', () => {
        // Show 100% progress for a moment before closing
        this.exportProgress = 1

        setTimeout(() => {
          this.$message.success(`${filename} ${this.$t('common.exportSuccess')}`)
          this.resetData()
        }, 800) // Wait 800ms to let user see the completion
      })

      ipcRenderer.on('exportError', (_event, error: string) => {
        this.$message.error(`Export failed: ${error}`)
        this.progressVisible = false
        this.confirmLoading = false
      })
    },
    resetData() {
      this.showDialog = false
      this.progressVisible = false
      this.$emit('update:visible', false)
      this.confirmLoading = false
      this.exportProgress = 0
      ipcRenderer.removeAllListeners('saved')
      ipcRenderer.removeAllListeners('exportProgress')
      ipcRenderer.removeAllListeners('exportError')
    },
    getProgressNumber(progress: number | string) {
      return Number((typeof progress === 'string' ? Number(progress) * 100 : progress * 100).toFixed(1))
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/mixins.scss';

.export-data {
  .el-dialog__body {
    padding-bottom: 0px;
    @include dialog-icon-tip;
    .swtich-item {
      .el-form-item__content {
        text-align: right;
      }
    }
  }
}
</style>

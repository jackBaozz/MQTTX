<template>
  <my-dialog
    :title="$t('connections.exportData')"
    :visible.sync="showDialog"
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
              :open-delay="500"
              :content="$t('connections.allConnectionsTips')"
            >
              <a href="javascript:;" class="icon-tip">
                <i class="el-icon-question"></i>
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
      :visible.sync="progressVisible"
      append-to-body
    >
      <el-progress :percentage="getProgressNumber(this.exportProgress)" color="var(--color-main-green)"></el-progress>
    </el-dialog>
  </my-dialog>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import { exportStreamData, onExportError, onExportProgress, onExportSaved } from '@/platform/ipc'
import type { TauriUnlistenFn } from '@/platform/tauri'
import MyDialog from './MyDialog.vue'

type ExportFormat = 'JSON' | 'YAML' | 'XML' | 'CSV' | 'Excel'

interface ExportForm {
  exportFormat: ExportFormat
  allConnections: boolean
}

@Component({
  components: {
    MyDialog,
  },
})
export default class ExportData extends Vue {
  @Getter('currentTheme') private theme!: Theme

  @Prop({ default: undefined }) public connection!: ConnectionModel
  @Prop({ default: false }) public visible!: boolean

  private showDialog: boolean = this.visible
  private confirmLoading = false
  private progressVisible = false
  private exportProgress = 0
  private record: ExportForm = {
    exportFormat: 'JSON',
    allConnections: false,
  }

  private unlistenFns: TauriUnlistenFn[] = []
  private savedTimer: ReturnType<typeof setTimeout> | null = null

  @Watch('visible')
  private onVisibleChanged(val: boolean) {
    this.showDialog = val
  }

  private clearExportListeners() {
    if (this.savedTimer !== null) {
      clearTimeout(this.savedTimer)
      this.savedTimer = null
    }
    for (const unlisten of this.unlistenFns) {
      unlisten()
    }
    this.unlistenFns = []
  }

  private exportData() {
    // Use stream export for all formats to avoid memory issues
    void this.streamExportData()
  }

  private async streamExportData() {
    this.clearExportListeners()
    this.confirmLoading = true

    let filename = this.$t('connections.allConnections') as string
    if (!this.record.allConnections) {
      filename = this.connection.name
    }

    const connectionId = this.record.allConnections ? undefined : this.connection.id
    let finished = false

    try {
      const [unlistenProgress, unlistenSaved, unlistenError] = await Promise.all([
        onExportProgress(({ progress }) => {
          // Show progress dialog when first progress event is received (after user selects save location)
          if (!this.progressVisible) {
            this.progressVisible = true
          }
          this.exportProgress = progress
        }),
        onExportSaved(() => {
          finished = true
          // Show 100% progress for a moment before closing
          this.exportProgress = 1

          this.savedTimer = setTimeout(() => {
            this.savedTimer = null
            this.$message.success(`${filename} ${this.$t('common.exportSuccess')}`)
            this.resetData()
          }, 800) // Wait 800ms to let user see the completion
        }),
        onExportError(({ error }) => {
          finished = true
          this.$message.error(`Export failed: ${error}`)
          this.progressVisible = false
          this.confirmLoading = false
          this.clearExportListeners()
        }),
      ])
      this.unlistenFns = [unlistenProgress, unlistenSaved, unlistenError]

      await exportStreamData(filename, this.record.exportFormat, connectionId)
      if (!finished && !this.progressVisible && this.savedTimer === null) {
        this.confirmLoading = false
        this.clearExportListeners()
      }
    } catch (error) {
      if (!finished) {
        this.$message.error(`Export failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      this.progressVisible = false
      this.confirmLoading = false
      this.clearExportListeners()
    }
  }

  private resetData() {
    this.clearExportListeners()
    this.showDialog = false
    this.progressVisible = false
    this.$emit('update:visible', false)
    this.confirmLoading = false
    this.exportProgress = 0
  }

  private getProgressNumber(progress: number | string) {
    return Number((typeof progress === 'string' ? Number(progress) * 100 : progress * 100).toFixed(1))
  }

  private created() {
    this.record.allConnections = !this.connection ? true : false
  }

  private beforeDestroy() {
    this.clearExportListeners()
  }
}
</script>

<style lang="scss">
@import '~@/assets/scss/mixins.scss';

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

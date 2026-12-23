<template>
  <my-dialog
    :title="title"
    :visible.sync="showDialog"
    class="import-data"
    width="350px"
    :confirmLoading="confirmLoading"
    @confirm="importData"
    @close="resetData"
  >
    <el-form ref="form" label-position="left" label-width="130px" :model="record">
      <el-row :gutter="20">
        <el-col :span="24">
          <el-form-item :label="$t('connections.importFormat')">
            <el-input size="small" v-model="format" readonly></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="22">
          <el-form-item :label="$t('connections.importFile')">
            <el-input size="small" v-model="record.filePath"></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="2">
          <a href="javascript:;" class="icon-upload" @click="getFileData">
            <i class="el-icon-folder-opened"></i>
          </a>
        </el-col>
        <el-collapse-transition>
          <div v-if="record.fileName">
            <el-col :span="22">
              <el-form-item :label="$t('connections.flieName')">
                <el-input size="small" v-model="record.fileName" readonly></el-input>
              </el-form-item>
            </el-col>
            <el-col :span="2">
              <a href="javascript:;" class="icon-upload icon-file-name">
                <i class="el-icon-document-checked"></i>
              </a>
            </el-col>
          </div>
        </el-collapse-transition>
      </el-row>
    </el-form>
  </my-dialog>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import { openFileDialog, readTextFile } from '@/platform/dialog'
import MyDialog from './MyDialog.vue'
import { ElLoadingComponent } from 'element-ui/types/loading'

@Component({
  components: {
    MyDialog,
  },
})
export default class ImportScript extends Vue {
  @Getter('currentTheme') private theme!: Theme

  @Prop({ default: false }) public visible!: boolean
  @Prop({ required: true }) public title!: string
  @Prop({ required: true }) public extension!: string
  @Prop({ required: true }) public format!: FunctionType | SchemaType

  private showDialog: boolean = this.visible
  private confirmLoading = false
  private record: ImportScriptForm = {
    filePath: '',
    fileName: '',
    fileContent: '',
  }

  @Watch('visible')
  private onVisibleChanged(val: boolean) {
    this.showDialog = val
  }

  private async getFileData() {
    let loading: ElLoadingComponent | undefined = undefined
    const extensions = this.extension === 'avsc' ? ['avsc', 'json'] : [`${this.extension}`]
    try {
      const selected = await openFileDialog({
        filters: [{ name: '', extensions }],
      })
      const filePath = Array.isArray(selected) ? selected[0] : selected
      if (filePath) {
        loading = this.$loading({
          target: '.import-data .el-dialog',
          spinner: 'el-icon-loading',
        })
        await this.getFileContentByFs(filePath)
      }
    } catch (err) {
      this.$message.error(err instanceof Error ? err.message : String(err))
    } finally {
      loading?.close()
    }
  }

  private async getFileContentByFs(filePath: string) {
    try {
      const content = await readTextFile(filePath)
      this.assignValueToRecord(filePath, content)
    } catch (err) {
      this.$message.error(`${this.$t('connections.readFileErr')}${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private assignValueToRecord(filePath: string, fileContent: string) {
    if (fileContent) {
      this.record.filePath = filePath
      this.record.fileName = filePath.split(/[/\\]/).pop() || filePath
      this.record.fileContent = fileContent
    }
  }

  private async importData() {
    this.confirmLoading = true
    if (!this.record.fileContent.length) {
      this.$message.error(this.$tc('connections.uploadFileTip'))
      return
    }
    this.confirmLoading = false
    // avoid display twice message
    // this.$message.success(this.$tc('common.importSuccess'))
    this.$emit('finish', this.record)
    this.resetData()
  }

  private resetData() {
    this.showDialog = false
    this.$emit('update:visible', false)
    this.record = {
      filePath: '',
      fileName: '',
      fileContent: '',
    }
  }
}
</script>

<style lang="scss">
.import-data {
  .el-dialog__body {
    padding-bottom: 0px;
  }
  .icon-upload {
    display: inline-block;
    margin-top: 9px;
  }
  .icon-file-name {
    cursor: default;
  }
  .el-col-2 {
    padding-left: 5px !important;
  }
  .el-dialog {
    overflow: hidden;
    .el-loading-mask {
      opacity: 0.5;
    }
  }
  .import-data-tip {
    margin-bottom: 12px;
    word-break: break-word;
  }
}
</style>

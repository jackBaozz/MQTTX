<template>
  <my-dialog
    :title="$t('connections.importData')"
    v-model:visible="showDialog"
    class="import-data"
    width="350px"
    :confirmLoading="confirmLoading"
    @confirm="importData"
    @close="resetData"
  >
    <el-alert
      class="import-data-tip"
      :title="$t('connections.importDataTip')"
      type="warning"
      show-icon
      :closable="false"
    >
    </el-alert>
    <el-form ref="form" label-position="left" label-width="130px" :model="record">
      <el-row :gutter="20">
        <el-col :span="24">
          <el-form-item :label="$t('connections.importFormat')">
            <el-select size="small" v-model="record.importFormat">
              <el-option
                v-for="(format, index) in ['JSON', 'YAML', 'CSV', 'XML', 'Excel']"
                :key="index"
                :value="format"
              >
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="22">
          <el-form-item :label="$t('connections.importFile')">
            <el-tooltip placement="top" :effect="theme !== 'light' ? 'light' : 'dark'" :show-after="500">
              <template #content>
                <div v-html="$t('connections.importConnectionsTip')"></div>
              </template>
              <a href="javascript:;" class="icon-tip">
                <el-icon class="el-icon-question"><el-icon-question /></el-icon>
              </a>
            </el-tooltip>
            <el-input size="small" v-model="record.filePath" @change="handleFilePathChange"></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="2">
          <a href="javascript:;" class="icon-upload" @click="getFileData">
            <el-icon class="el-icon-folder-opened"><el-icon-folder-opened /></el-icon>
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
                <el-icon class="el-icon-document-checked"><el-icon-document-checked /></el-icon>
              </a>
            </el-col>
          </div>
        </el-collapse-transition>
      </el-row>
    </el-form>
    <el-dialog
      width="50%"
      :title="$t('settings.importProgress')"
      :close-on-click-modal="false"
      v-model="progressVisible"
      append-to-body
    >
      <el-progress :percentage="getProgressNumber(importMsgsProgress)" color="var(--color-main-green)"></el-progress>
    </el-dialog>
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import fs from 'fs'
import castArray from 'lodash/castArray'
import { dialog } from '@electron/remote'
import type { ElLoading } from 'element-plus'
import MyDialog from './MyDialog.vue'
import useServices from '@/database/useServices'
import {
  emptyArray,
  stringProps,
  recoverSpecialDataTypesFromString,
  recoverXMLElement,
} from '@/utils/importExportTypes'
import { ConnectionBackupRecord, readConnectionBackup } from '@/utils/connectionBackup'

type LoadingInstance = ReturnType<typeof ElLoading.service>

type ImportFormat = 'JSON' | 'YAML' | 'XML' | 'CSV' | 'Excel'

interface ImportForm {
  importFormat: ImportFormat
  filePath: string
  fileName: string
  fileContent: ConnectionBackupRecord[]
}

export default defineComponent({
  name: 'ImportData',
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
      importMsgsProgress: 0,
      showDialog: this.visible,
      confirmLoading: false,
      progressVisible: false,
      record: {
        importFormat: 'JSON',
        filePath: '',
        fileName: '',
        fileContent: [],
      } as ImportForm,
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
    'record.importFormat'() {
      this.record.fileContent = []
      this.record.fileName = ''
      this.record.filePath = ''
    },
  },
  methods: {
    handleFilePathChange(val: string) {
      if (!val) {
        return
      }
      this.readFilePath(val, this.getExtensionName())
    },
    getExtensionName() {
      const lowerFormat = this.record.importFormat.toLowerCase()
      return lowerFormat === 'excel' ? 'xlsx' : lowerFormat
    },
    getFileData() {
      let loading: LoadingInstance | undefined = undefined
      const extensionName = this.getExtensionName()
      dialog
        .showOpenDialog({
          properties: ['openFile'],
          filters: [{ name: '', extensions: [`${extensionName}`] }],
        })
        .then(async (res) => {
          const { filePaths } = res
          if (filePaths.length) {
            loading = this.$loading({
              target: '.import-data .el-dialog',
            })
            const filePath = filePaths[0]
            await this.readFilePath(filePath, extensionName)
          }
        })
        .catch(() => {})
        .finally(() => {
          loading?.close()
        })
    },
    async getExcelContentByXlsx(filePath: string) {
      let ExcelConvert: typeof import('xlsx')
      let workbook: import('xlsx').WorkBook
      try {
        ExcelConvert = (await import('xlsx')).default
        workbook = ExcelConvert.readFile(filePath, { cellDates: true, dateNF: 'dd/mm/yyyy' })
      } catch (err) {
        this.$message.error(`${this.$t('connections.readFileErr')}${(err as Error).message}`)
        return
      }
      const sheets = workbook.Sheets
      let caughtError = false
      let content: any[] = []
      for (const sheet in sheets) {
        if (sheets.hasOwnProperty(sheet)) {
          const oneSheetJson = ExcelConvert.utils.sheet_to_json(sheets[sheet])
          content = content.concat(oneSheetJson)
        }
      }

      const parseStringProps = (connection: any): ConnectionModel => {
        let { messages, subscriptions, properties, will } = connection
        try {
          messages = JSON.parse(messages)
          subscriptions = JSON.parse(subscriptions)
          properties = JSON.parse(properties)
          will = JSON.parse(will)
        } catch (err) {
          const error = err as unknown as Error
          this.$message.error(error.toString())
          caughtError = true
        }
        return Object.assign(connection, { messages, subscriptions, properties, will })
      }
      const jsonContent = content.map((connection): ConnectionModel => parseStringProps(connection))
      if (!caughtError) {
        this.assignValueToRecord(filePath, jsonContent)
      }
    },
    async readFilePath(filePath: string, extensionName: string) {
      this.record.fileContent = []
      this.record.fileName = ''
      this.record.filePath = ''
      if (extensionName === 'xlsx') {
        await this.getExcelContentByXlsx(filePath)
      } else {
        await this.getFileContentByFs(filePath)
      }
    },
    async getFileContentByFs(filePath: string) {
      let content: string
      try {
        content = await fs.promises.readFile(filePath, 'utf-8')
      } catch (err) {
        this.$message.error(`${this.$t('connections.readFileErr')}${(err as Error).message}`)
        return
      }
      try {
        const fileContent = await this.getDiffFormatData(content)
        this.assignValueToRecord(filePath, fileContent)
      } catch (err) {
        this.$message.error((err as Error).toString())
      }
    },
    assignValueToRecord(filePath: string, fileContent: ConnectionBackupRecord[] | undefined) {
      if (fileContent) {
        const res = this.verifyFileContent(fileContent)
        if (!res) {
          this.$message.error(this.$tc('connections.fileContentRequired'))
          return
        }
        this.record.filePath = filePath
        const nameIndex = filePath.split('/').length - 1
        this.record.fileName = filePath.split('/')[nameIndex]
        // Shallow freeze skips Vue's recursive observation walk across large backups.
        this.record.fileContent = Object.freeze(fileContent) as ConnectionBackupRecord[]
      }
    },
    verifyFileContent(data: ConnectionBackupRecord[]) {
      try {
        const { collections } = readConnectionBackup(data)
        return !collections.length || this.record.importFormat === 'JSON'
      } catch (error) {
        return false
      }
    },
    async getDiffFormatData(content: string): Promise<ConnectionBackupRecord[] | undefined> {
      switch (this.record.importFormat) {
        case 'JSON':
          return this.getJSONData(content)
        case 'YAML':
          return this.getYAMLData(content)
        case 'CSV':
          return this.getCSVData(content)
        case 'XML':
          return this.getXMLData(content)
        default:
          break
      }
    },
    getJSONData(data: string): ConnectionBackupRecord[] {
      const _data = JSON.parse(data)
      const fileContent: ConnectionBackupRecord[] = Array.isArray(_data) ? _data : [_data]
      return fileContent
    },
    async getYAMLData(data: string): Promise<ConnectionModel[]> {
      const { default: YAML } = await import('js-yaml')
      const fileContent = YAML.load(data) as ConnectionModel[]
      return fileContent
    },
    async getXMLData(data: string): Promise<ConnectionModel[]> {
      // xml-js can return complete records from a truncated document.
      const doc = new window.DOMParser().parseFromString(data, 'application/xml')
      // Chromium inserts an XHTML error element. A user property named parsererror is valid.
      const errors = doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'parsererror')
      if (doc.documentElement.nodeName !== 'root' || errors.length) {
        throw new Error('Invalid XML backup')
      }
      const { default: XMLConvert } = await import('xml-js')
      const { root } = XMLConvert.xml2js(data, {
        compact: true,
        ignoreComment: true,
        ignoreDeclaration: true,
        ignoreInstruction: true,
        ignoreAttributes: true,
        ignoreDoctype: true,
      }) as any
      // { root: { oneConnection: {} or [] } }, or { root: {} } for a single connection
      const connections = recoverXMLElement('root', root.oneConnection ?? root)
      return castArray(connections ?? []).map((connection) => ({
        ...connection,
        // An empty list is null in older exports, and a list with one item is not an array.
        messages: castArray(connection.messages ?? []),
        subscriptions: castArray(connection.subscriptions ?? []),
      }))
    },
    async getCSVData(data: string): Promise<ConnectionModel[]> {
      const { default: CSVConvert } = await import('csvtojson')
      const fileContent: ConnectionModel[] = []
      await CSVConvert()
        .fromString(data)
        .subscribe((jsonObj) => {
          const formatObj = (obj: any) => {
            if (obj) {
              const objStr = typeof obj === 'string' ? obj : JSON.stringify(obj)
              const objStrFormat = recoverSpecialDataTypesFromString(objStr)
                .replace(/"=\\"(\d+\.(\d+)?0)\\""/g, '"$1"')
                .replace(/:"true"/g, ':true')
                .replace(/:"false"/g, ':false')
              return JSON.parse(objStrFormat)
            }
            return obj
          }

          let { messages, subscriptions, properties, will, ...otherProps } = jsonObj

          if (messages === emptyArray) messages = []
          if (subscriptions === emptyArray) subscriptions = []

          try {
            messages = formatObj(messages)
            subscriptions = formatObj(subscriptions)
            properties = formatObj(properties)
            will = formatObj(will)
            otherProps = formatObj(otherProps)
            // Convert string number to number
            Object.keys(otherProps).forEach((item) => {
              if (typeof otherProps[item] === 'string' && otherProps[item] !== '' && !stringProps.includes(item)) {
                const numValue = Number(otherProps[item])
                otherProps[item] = !isNaN(numValue) ? numValue : otherProps[item]
              }
            })
            fileContent.push({ messages, subscriptions, properties, will, ...otherProps })
          } catch (err) {
            const error = err as unknown as Error
            this.$message.error(error.toString())
          }
        })
      return fileContent
    },
    async importData() {
      this.confirmLoading = true
      try {
        const { connectionService } = useServices()
        const useJsonFileImport =
          this.record.importFormat === 'JSON' && Boolean(this.record.filePath) && Boolean(this.record.fileName)
        if (!this.record.fileContent.length && !useJsonFileImport) {
          this.$message.error(this.$tc('connections.uploadFileTip'))
          return
        }
        this.progressVisible = true
        let importDataResult: string
        if (useJsonFileImport && typeof connectionService.importJsonFile === 'function') {
          // Release the renderer's parsed array before main reads the file directly from disk.
          this.record.fileContent = []
          importDataResult = await connectionService.importJsonFile(this.record.filePath, (progress) => {
            this.importMsgsProgress = progress
          })
        } else {
          importDataResult = await connectionService.import(this.record.fileContent, (progress) => {
            this.importMsgsProgress = progress
          })
        }
        if (importDataResult === 'ok') {
          this.record.fileContent = []
          this.$message.success(this.$tc('common.importSuccess'))
          setTimeout(() => {
            this.resetData()
            location.reload()
          }, 2000)
        } else {
          this.progressVisible = false
          this.$message.error(importDataResult)
        }
      } catch (err) {
        this.progressVisible = false
        const error = err as unknown as Error
        this.$message.error(error.toString())
      } finally {
        this.confirmLoading = false
      }
    },
    resetData() {
      this.progressVisible = false
      this.showDialog = false
      this.$emit('update:visible', false)
      this.record = {
        importFormat: 'JSON',
        filePath: '',
        fileName: '',
        fileContent: [],
      }
      this.importMsgsProgress = 0
    },
    getProgressNumber(progress: number | string) {
      return Number((typeof progress === 'string' ? Number(progress) * 100 : progress * 100).toFixed(1))
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/mixins.scss';

.import-data {
  .el-dialog__body {
    padding-bottom: 0px;
    @include dialog-icon-tip;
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

<template>
  <div class="log-view rightbar">
    <div class="titlebar">
      <h1>{{ $t('log.log') }}</h1>
      <el-select size="small" v-model="selectedLogLevel" @change="updateLogLevel">
        <el-option label="DEBUG" value="debug"></el-option>
        <el-option label="INFO" value="info"></el-option>
        <el-option label="WARN" value="warn"></el-option>
        <el-option label="ERROR" value="error"></el-option>
      </el-select>
    </div>
    <div class="editor-container log-editor">
      <Editor
        ref="logEditor"
        id="log"
        :model-value="logValue"
        lineNumbers="on"
        renderHighlight="line"
        wordWrap="on"
        lang="logLanguage"
        :lineHeight="22"
        :isCustomerLang="true"
        :disabled="true"
        :fontSize="14"
        :lineNumbersMinChars="5"
        :editorTheme="editorTheme"
      />
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters, mapActions } from 'vuex'
import Editor from '@/components/Editor.vue'
import fs from 'fs-extra'
import { getOrCreateLogDir, watchFileAppender } from '@/utils/logger'
import path from 'path'

interface LogEditorInstance {
  scrollToBottom: () => void
  appendValue: (value: string, maxBytes: number) => void
}

// Loading the whole file (up to maxLogSize = 10MB) into a reactive string
// froze the page; only the tail matters for a log viewer.
const TAIL_BYTES = 512 * 1024

export default defineComponent({
  name: 'Logs',
  components: {
    Editor,
  },
  data() {
    return {
      logValue: '',
      selectedLogLevel: 'info' as LogLevel,
      stopLogWatcher: undefined as (() => void) | undefined,
      reloadOnVisible: false,
      visibilityHandler: undefined as (() => void) | undefined,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      logLevel: 'logLevel',
    }),
    editorTheme(): 'editor-log' | 'editor-log-dark' | 'editor-log-night' {
      switch (this.theme) {
        case 'dark':
          return 'editor-log-dark'
        case 'night':
          return 'editor-log-night'
        default:
          return 'editor-log'
      }
    },
  },
  methods: {
    ...mapActions({
      actionSetLogLevel: 'SET_LOG_LEVEL',
    }),
    loadData(): Promise<void> {
      const LOG_DIR = getOrCreateLogDir()
      const LOG_PATH = path.join(LOG_DIR, 'log')
      this.selectedLogLevel = this.logLevel as LogLevel
      // if the log file was removed when the MQTTX running, log4js will not append message to file, so we should do nothing.
      if (!fs.existsSync(LOG_PATH)) return Promise.resolve()
      return new Promise((resolve) => {
        fs.stat(LOG_PATH, (statError, stats) => {
          if (statError) {
            this.onLogReadErrorHandle(statError)
            resolve()
            return
          }
          const size = stats.size
          const start = Math.max(0, size - TAIL_BYTES)
          fs.open(LOG_PATH, 'r', (openError, fd) => {
            if (openError) {
              this.onLogReadErrorHandle(openError)
              resolve()
              return
            }
            const length = size - start
            const buffer = Buffer.alloc(length)
            fs.read(fd, buffer, 0, length, start, (readError, _bytes, result) => {
              fs.close(fd, () => {})
              if (readError) {
                this.onLogReadErrorHandle(readError)
                resolve()
                return
              }
              let text = result.toString('utf-8')
              if (start > 0) {
                // Drop the first (partial) line so the view starts on a real entry.
                const firstNewline = text.indexOf('\n')
                text = firstNewline >= 0 ? text.slice(firstNewline + 1) : text
              }
              this.logValue = text
              resolve()
            })
          })
        })
      })
    },
    scrollDown() {
      const thisEditor = this.$refs.logEditor as LogEditorInstance | undefined
      if (!thisEditor) return
      thisEditor.scrollToBottom()
    },
    appendLine(msg: string): void {
      // Push directly into Monaco with a rolling tail cap instead of growing a
      // reactive string copy in Vue state.
      const logEditor = this.$refs.logEditor as LogEditorInstance | undefined
      logEditor?.appendValue(msg, TAIL_BYTES)
    },
    onLogReadErrorHandle(err: NodeJS.ErrnoException): void {
      if (err) {
        this.$log.error(err.toString())
      }
    },
    onLogReadDataHandle(msg: Buffer): void {
      // append new buffer to logValue
      this.appendLine(msg.toString())
      this.scrollDown()
    },
    updateLogLevel(val: LogLevel) {
      const logger = this.$logRegsity()
      logger.level = this.selectedLogLevel
      this.actionSetLogLevel({
        logLevel: val,
      })
    },
  },
  created() {
    this.loadData()
  },
  mounted() {
    const LOG_DIR = getOrCreateLogDir()
    const LOG_PATH = path.join(LOG_DIR, 'log')
    const startWatcher = () => {
      if (this.stopLogWatcher) return
      this.stopLogWatcher = watchFileAppender(LOG_PATH, this.onLogReadDataHandle, this.onLogReadErrorHandle)
    }
    const stopWatcher = () => {
      this.stopLogWatcher?.()
      this.stopLogWatcher = undefined
    }
    if (typeof document === 'undefined' || !document.hidden) {
      startWatcher()
    } else {
      this.reloadOnVisible = true
    }

    if (typeof document !== 'undefined') {
      this.visibilityHandler = () => {
        if (document.hidden) {
          stopWatcher()
          this.reloadOnVisible = true
          return
        }
        if (this.reloadOnVisible) {
          this.reloadOnVisible = false
          Promise.resolve(this.loadData?.()).then(() => {
            if (!this.visibilityHandler || document.hidden) return
            startWatcher()
            this.$nextTick(() => this.scrollDown?.())
          })
        }
      }
      document.addEventListener('visibilitychange', this.visibilityHandler)
    }

    const timer = setTimeout(() => {
      this.$nextTick(() => {
        this.scrollDown()
      })
      clearTimeout(timer)
    }, 100)
  },
  beforeUnmount() {
    if (typeof document !== 'undefined' && this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler)
      this.visibilityHandler = undefined
    }
    this.stopLogWatcher?.()
    this.stopLogWatcher = undefined
  },
})
</script>

<style lang="scss">
.log-view {
  position: relative;
  padding: 0 16px;
  .titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    h1 {
      flex-shrink: 0;
      white-space: nowrap;
      margin-right: 16px;
    }
    .el-select {
      width: 120px;
      flex-shrink: 0;
      -webkit-app-region: no-drag;
    }
  }
  .log-editor {
    height: 90%;
    background: var(--color-bg-normal);
    border: 1px solid var(--color-border-default);
    padding: 10px 1px 1px 1px;
    border-radius: 8px;
  }
}
</style>

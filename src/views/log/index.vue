<template>
  <div class="log-view rightbar">
    <div class="titlebar">
      <h1>{{ $t('log.log') }}</h1>
      <el-select size="mini" v-model="selectedLogLevel" @change="updateLogLevel">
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
        v-model="logValue"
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
import { Component, Vue } from 'vue-property-decorator'
import Editor from '@/components/Editor.vue'
import { Getter, Action } from 'vuex-class'
import { readLogTail, watchLogFile } from '@/platform/logger'

@Component({
  components: {
    Editor,
  },
})
export default class Logs extends Vue {
  @Getter('currentTheme') private theme!: Theme
  @Getter('logLevel') private logLevel!: LogLevel

  @Action('SET_LOG_LEVEL') private actionSetLogLevel!: (payload: { logLevel: LogLevel }) => void

  private logValue = ''
  private selectedLogLevel: LogLevel = 'info'
  private stopLogWatcher?: () => void
  private isDestroyed = false

  get editorTheme(): 'editor-log' | 'editor-log-dark' | 'editor-log-night' {
    switch (this.theme) {
      case 'dark':
        return 'editor-log-dark'
      case 'night':
        return 'editor-log-night'
      default:
        return 'editor-log'
    }
  }

  // Loading the whole file (up to maxLogSize = 10MB) into a reactive string
  // froze the page; only the tail matters for a log viewer.
  private static readonly TAIL_BYTES = 512 * 1024

  private async loadData(): Promise<void> {
    this.selectedLogLevel = this.logLevel
    try {
      this.logValue = await readLogTail(Logs.TAIL_BYTES)
    } catch (err) {
      this.onLogReadErrorHandle(err as Error)
    }
  }

  private scrollDown() {
    const thisEditor: Editor = this.$refs.logEditor as Editor
    if (!thisEditor) return
    thisEditor.scrollToBottom()
  }

  private appendLine(msg: string): void {
    // Keep the reactive value in sync for v-model consumers, but push the text
    // into Monaco incrementally: a full `setValue` retokenized the whole tail
    // buffer on every appended line.
    this.logValue = this.logValue + msg
    const logEditor: Editor | undefined = this.$refs.logEditor as Editor | undefined
    logEditor?.appendValue(msg)
  }

  private onLogReadErrorHandle(err: Error | string): void {
    if (err) {
      this.$log.error(err.toString())
    }
  }

  private onLogReadDataHandle(chunk: string): void {
    this.appendLine(chunk)
    this.scrollDown()
  }

  private updateLogLevel(val: LogLevel) {
    const logger = this.$logRegsity()
    logger.level = this.selectedLogLevel
    this.actionSetLogLevel({
      logLevel: val,
    })
  }

  private created() {
    this.loadData()
  }

  private mounted() {
    void watchLogFile((chunk) => this.onLogReadDataHandle(chunk))
      .then((stop) => {
        if (this.isDestroyed) {
          stop()
        } else {
          this.stopLogWatcher = stop
        }
      })
      .catch((err) => this.onLogReadErrorHandle(err as Error))

    const timer = setTimeout(() => {
      this.$nextTick(() => {
        this.scrollDown()
      })
      clearTimeout(timer)
    }, 100)
  }

  private beforeDestroy() {
    this.isDestroyed = true
    this.stopLogWatcher?.()
  }
}
</script>

<style lang="scss">
.log-view {
  position: relative;
  padding: 0 16px;
  .titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    .el-select {
      -webkit-app-region: no-drag;
      --app-region: no-drag;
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

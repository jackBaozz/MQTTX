<template>
  <div :id="`monaco-${id}`" class="editor-view"></div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Model, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import throttle from 'lodash/debounce'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api'
import EditorDark from '@/assets/scss/theme/editor-dark.json'
import EditorNight from '@/assets/scss/theme/editor-night.json'
import LogEditor from '@/assets/scss/theme/custom/log-editor.json'
import LogEditorDark from '@/assets/scss/theme/custom/log-editor-dark.json'
import LogEditorNight from '@/assets/scss/theme/custom/log-editor-night.json'
import LogEditorRules from '@/assets/scss/theme/custom/log-editor-rules.json'

// Module-level guards: theme definition and the log language only need to run
// once per process, not once per Editor mount. Log themes are tracked separately
// so mounting a non-log editor first does not prevent them from registering later.
let baseThemesDefined = false
let logThemesDefined = false
let logLanguageRegistered = false

@Component
export default class Editor extends Vue {
  private throttledEditorLayout = throttle(() => this.editorLayout(), 200)

  @Prop({ required: true }) public id!: string
  @Prop({ required: true }) public lang!: string
  @Prop({ default: 12 }) public fontSize!: number
  @Prop({ default: 'off' }) public lineNumbers!: 'off' | 'on'
  @Prop({ default: 1 }) public lineNumbersMinChars!: number
  @Prop({ default: 'none' }) public renderHighlight!: 'none' | 'line'
  @Prop({ default: 'auto' }) public scrollbarStatus: 'auto' | 'visible' | 'hidden' | undefined
  @Prop({ default: false }) public useShadows!: boolean
  @Prop({ default: false }) public disabled!: boolean
  @Prop({ default: undefined }) public editorTheme!: Theme
  @Prop({ default: false }) public isCustomerLang!: boolean
  @Prop({ default: 'off' }) public wordWrap!: 'off' | 'on'
  @Prop({ default: undefined }) public lineHeight!: number
  @Prop({ default: 'single' }) public mode!: 'single' | 'diff'
  @Prop({ default: '' }) public previousValue!: string
  @Model('change', { type: String }) private readonly value!: string

  @Getter('currentTheme') private theme!: Theme
  @Getter('showConnectionList') private showConnectionList!: boolean
  @Getter('lowGraphicsMode') private lowGraphicsMode!: boolean

  private editor: monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor | null = null
  // The value last emitted from within the editor. `@Watch('value')` short-circuits
  // on it, avoiding a second full-text `getValue()` copy per keystroke.
  private lastEmittedValue: string | undefined
  private isAppending = false
  private contextmenuAdded = false

  @Watch('value')
  private handleValueChanged(val: string) {
    if (val === this.lastEmittedValue) {
      // Echo of our own emit: the model already holds this exact text.
      this.lastEmittedValue = undefined
      return
    }
    if (this.editor) {
      if (this.mode === 'single') {
        const singleEditor = this.editor as monaco.editor.IStandaloneCodeEditor
        if (val !== singleEditor.getValue()) {
          singleEditor.setValue(val)
        }
      } else {
        const diffEditor = this.editor as monaco.editor.IStandaloneDiffEditor
        const modifiedModel = diffEditor.getModifiedEditor().getModel()
        if (modifiedModel && val !== modifiedModel.getValue()) {
          modifiedModel.setValue(val)
        }
      }
    }
  }

  @Watch('previousValue')
  private handlePreviousValueChanged(val: string) {
    if (this.mode === 'diff') {
      if (this.editor) {
        const diffEditor = this.editor as monaco.editor.IStandaloneDiffEditor
        const originalModel = diffEditor.getOriginalEditor().getModel()
        if (originalModel && val !== originalModel.getValue()) {
          originalModel.setValue(val)
        }
      }
    }
  }

  @Watch('theme')
  private handleThemeChanged(val: Theme) {
    this.editor?.updateOptions({
      theme: this.editorTheme || this.getTheme(),
    })
  }

  @Watch('lang')
  private handleLangChanged(val: string) {
    if (!this.editor) return
    if (this.mode === 'diff') {
      const diffEditor = this.editor as monaco.editor.IStandaloneDiffEditor
      const originalModel = diffEditor.getOriginalEditor().getModel()
      const modifiedModel = diffEditor.getModifiedEditor().getModel()
      if (originalModel) monaco.editor.setModelLanguage(originalModel, val)
      if (modifiedModel) monaco.editor.setModelLanguage(modifiedModel, val)
    } else {
      const model = (this.editor as monaco.editor.IStandaloneCodeEditor).getModel()
      if (model) monaco.editor.setModelLanguage(model, val)
    }
    // The json contextmenu action only applies to the json language.
    this.addContextmenuItem()
  }

  @Watch('disabled')
  private handleDisabledChanged(val: boolean) {
    if (!this.editor) return
    if (this.mode === 'diff') {
      ;(this.editor as monaco.editor.IStandaloneDiffEditor).getModifiedEditor().updateOptions({ readOnly: val })
    } else {
      this.editor.updateOptions({ readOnly: val })
    }
  }

  @Watch('showConnectionList')
  private handleShowConnectionListChanged(val: boolean) {
    this.throttledEditorLayout()
  }

  // init and register customer editor style
  private initCustomerLanguages() {
    this.registerLog()
  }

  // register log style editor (once per module: every mount used to re-register)
  private registerLog() {
    if (logLanguageRegistered) return
    logLanguageRegistered = true
    monaco.languages.register({ id: 'logLanguage' })
    // set tokens for the logLanguage
    monaco.languages.setMonarchTokensProvider('logLanguage', {
      tokenizer: {
        root: [
          [/\[TRACE\]/i, 'custom-trace'],
          [/\[DEBUG\]/i, 'custom-debug'],
          [/\[INFO\]/i, 'custom-info'],
          [/\[WARN\]/i, 'custom-warn'],
          [/\[ERROR\]/i, 'custom-error'],
          [/\[FATAL\]/i, 'custom-fatal'],
          [/\[[0-9]{4}-[0-9]{2}-[0-9]{2} [a-zA-Z.0-9:]+\]/i, 'custom-date'],
        ],
      },
    })
  }

  public scrollToBottom() {
    if (!this.editor) {
      return
    }
    if (this.mode === 'single') {
      const singleEditor = this.editor as monaco.editor.IStandaloneCodeEditor
      const model = singleEditor.getModel()
      if (model) {
        const maxLine = model.getLineCount() || 0
        singleEditor.revealLine(maxLine)
      }
    } else {
      const diffEditor = this.editor as monaco.editor.IStandaloneDiffEditor
      const modifiedModel = diffEditor.getModifiedEditor().getModel()
      if (modifiedModel) {
        const maxLine = modifiedModel.getLineCount() || 0
        diffEditor.getModifiedEditor().revealLine(maxLine)
      }
    }
  }

  private getScrollbarOptions() {
    return {
      horizontal: this.scrollbarStatus,
      horizontalScrollbarSize: 8,
      vertical: this.scrollbarStatus,
      verticalScrollbarSize: 8,
      alwaysConsumeMouseWheel: false,
      useShadows: this.lowGraphicsMode ? false : this.useShadows,
    }
  }

  /**
   * Options that depend on the rendering mode. Under software rendering / remote
   * desktops, smooth scrolling renders dozens of interpolated frames per wheel
   * tick, the scrollbar shadow and a blinking caret force repaints even when idle,
   * and occurrence highlighting re-decorates on every keystroke.
   * Always returns the full set (not just the changed subset) so toggling the
   * mode off restores the defaults.
   */
  get modeOptions(): monaco.editor.IStandaloneEditorConstructionOptions {
    const low = this.lowGraphicsMode
    // Outside low-graphics mode Monaco's own defaults apply for the caret,
    // whitespace and occurrence highlighting: only spell them out when reducing.
    return low
      ? {
          smoothScrolling: false,
          cursorBlinking: 'solid',
          // Booleans in Monaco 0.25 (the string unions arrived in later versions).
          cursorSmoothCaretAnimation: false,
          renderWhitespace: 'none',
          occurrencesHighlight: false,
          scrollbar: this.getScrollbarOptions(),
        }
      : {
          smoothScrolling: true,
          cursorBlinking: 'blink',
          scrollbar: this.getScrollbarOptions(),
        }
  }

  @Watch('lowGraphicsMode')
  private handleLowGraphicsChanged() {
    // `updateOptions` merges, so switching back must spell out the defaults again
    // instead of omitting the keys (otherwise occurrences would stay unhighlighted).
    const options = this.lowGraphicsMode
      ? this.modeOptions
      : { ...this.modeOptions, cursorSmoothCaretAnimation: false, occurrencesHighlight: true }
    if (this.mode === 'diff') {
      ;(this.editor as monaco.editor.IStandaloneDiffEditor | null)?.updateOptions(options)
    } else {
      ;(this.editor as monaco.editor.IStandaloneCodeEditor | null)?.updateOptions(options)
    }
  }

  private getBaseOptions() {
    return {
      readOnly: this.disabled,
      wordWrap: this.wordWrap,
      theme: this.editorTheme || this.getTheme(),
      fontSize: this.fontSize,
      lineHeight: this.lineHeight,
      lineNumbers: this.lineNumbers,
      lineNumbersMinChars: this.lineNumbersMinChars,
      renderLineHighlight: this.renderHighlight,
      minimap: {
        enabled: false,
      },
      lightbulb: {
        enabled: false,
      },
      ...this.modeOptions,
    }
  }

  public initEditor(): void | boolean {
    // if customer editorTheme is not empty, then init the editor theme
    if (this.isCustomerLang) {
      this.initCustomerLanguages()
    }
    const id = document.getElementById(`monaco-${this.id}`)
    if (!id) {
      return false
    }
    switch (this.mode) {
      case 'diff':
        this.createDiffEditor(id)
        break
      default:
        this.createSingleEditor(id)
        break
    }
  }
  private createSingleEditor(id: HTMLElement) {
    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      ...this.getBaseOptions(),
      value: this.value,
      language: this.lang,
      scrollBeyondLastLine: false,
      matchBrackets: 'near',
      folding: false,
      lightbulb: { enabled: false },
    }
    this.editor = monaco.editor.create(id, options)
    // event changed
    this.editor.onDidChangeModelContent((event) => {
      if (this.isAppending) return
      if (this.editor) {
        const value = (this.editor as monaco.editor.IStandaloneCodeEditor).getValue()
        if (value !== this.value) {
          this.lastEmittedValue = value
          this.$emit('input', value, event)
          this.$emit('change', value, event)
        }
      }
    })
    this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      this.$emit('enter-event', this.value)
    })
    this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KEY_S, () => {
      this.$emit('quick-save', this.value)
    })
    const model = this.editor.getModel()
    if (model) {
      model.updateOptions({ tabSize: 2 })
    }
    this.editor.onDidFocusEditorText(() => {
      this.$emit('focus')
    })
    this.editor.onDidBlurEditorText(() => {
      this.$emit('blur')
    })
    // Add contextmenu item
    this.addContextmenuItem()
  }
  private createDiffEditor(id: HTMLElement) {
    const options: monaco.editor.IDiffEditorConstructionOptions = {
      ...this.getBaseOptions(),
      originalEditable: false,
      scrollBeyondLastLine: false,
      matchBrackets: 'near',
      folding: false,
      lightbulb: { enabled: false },
    }
    this.editor = monaco.editor.createDiffEditor(id, options)
    const originalModel = monaco.editor.createModel(this.previousValue, this.lang)
    const modifiedModel = monaco.editor.createModel(this.value, this.lang)
    this.editor.setModel({
      original: originalModel,
      modified: modifiedModel,
    })
    const gutterOptions: monaco.editor.IStandaloneEditorConstructionOptions = {
      lineNumbersMinChars: Math.max(this.lineNumbersMinChars, 3),
      lineDecorationsWidth: 8,
      padding: { top: 8, bottom: 8 },
    }
    this.editor.getOriginalEditor().updateOptions(gutterOptions)
    this.editor.getModifiedEditor().updateOptions(gutterOptions)
    this.editor.getModifiedEditor().updateOptions({ readOnly: this.disabled })
    this.editor.getModifiedEditor().onDidChangeModelContent((event) => {
      if (this.isAppending) return
      if (this.editor) {
        const value = (this.editor as monaco.editor.IStandaloneDiffEditor).getModifiedEditor().getValue()
        if (value !== this.value) {
          this.lastEmittedValue = value
          this.$emit('input', value, event)
          this.$emit('change', value, event)
        }
      }
    })
  }
  public editorLayout() {
    if (this.editor) {
      this.editor.layout()
    }
  }

  /**
   * Appends text incrementally (log tailing). `setValue` would retokenize the
   * whole document on every appended line. When `maxLength` is set, older lines
   * are trimmed from the head so the Monaco model stays bounded in memory.
   */
  public appendValue(chunk: string, maxLength?: number) {
    if (!this.editor) return
    const model =
      this.mode === 'diff'
        ? (this.editor as monaco.editor.IStandaloneDiffEditor).getModifiedEditor().getModel()
        : (this.editor as monaco.editor.IStandaloneCodeEditor).getModel()
    if (!model) return
    this.isAppending = true
    try {
      const lastLine = model.getLineCount()
      const column = model.getLineMaxColumn(lastLine)
      model.applyEdits([
        {
          range: { startLineNumber: lastLine, startColumn: column, endLineNumber: lastLine, endColumn: column },
          text: chunk,
        },
      ])
      if (maxLength && maxLength > 0) {
        const totalLength = model.getValueLength()
        if (totalLength > maxLength) {
          const excess = totalLength - maxLength
          const cutPos = model.getPositionAt(excess)
          const endLine = Math.min(cutPos.lineNumber + 1, model.getLineCount())
          model.applyEdits([
            {
              range: { startLineNumber: 1, startColumn: 1, endLineNumber: endLine, endColumn: 1 },
              text: '',
            },
          ])
        }
      }
    } finally {
      this.isAppending = false
    }
  }
  private defineTheme() {
    if (!baseThemesDefined) {
      baseThemesDefined = true
      const dark = EditorDark as monaco.editor.IStandaloneThemeData
      const night = EditorNight as monaco.editor.IStandaloneThemeData
      monaco.editor.defineTheme('editor-dark', dark)
      monaco.editor.defineTheme('editor-night', night)
    }
    if (this.isCustomerLang && !logThemesDefined) {
      logThemesDefined = true
      // log theme
      const log = { ...LogEditor, ...LogEditorRules } as monaco.editor.IStandaloneThemeData
      const logDark = { ...LogEditorDark, ...LogEditorRules } as monaco.editor.IStandaloneThemeData
      const logNight = { ...LogEditorNight, ...LogEditorRules } as monaco.editor.IStandaloneThemeData
      monaco.editor.defineTheme('editor-log', log)
      monaco.editor.defineTheme('editor-log-dark', logDark)
      monaco.editor.defineTheme('editor-log-night', logNight)
    }
  }
  private addContextmenuItem() {
    // addAction registers a permanent action on the editor instance; adding it
    // twice (e.g. after a language switch to json) would duplicate the menu entry.
    if (this.lang !== 'json' || !this.editor || this.contextmenuAdded) return
    this.contextmenuAdded = true
    this.editor.addAction({
      id: 'beautifyFormat',
      label: 'Beautify format',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KEY_B],
      contextMenuGroupId: '9_cutcopypaste',
      run: () => {
        this.$emit('format')
      },
    })
  }
  private getTheme(): string {
    switch (this.theme) {
      case 'dark':
        return 'editor-dark'
      case 'night':
        return 'editor-night'
      default:
        return 'vs'
    }
  }

  private mounted() {
    this.initEditor()
    window.addEventListener('resize', this.throttledEditorLayout)
  }

  private created() {
    this.defineTheme()
  }

  public destroyEditor() {
    if (this.editor) {
      if (this.mode === 'diff') {
        const diffEditor = this.editor as monaco.editor.IStandaloneDiffEditor
        const originalModel = diffEditor.getOriginalEditor().getModel()
        const modifiedModel = diffEditor.getModifiedEditor().getModel()
        if (originalModel) {
          originalModel.dispose()
        }
        if (modifiedModel) {
          modifiedModel.dispose()
        }
      } else {
        const singleEditor = this.editor as monaco.editor.IStandaloneCodeEditor
        const model = singleEditor.getModel()
        if (model) {
          model.dispose()
        }
      }
      this.editor.dispose()
      this.editor = null
      this.contextmenuAdded = false
    }
  }

  private beforeDestroy() {
    this.destroyEditor()
    this.throttledEditorLayout.cancel()
    window.removeEventListener('resize', this.throttledEditorLayout)
  }
}
</script>

<style lang="scss">
.editor-view {
  height: 100%;
  width: 100%;
  position: relative;
}
.decorationsOverviewRuler {
  display: none;
}
</style>

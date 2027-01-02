<template>
  <div :id="`monaco-${id}`" class="editor-view"></div>
</template>

<script lang="ts">
import { defineComponent, markRaw, PropType } from 'vue'
import { mapGetters } from 'vuex'
import throttle from 'lodash/debounce'
import monaco, { ensureMonacoLanguage } from '@/utils/monaco'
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

export default defineComponent({
  name: 'Editor',
  props: {
    id: {
      type: String,
      required: true,
    },
    lang: {
      type: String,
      required: true,
    },
    fontSize: {
      type: Number,
      default: 12,
    },
    lineNumbers: {
      type: String as PropType<'off' | 'on'>,
      default: 'off',
    },
    lineNumbersMinChars: {
      type: Number,
      default: 1,
    },
    renderHighlight: {
      type: String as PropType<'none' | 'line'>,
      default: 'none',
    },
    scrollbarStatus: {
      type: String as PropType<'auto' | 'visible' | 'hidden' | undefined>,
      default: 'auto',
    },
    useShadows: {
      type: Boolean,
      default: false,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    editorTheme: {
      type: String as PropType<Theme | 'editor-log' | 'editor-log-dark' | 'editor-log-night' | undefined>,
      default: undefined,
    },
    isCustomerLang: {
      type: Boolean,
      default: false,
    },
    wordWrap: {
      type: String as PropType<'off' | 'on'>,
      default: 'off',
    },
    lineHeight: {
      type: Number,
      default: undefined,
    },
    mode: {
      type: String as PropType<'single' | 'diff'>,
      default: 'single',
    },
    previousValue: {
      type: String,
      default: '',
    },
    modelValue: {
      type: String,
      default: '',
    },
  },
  emits: ['update:modelValue', 'input', 'change', 'enter-event', 'quick-save', 'focus', 'blur', 'format'],
  data() {
    return {
      throttledEditorLayout: null as unknown as ReturnType<typeof throttle>,
      editor: null as monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor | null,
      // The value last emitted from within the editor. `watch.modelValue` short-circuits
      // on it, avoiding a second full-text `getValue()` copy per keystroke.
      lastEmittedValue: undefined as string | undefined,
      isAppending: false,
      contextmenuAdded: false,
      isUnmounted: false,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      showConnectionList: 'showConnectionList',
      lowGraphicsMode: 'lowGraphicsMode',
    }),
    /**
     * Options that depend on the rendering mode. Under software rendering / remote
     * desktops, smooth scrolling renders dozens of interpolated frames per wheel
     * tick, the scrollbar shadow and a blinking caret force repaints even when idle,
     * and occurrence highlighting re-decorates on every keystroke.
     * Always returns the full set (not just the changed subset) so toggling the
     * mode off restores the defaults.
     */
    modeOptions(): monaco.editor.IStandaloneEditorConstructionOptions {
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
    },
  },
  watch: {
    modelValue(val: string) {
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
    },
    previousValue(val: string) {
      if (this.mode === 'diff') {
        if (this.editor) {
          const diffEditor = this.editor as monaco.editor.IStandaloneDiffEditor
          const originalModel = diffEditor.getOriginalEditor().getModel()
          if (originalModel && val !== originalModel.getValue()) {
            originalModel.setValue(val)
          }
        }
      }
    },
    theme() {
      this.editor?.updateOptions({
        theme: this.editorTheme || this.getTheme(),
      })
    },
    lang(val: string) {
      if (!this.editor) return
      if (val === 'javascript' || val === 'typescript') {
        void ensureMonacoLanguage(val)
          .then(() => {
            if (!this.editor || this.isUnmounted || this.lang !== val) return
            this.applyEditorLanguage(val)
            this.addContextmenuItem()
          })
          .catch(() => {
            if (!this.editor || this.isUnmounted || this.lang !== val) return
            this.applyEditorLanguage(val)
          })
        return
      }
      this.applyEditorLanguage(val)
      // The json contextmenu action only applies to the json language.
      this.addContextmenuItem()
    },
    disabled(val: boolean) {
      if (!this.editor) return
      if (this.mode === 'diff') {
        ;(this.editor as monaco.editor.IStandaloneDiffEditor).getModifiedEditor().updateOptions({ readOnly: val })
      } else {
        this.editor.updateOptions({ readOnly: val })
      }
    },
    showConnectionList() {
      this.throttledEditorLayout()
    },
    lowGraphicsMode() {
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
    },
  },
  created() {
    this.throttledEditorLayout = throttle(() => this.editorLayout(), 200)
    this.defineTheme()
  },
  mounted() {
    this.initEditor()
    window.addEventListener('resize', this.throttledEditorLayout)
  },
  beforeUnmount() {
    this.isUnmounted = true
    this.destroyEditor()
    this.throttledEditorLayout.cancel()
    window.removeEventListener('resize', this.throttledEditorLayout)
  },
  methods: {
    // init and register customer editor style
    initCustomerLanguages() {
      this.registerLog()
    },
    // register log style editor (once per module: every mount used to re-register)
    registerLog() {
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
    },
    scrollToBottom() {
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
    },
    getScrollbarOptions() {
      return {
        horizontal: this.scrollbarStatus,
        horizontalScrollbarSize: 8,
        vertical: this.scrollbarStatus,
        verticalScrollbarSize: 8,
        alwaysConsumeMouseWheel: false,
        useShadows: this.lowGraphicsMode ? false : this.useShadows,
      }
    },
    getBaseOptions() {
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
    },
    applyEditorLanguage(val: string) {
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
    },
    initEditor(): void | boolean {
      const lang = this.lang
      if (lang === 'javascript' || lang === 'typescript') {
        void ensureMonacoLanguage(lang)
          .then(() => {
            if (this.isUnmounted || this.editor) return
            if (this.lang !== lang) {
              this.initEditor()
              return
            }
            this.createEditorInstance()
          })
          .catch(() => {
            if (!this.isUnmounted && !this.editor) {
              this.createEditorInstance()
            }
          })
        return
      }
      return this.createEditorInstance()
    },
    createEditorInstance(): void | boolean {
      if (this.isUnmounted || this.editor) {
        return false
      }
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
    },
    createSingleEditor(id: HTMLElement) {
      const options: monaco.editor.IStandaloneEditorConstructionOptions = {
        ...this.getBaseOptions(),
        value: this.modelValue,
        language: this.lang,
        scrollBeyondLastLine: false,
        matchBrackets: 'near',
        folding: false,
        lightbulb: { enabled: false },
      }
      this.editor = markRaw(monaco.editor.create(id, options))
      // event changed
      this.editor.onDidChangeModelContent((event) => {
        if (this.isAppending) return
        if (this.editor) {
          const value = (this.editor as monaco.editor.IStandaloneCodeEditor).getValue()
          if (value !== this.modelValue) {
            this.lastEmittedValue = value
            this.$emit('update:modelValue', value)
            this.$emit('input', value, event)
            this.$emit('change', value, event)
          }
        }
      })
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
        this.$emit('enter-event', this.modelValue)
      })
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KEY_S, () => {
        this.$emit('quick-save', this.modelValue)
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
    },
    createDiffEditor(id: HTMLElement) {
      const options: monaco.editor.IDiffEditorConstructionOptions = {
        ...this.getBaseOptions(),
        originalEditable: false,
        scrollBeyondLastLine: false,
        matchBrackets: 'near',
        folding: false,
        lightbulb: { enabled: false },
      }
      this.editor = markRaw(monaco.editor.createDiffEditor(id, options))
      const originalModel = monaco.editor.createModel(this.previousValue, this.lang)
      const modifiedModel = monaco.editor.createModel(this.modelValue, this.lang)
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
          if (value !== this.modelValue) {
            this.lastEmittedValue = value
            this.$emit('update:modelValue', value)
            this.$emit('input', value, event)
            this.$emit('change', value, event)
          }
        }
      })
    },
    editorLayout() {
      if (this.editor) {
        this.editor.layout()
      }
    },
    /**
     * Appends text incrementally (log tailing). `setValue` would retokenize the
     * whole document on every appended line. When `maxLength` is set, older lines
     * are trimmed from the head so the Monaco model stays bounded in memory.
     */
    appendValue(chunk: string, maxLength?: number) {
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
    },
    defineTheme() {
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
    },
    addContextmenuItem() {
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
    },
    getTheme(): string {
      switch (this.theme) {
        case 'dark':
          return 'editor-dark'
        case 'night':
          return 'editor-night'
        default:
          return 'vs'
      }
    },
    destroyEditor() {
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
    },
  },
})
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

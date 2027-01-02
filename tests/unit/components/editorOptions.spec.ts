import '../mocks/browserStorage'
import { expect } from 'chai'
import Editor from '@/components/Editor.vue'
import monaco, { ensureMonacoLanguage } from '@/utils/monaco'

const options = Editor as any

const createContext = (overrides: Record<string, any> = {}) => {
  const ctx: any = {
    disabled: false,
    wordWrap: 'off',
    editorTheme: undefined,
    theme: 'light',
    fontSize: 12,
    lineHeight: undefined,
    lineNumbers: 'off',
    lineNumbersMinChars: 1,
    renderHighlight: 'none',
    scrollbarStatus: 'auto',
    useShadows: true,
    lowGraphicsMode: false,
    mode: 'single',
    editor: null,
    contextmenuAdded: true,
    getTheme: options.methods.getTheme,
    getScrollbarOptions: options.methods.getScrollbarOptions,
    getBaseOptions: options.methods.getBaseOptions,
    ...overrides,
  }
  Object.defineProperty(ctx, 'modeOptions', {
    get: () => options.computed.modeOptions.call(ctx),
  })
  return ctx
}

describe('Editor scrollbar and low-graphics options', () => {
  it('preserves alwaysConsumeMouseWheel=false and scrollbar sizes in normal mode', () => {
    const ctx = createContext({ lowGraphicsMode: false, useShadows: true, scrollbarStatus: 'auto' })
    const base = ctx.getBaseOptions()
    expect(base.scrollbar).to.deep.equal({
      horizontal: 'auto',
      horizontalScrollbarSize: 8,
      vertical: 'auto',
      verticalScrollbarSize: 8,
      alwaysConsumeMouseWheel: false,
      useShadows: true,
    })
    expect(base.smoothScrolling).to.equal(true)
    expect(base.cursorBlinking).to.equal('blink')
  })

  it('preserves alwaysConsumeMouseWheel=false and scrollbar sizes in low-graphics mode', () => {
    const ctx = createContext({ lowGraphicsMode: true, useShadows: true, scrollbarStatus: 'auto' })
    const base = ctx.getBaseOptions()
    expect(base.scrollbar).to.deep.equal({
      horizontal: 'auto',
      horizontalScrollbarSize: 8,
      vertical: 'auto',
      verticalScrollbarSize: 8,
      alwaysConsumeMouseWheel: false,
      useShadows: false,
    })
    expect(base.smoothScrolling).to.equal(false)
    expect(base.cursorBlinking).to.equal('solid')
    expect(base.occurrencesHighlight).to.equal(false)
  })

  it('keeps scrollbar layout options intact when toggling low-graphics mode', () => {
    const updates: any[] = []
    const ctx = createContext({
      lowGraphicsMode: true,
      useShadows: true,
      editor: { updateOptions: (opts: any) => updates.push(opts) },
    })
    options.watch.lowGraphicsMode.call(ctx)
    ctx.lowGraphicsMode = false
    options.watch.lowGraphicsMode.call(ctx)

    expect(updates).to.have.length(2)
    expect(updates[0].scrollbar.alwaysConsumeMouseWheel).to.equal(false)
    expect(updates[0].scrollbar.verticalScrollbarSize).to.equal(8)
    expect(updates[0].scrollbar.useShadows).to.equal(false)
    expect(updates[1].scrollbar.alwaysConsumeMouseWheel).to.equal(false)
    expect(updates[1].scrollbar.verticalScrollbarSize).to.equal(8)
    expect(updates[1].scrollbar.useShadows).to.equal(true)
    expect(updates[1].occurrencesHighlight).to.equal(true)
  })

  it('resets contextmenuAdded on destroyEditor and cancels throttledEditorLayout on beforeUnmount', () => {
    let modelDisposed = false
    let editorDisposed = false
    let layoutCancelled = false
    const ctx = createContext({
      contextmenuAdded: true,
      editor: {
        getModel: () => ({ dispose: () => (modelDisposed = true) }),
        dispose: () => (editorDisposed = true),
      },
      destroyEditor: options.methods.destroyEditor,
      throttledEditorLayout: Object.assign(() => undefined, {
        cancel: () => (layoutCancelled = true),
      }),
    })
    const beforeUnmount = options.beforeUnmount as (() => void) | Array<() => void>
    const beforeUnmountHooks = Array.isArray(beforeUnmount) ? beforeUnmount : [beforeUnmount]
    beforeUnmountHooks.forEach((hook) => hook.call(ctx))

    expect(modelDisposed).to.equal(true)
    expect(editorDisposed).to.equal(true)
    expect(ctx.editor).to.equal(null)
    expect(ctx.contextmenuAdded).to.equal(false)
    expect(layoutCancelled).to.equal(true)
  })

  it('suppresses model-change emits during appendValue and trims excess lines from the head', () => {
    let text = 'line-1\nline-2\nline-3\n'
    let emitted = 0
    const model = {
      getLineCount: () => text.split('\n').length,
      getLineMaxColumn: (lineNumber: number) => (text.split('\n')[lineNumber - 1]?.length ?? 0) + 1,
      getValueLength: () => text.length,
      getPositionAt: (offset: number) => {
        const before = text.slice(0, offset)
        const parts = before.split('\n')
        return { lineNumber: parts.length, column: parts[parts.length - 1].length + 1 }
      },
      applyEdits: (edits: Array<{ range: any; text: string }>) => {
        for (const edit of edits) {
          const { startLineNumber, startColumn, endLineNumber, endColumn } = edit.range
          const lines = text.split('\n')
          const toOffset = (line: number, col: number) =>
            lines.slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0) + (col - 1)
          const start = toOffset(startLineNumber, startColumn)
          const end = toOffset(endLineNumber, endColumn)
          text = text.slice(0, start) + edit.text + text.slice(end)
        }
        // Mirror Monaco firing onDidChangeModelContent synchronously during applyEdits.
        if (!ctx.isAppending) emitted++
      },
    }
    const ctx = createContext({
      isAppending: false,
      editor: { getModel: () => model },
    })

    options.methods.appendValue.call(ctx, 'line-4\n', 20)
    expect(emitted).to.equal(0)
    expect(ctx.isAppending).to.equal(false)
    expect(text).to.equal('line-3\nline-4\n')
  })

  it('registers javascript and typescript languages lazily via ensureMonacoLanguage', async () => {
    await ensureMonacoLanguage('javascript')
    const ids = monaco.languages.getLanguages().map((lang) => lang.id)
    expect(ids).to.include('javascript')
    expect(ids).to.include('typescript')
  })
})

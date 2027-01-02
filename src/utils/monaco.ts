import * as monaco from 'monaco-editor/esm/vs/editor/editor.api'
import 'monaco-editor/esm/vs/editor/browser/controller/coreCommands'
import 'monaco-editor/esm/vs/editor/contrib/clipboard/clipboard'
import 'monaco-editor/esm/vs/editor/contrib/contextmenu/contextmenu'
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/bracketMatching'
import 'monaco-editor/esm/vs/editor/contrib/linesOperations/linesOperations'
import 'monaco-editor/esm/vs/editor/contrib/wordOperations/wordOperations'
import 'monaco-editor/esm/vs/editor/contrib/wordHighlighter/wordHighlighter'
import 'monaco-editor/esm/vs/editor/contrib/find/findController'
import 'monaco-editor/esm/vs/base/browser/ui/codicons/codiconStyles'
import 'monaco-editor/esm/vs/language/json/monaco.contribution'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'

type WorkerCtor = new () => Worker

let tsWorkerCtor: WorkerCtor | null = null
let tsLanguagePromise: Promise<void> | null = null

export const ensureMonacoLanguage = (lang: string): Promise<void> => {
  if (lang !== 'javascript' && lang !== 'typescript') {
    return Promise.resolve()
  }
  if (!tsLanguagePromise) {
    tsLanguagePromise = Promise.all([
      import('monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution'),
      import('monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution'),
      import('monaco-editor/esm/vs/language/typescript/monaco.contribution'),
      import('monaco-editor/esm/vs/editor/contrib/hover/hover'),
      import('monaco-editor/esm/vs/editor/contrib/suggest/suggestController'),
      import('monaco-editor/esm/vs/editor/contrib/parameterHints/parameterHints'),
      import('monaco-editor/esm/vs/editor/contrib/comment/comment'),
      import('monaco-editor/esm/vs/language/typescript/ts.worker?worker'),
    ])
      .then((results) => {
        tsWorkerCtor = results[results.length - 1].default
      })
      .catch((error) => {
        tsLanguagePromise = null
        throw error
      })
  }
  return tsLanguagePromise
}

const globalScope = self as typeof globalThis & {
  MonacoEnvironment?: {
    getWorker: (moduleId: string, label: string) => Worker
  }
}

if (!globalScope.MonacoEnvironment) {
  globalScope.MonacoEnvironment = {
    getWorker(_moduleId: string, label: string): Worker {
      if (label === 'json') {
        return new jsonWorker()
      }
      if ((label === 'typescript' || label === 'javascript') && tsWorkerCtor) {
        return new tsWorkerCtor()
      }
      return new editorWorker()
    },
  }
}

export default monaco
export { monaco }

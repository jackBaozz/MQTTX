// Browser-safe script evaluator replacing Node-only vm2.
// Compiled functions are keyed by source so high-frequency streams avoid
// re-parsing the same user script on every payload. Each execution still runs
// in a fresh function invocation with shadowed globals and no persistent state.
type CompiledScriptFn = (...args: unknown[]) => unknown

const compiledCache = new Map<string, CompiledScriptFn>()
const COMPILED_CACHE_MAX = 32

const SHADOWED_GLOBALS = [
  'window',
  'document',
  'globalThis',
  'self',
  'global',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'navigator',
  'location',
  'history',
  'eval',
  'Function',
  'Promise',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'queueMicrotask',
  'importScripts',
  'process',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
] as const

const SHADOWED_VALUES: undefined[] = SHADOWED_GLOBALS.map(() => undefined)

const NON_RETURN_START_RE =
  /^(?:const|let|var|function\*?|async\s+function|class|throw|if|for|while|switch|try|do|return|break|continue|debugger|with)\b/

const CONTINUATION_PREV_RE =
  /(?:[=+\-*/%,:?&|^~!([]|&&|\|\||\?\?|\b(?:return|throw|case|in|of|typeof|void|delete|new|await|yield))$/
const CONTINUATION_NEXT_RE = /^(?:[+\-*/%.,:?)}\]]|&&|\|\||\?\?|=>|\b(?:else|catch|finally)\b)/

interface StatementSpan {
  start: number
  end: number
  text: string
}

const isIdentChar = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch)

const readWord = (src: string, pos: number): string => {
  let end = pos
  while (end < src.length && isIdentChar(src[end])) end += 1
  return src.slice(pos, end)
}

const lastNonWsToken = (src: string, end: number): string => {
  let i = end - 1
  while (i >= 0 && /\s/.test(src[i])) i -= 1
  if (i < 0) return ''
  if (isIdentChar(src[i])) {
    let start = i
    while (start > 0 && isIdentChar(src[start - 1])) start -= 1
    return src.slice(start, i + 1)
  }
  const two = i >= 1 ? src.slice(i - 1, i + 1) : ''
  if (two === '&&' || two === '||' || two === '??' || two === '=>') return two
  return src[i]
}

const nextNonWsToken = (src: string, start: number): { token: string; index: number } => {
  let i = start
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i += 1
    if (src[i] === '/' && src[i + 1] === '/') {
      i += 2
      while (i < src.length && src[i] !== '\n') i += 1
      continue
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    break
  }
  if (i >= src.length) return { token: '', index: i }
  if (isIdentChar(src[i])) return { token: readWord(src, i), index: i }
  const two = src.slice(i, i + 2)
  if (two === '&&' || two === '||' || two === '??' || two === '=>') return { token: two, index: i }
  return { token: src[i], index: i }
}

const assertNoAsyncSyntax = (script: string): void => {
  let i = 0
  const braceStack: number[] = []
  let inTemplate = false
  let templateDepth = 0

  while (i < script.length) {
    const ch = script[i]
    const next = script[i + 1]

    if (inTemplate) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '`') {
        inTemplate = false
        i += 1
        continue
      }
      if (ch === '$' && next === '{') {
        braceStack.push(templateDepth)
        inTemplate = false
        i += 2
        continue
      }
      i += 1
      continue
    }

    if (ch === "'" || ch === '"') {
      const quote = ch
      i += 1
      while (i < script.length) {
        if (script[i] === '\\') {
          i += 2
          continue
        }
        if (script[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      continue
    }

    if (ch === '`') {
      inTemplate = true
      i += 1
      continue
    }

    if (ch === '/' && next === '/') {
      i += 2
      while (i < script.length && script[i] !== '\n') i += 1
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      while (i < script.length && !(script[i] === '*' && script[i + 1] === '/')) i += 1
      i += 2
      continue
    }

    if (ch === '{') {
      templateDepth += 1
      i += 1
      continue
    }

    if (ch === '}') {
      if (braceStack.length > 0 && braceStack[braceStack.length - 1] === templateDepth) {
        braceStack.pop()
        inTemplate = true
      } else if (templateDepth > 0) {
        templateDepth -= 1
      }
      i += 1
      continue
    }

    if (isIdentChar(ch) && (i === 0 || !isIdentChar(script[i - 1]))) {
      const word = readWord(script, i)
      const prevChar = i > 0 ? script[i - 1] : ''
      if (prevChar !== '.' && word === 'async') {
        const after = nextNonWsToken(script, i + word.length)
        if (after.token === 'function' || after.token === '(' || isIdentChar(after.token[0] ?? '')) {
          if (after.token === 'function') {
            throw new Error('Asynchronous scripts are not supported in the sandbox.')
          }
          if (after.token === '(') {
            let depth = 0
            let j = after.index
            while (j < script.length) {
              if (script[j] === '(') depth += 1
              else if (script[j] === ')') {
                depth -= 1
                if (depth === 0) break
              }
              j += 1
            }
            const arrow = nextNonWsToken(script, j + 1)
            if (arrow.token === '=>') {
              throw new Error('Asynchronous scripts are not supported in the sandbox.')
            }
          } else {
            const arrow = nextNonWsToken(script, after.index + after.token.length)
            if (arrow.token === '=>') {
              throw new Error('Asynchronous scripts are not supported in the sandbox.')
            }
          }
        }
      }
      if (prevChar !== '.' && word === 'await') {
        throw new Error('Asynchronous scripts are not supported in the sandbox.')
      }
      if (prevChar !== '.' && word === 'import') {
        const after = nextNonWsToken(script, i + word.length)
        if (after.token === '(') {
          throw new Error('Dynamic imports are not supported in the sandbox.')
        }
      }
      i += word.length
      continue
    }

    i += 1
  }
}

const splitTopLevelStatements = (script: string): StatementSpan[] => {
  const spans: StatementSpan[] = []
  let start = 0
  let paren = 0
  let bracket = 0
  let brace = 0
  let inTemplate = false
  const templateBraceStack: number[] = []
  let i = 0

  const pushSpan = (end: number): void => {
    const raw = script.slice(start, end)
    const trimmed = raw.trim()
    if (trimmed.length > 0) {
      const leadOffset = raw.indexOf(trimmed)
      spans.push({
        start: start + leadOffset,
        end: start + leadOffset + trimmed.length,
        text: trimmed,
      })
    }
  }

  while (i < script.length) {
    const ch = script[i]
    const next = script[i + 1]

    if (inTemplate) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '`') {
        inTemplate = false
        i += 1
        continue
      }
      if (ch === '$' && next === '{') {
        templateBraceStack.push(brace)
        inTemplate = false
        i += 2
        continue
      }
      i += 1
      continue
    }

    if (ch === "'" || ch === '"') {
      const quote = ch
      i += 1
      while (i < script.length) {
        if (script[i] === '\\') {
          i += 2
          continue
        }
        if (script[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      continue
    }

    if (ch === '`') {
      inTemplate = true
      i += 1
      continue
    }

    if (ch === '/' && next === '/') {
      i += 2
      while (i < script.length && script[i] !== '\n') i += 1
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      while (i < script.length && !(script[i] === '*' && script[i + 1] === '/')) i += 1
      i += 2
      continue
    }

    if (ch === '(') paren += 1
    else if (ch === ')' && paren > 0) paren -= 1
    else if (ch === '[') bracket += 1
    else if (ch === ']' && bracket > 0) bracket -= 1
    else if (ch === '{') brace += 1
    else if (ch === '}') {
      if (templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === brace) {
        templateBraceStack.pop()
        inTemplate = true
        i += 1
        continue
      }
      if (brace > 0) brace -= 1
    } else if (paren === 0 && bracket === 0 && brace === 0) {
      if (ch === ';') {
        pushSpan(i)
        start = i + 1
        i += 1
        continue
      }
      if (ch === '\n') {
        const prev = lastNonWsToken(script, i)
        const after = nextNonWsToken(script, i + 1)
        const hasStatementContent = script.slice(start, i).trim().length > 0
        if (
          hasStatementContent &&
          prev.length > 0 &&
          after.token.length > 0 &&
          !CONTINUATION_PREV_RE.test(prev) &&
          !CONTINUATION_NEXT_RE.test(after.token)
        ) {
          pushSpan(i)
          start = i + 1
        }
      }
    }

    i += 1
  }

  pushSpan(script.length)
  return spans
}

const stripLeadingComments = (text: string): string => {
  let i = 0
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i += 1
    if (text[i] === '/' && text[i + 1] === '/') {
      i += 2
      while (i < text.length && text[i] !== '\n') i += 1
      continue
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    break
  }
  return text.slice(i)
}

const isDeclarationOnlyStatement = (text: string): boolean => {
  const clean = stripLeadingComments(text)
  return /^(?:function\b|class\b|const\b|let\b|var\b)/.test(clean)
}

const isExpressionStatement = (text: string): boolean => {
  const clean = stripLeadingComments(text)
  if (!clean) return false
  if (clean.startsWith('{')) return false
  return !NON_RETURN_START_RE.test(clean)
}

const transformScriptBody = (script: string): string => {
  const spans = splitTopLevelStatements(script)
  if (spans.length === 0) return script

  // Find the last non-declaration statement so trailing hoisted function
  // declarations do not mask the script's completion value.
  let targetIndex = -1
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    if (!isDeclarationOnlyStatement(spans[i].text)) {
      targetIndex = i
      break
    }
  }
  if (targetIndex < 0) return script

  const target = spans[targetIndex]
  if (!isExpressionStatement(target.text)) return script

  return `${script.slice(0, target.start)}return (\n${target.text}\n);${script.slice(target.end)}`
}

const getCompiled = (script: string): CompiledScriptFn => {
  const cached = compiledCache.get(script)
  if (cached) return cached

  assertNoAsyncSyntax(script)
  const body = transformScriptBody(script)
  // eslint-disable-next-line no-new-func
  const compiled = new Function('execute', ...SHADOWED_GLOBALS, body) as CompiledScriptFn

  if (compiledCache.size >= COMPILED_CACHE_MAX) {
    compiledCache.delete(compiledCache.keys().next().value!)
  }
  compiledCache.set(script, compiled)
  return compiled
}

const formatThrownValue = (error: unknown): string => {
  try {
    return String(error)
  } catch {
    return 'Script execution failed or exceeded the time limit.'
  }
}

const executeScript = (
  script: string,
  payloadType: PayloadType,
  input: string,
  msgType: MessageType,
  index?: number,
): string => {
  const compiled = getCompiled(script)
  const execute = (callback: (value: unknown, msgType: MessageType, index?: number) => unknown): string => {
    const value = payloadType === 'JSON' ? JSON.parse(input) : input
    return String(callback(value, msgType, index))
  }

  let output: unknown
  try {
    output = compiled(execute, ...SHADOWED_VALUES)
  } catch (error) {
    throw new Error(formatThrownValue(error))
  }
  if ((typeof output === 'object' && output !== null) || typeof output === 'function') {
    throw new Error('Scripts must return a primitive value. Use execute(callback) to transform a payload.')
  }
  return String(output)
}

export default { executeScript }

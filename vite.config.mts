import { defineConfig, type Plugin } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { builtinModules, createRequire } from 'module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const rootDir = path.dirname(fileURLToPath(import.meta.url))

const isTest = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test')

const DECORATOR_RE =
  /@(Entity|Column|PrimaryGeneratedColumn|PrimaryColumn|CreateDateColumn|UpdateDateColumn|ManyToOne|OneToMany|OneToOne|ManyToMany|JoinColumn|JoinTable|Index|Unique|Check|Exclusion|BeforeInsert|AfterInsert|BeforeUpdate|AfterUpdate|BeforeRemove|AfterRemove|Service|Inject|InjectRepository)\b/

const RENDERER_EXTERNALS = [
  'electron',
  '@electron/remote',
  'electron-store',
  'mqtt',
  'log4js',
  'vm2',
  'fs-extra',
  'typeorm',
  'sqlite3',
  '@napi-rs/keyring',
  '@vscode/sudo-prompt',
  'shell-path',
  'appdata-path',
  'json-bigint',
  'crypto-js',
  'xlsx',
  'xml-js',
  'js-yaml',
  'json2csv',
  'csvtojson',
  'avsc',
  'cbor',
  'msgpackr',
  'protobufjs',
  'pbkdf2',
  'fflate',
]

const KNOWN_EXPORTS: Record<string, string[]> = {
  electron: [
    'ipcRenderer',
    'shell',
    'clipboard',
    'nativeTheme',
    'webFrame',
    'contextBridge',
    'crashReporter',
    'webUtils',
    'app',
  ],
  '@electron/remote': [
    'getGlobal',
    'app',
    'dialog',
    'BrowserWindow',
    'Menu',
    'getCurrentWindow',
    'getCurrentWebContents',
    'globalShortcut',
    'shell',
    'nativeTheme',
    'screen',
  ],
  sqlite3: ['Database', 'Statement', 'Backup', 'verbose', 'OPEN_READONLY', 'OPEN_READWRITE', 'OPEN_CREATE'],
  '@napi-rs/keyring': ['Entry', 'AsyncEntry', 'findCredentials'],
}

const VALID_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const RESERVED_WORDS = new Set([
  'default',
  'class',
  'function',
  'var',
  'let',
  'const',
  'return',
  'delete',
  'in',
  'new',
  'switch',
  'case',
  'break',
  'continue',
  'for',
  'while',
  'do',
  'if',
  'else',
  'try',
  'catch',
  'finally',
  'throw',
  'typeof',
  'void',
  'yield',
  'await',
  'async',
  'export',
  'import',
  'extends',
  'super',
  'this',
  'null',
  'true',
  'false',
  'with',
  'debugger',
  'enum',
])

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])

function isRendererExternal(id: string): boolean {
  if (NODE_BUILTINS.has(id)) return true
  return RENDERER_EXTERNALS.some((pkg) => id === pkg || id.startsWith(`${pkg}/`))
}

function getExportNames(id: string): string[] {
  if (KNOWN_EXPORTS[id]) return KNOWN_EXPORTS[id]
  try {
    const mod = require(id)
    if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) return []
    const keys = new Set<string>(Object.keys(mod))
    if (typeof mod === 'function' && mod.prototype) {
      Object.getOwnPropertyNames(mod).forEach((k) => {
        if (!['length', 'name', 'arguments', 'caller', 'prototype'].includes(k)) keys.add(k)
      })
    }
    return [...keys].filter((k) => VALID_IDENTIFIER.test(k) && !RESERVED_WORDS.has(k))
  } catch {
    return []
  }
}

function electronNodeExternalsPlugin(): Plugin {
  const PREFIX = '\0electron-external:'
  const CJS_PREFIX = '\0electron-external-cjs:'
  return {
    name: 'electron-node-externals',
    enforce: 'pre',
    resolveId(id, _importer, options) {
      if (id.startsWith(PREFIX) || id.startsWith(CJS_PREFIX)) return id
      if (isRendererExternal(id)) {
        // Return a true CommonJS wrapper for require() calls so Rolldown preserves callable/constructable exports.
        if ((options as { kind?: string } | undefined)?.kind === 'require-call') {
          return CJS_PREFIX + id
        }
        return PREFIX + id
      }
      return null
    },
    load(id) {
      if (id.startsWith(CJS_PREFIX)) {
        const pkgId = id.slice(CJS_PREFIX.length)
        return `module.exports = (typeof require === 'function' ? require : globalThis.require)(${JSON.stringify(
          pkgId,
        )})`
      }
      if (!id.startsWith(PREFIX)) return null
      const pkgId = id.slice(PREFIX.length)
      const exportNames = getExportNames(pkgId)
      const lines = [
        `const _req = typeof require === 'function' ? require : globalThis.require`,
        `const _mod = _req(${JSON.stringify(pkgId)})`,
        `const _default = _mod && _mod.__esModule && 'default' in _mod ? _mod.default : _mod`,
        `export default _default`,
        ...exportNames.map((name) => `export const ${name} = _mod && _mod[${JSON.stringify(name)}]`),
      ]
      return lines.join('\n')
    },
  }
}

function rawTextPlugin(): Plugin {
  const skillsDir = path.resolve(rootDir, 'skills') + path.sep
  return {
    name: 'raw-text-and-skills-md',
    enforce: 'pre',
    async load(id) {
      if (id.includes('?') || id.startsWith('\0')) return null
      const normalized = path.normalize(id)
      if (normalized.endsWith('.txt') || (normalized.endsWith('.md') && normalized.startsWith(skillsDir))) {
        const text = await fs.promises.readFile(normalized, 'utf8')
        return `export default ${JSON.stringify(text)}`
      }
      return null
    },
  }
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}

function inlineUrlLoaderPlugin(): Plugin {
  const requirePattern = /require\((['"])!!url-loader\?limit=true!([^'"]+)\1\)/g
  return {
    name: 'inline-url-loader',
    enforce: 'pre',
    transform(code, id) {
      if (id.startsWith('\0') || id.includes('node_modules') || !code.includes('!!url-loader?limit=true!')) {
        return null
      }
      const dir = path.dirname(id)
      const rewritten = code.replace(requirePattern, (_match, _quote, relPath) => {
        const assetPath = path.resolve(dir, relPath)
        const buf = fs.readFileSync(assetPath)
        const ext = path.extname(assetPath).toLowerCase()
        const mime = MIME_BY_EXT[ext] || 'application/octet-stream'
        return JSON.stringify(`data:${mime};base64,${buf.toString('base64')}`)
      })
      return { code: rewritten, map: null }
    },
  }
}

function emitDecoratorMetadataPlugin(): Plugin {
  return {
    name: 'emit-decorator-metadata',
    enforce: 'pre',
    transform(code, id) {
      if (id.startsWith('\0') || id.includes('?') || id.includes('node_modules')) return null
      if (!id.endsWith('.ts') || !DECORATOR_RE.test(code)) return null
      const result = ts.transpileModule(code, {
        fileName: id,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2020,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          esModuleInterop: true,
          sourceMap: true,
        },
      })
      return {
        code: result.outputText,
        map: result.sourceMapText ? JSON.parse(result.sourceMapText) : null,
      }
    },
  }
}

function rendererUseServicesPlugin(): Plugin {
  const replacement = path.resolve(rootDir, 'src/database/useRendererServices.ts')
  const useServicesPattern = /[/\\]database[/\\]useServices(\.ts)?$/
  return {
    name: 'renderer-use-services',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || source === replacement) return null
      if (source.endsWith('database/useServices') || source.endsWith('database/useServices.ts')) {
        return replacement
      }
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved && useServicesPattern.test(resolved.id)) {
        return replacement
      }
      return null
    },
  }
}

const commonAliases = [
  {
    find: /^markdown-it-katex$/,
    replacement: path.resolve(rootDir, 'src/utils/markdownItNoop.js'),
  },
  {
    find: /^~@\//,
    replacement: `${path.resolve(rootDir, 'src')}/`,
  },
  {
    find: /^@\//,
    replacement: `${path.resolve(rootDir, 'src')}/`,
  },
]

const testAliases = [
  {
    find: /^@\/store$/,
    replacement: path.resolve(rootDir, 'tests/unit/mocks/store.js'),
  },
  {
    find: /^electron$/,
    replacement: path.resolve(rootDir, 'tests/unit/mocks/electron.js'),
  },
  {
    find: /^@electron\/remote$/,
    replacement: path.resolve(rootDir, 'tests/unit/mocks/electron.js'),
  },
  {
    find: /^electron-store$/,
    replacement: path.resolve(rootDir, 'tests/unit/mocks/electron-store.js'),
  },
  {
    find: /^bignumber\.js$/,
    replacement: path.resolve(rootDir, 'node_modules/bignumber.js/bignumber.js'),
  },
]

const optimizeDepsExclude = [
  ...RENDERER_EXTERNALS,
  ...NODE_BUILTINS,
  '@modelcontextprotocol/sdk',
  '@ai-sdk/alibaba',
  '@ai-sdk/anthropic',
  '@ai-sdk/azure',
  '@ai-sdk/cerebras',
  '@ai-sdk/cohere',
  '@ai-sdk/deepinfra',
  '@ai-sdk/deepseek',
  '@ai-sdk/fireworks',
  '@ai-sdk/gateway',
  '@ai-sdk/google',
  '@ai-sdk/groq',
  '@ai-sdk/minimax',
  '@ai-sdk/mistral',
  '@ai-sdk/moonshotai',
  '@ai-sdk/openai',
  '@ai-sdk/perplexity',
  '@ai-sdk/provider',
  '@ai-sdk/togetherai',
  '@ai-sdk/xai',
  '@ai-sdk/zai',
]

export default defineConfig({
  base: './',
  plugins: [
    ...(isTest ? [] : [electronNodeExternalsPlugin(), rendererUseServicesPlugin()]),
    emitDecoratorMetadataPlugin(),
    inlineUrlLoaderPlugin(),
    rawTextPlugin(),
    vue(),
  ],
  resolve: {
    alias: [...(isTest ? testAliases : []), ...commonAliases],
  },
  define: {
    'process.env.BASE_URL': JSON.stringify('./'),
    'process.env.VUE_APP_SQL_DEBUG': JSON.stringify(process.env.VUE_APP_SQL_DEBUG || ''),
  },
  css: {
    preprocessorOptions: {
      scss: {
        api: 'modern-compiler',
        silenceDeprecations: ['legacy-js-api', 'import', 'global-builtin', 'color-functions'],
      },
    },
  },
  optimizeDeps: {
    exclude: optimizeDepsExclude,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2020',
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      // Keep dynamic require() for AI SDK providers intact for Electron Node runtime
      external: [],
      onwarn(warning, defaultHandler) {
        const source = warning.id || warning.loc?.file || warning.message || ''
        if (warning.code === 'COMMONJS_VARIABLE_IN_ESM' && source.includes('monaco-editor')) {
          return
        }
        defaultHandler(warning)
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    testTimeout: 15000,
    hookTimeout: 15000,
    setupFiles: ['tests/unit/setup.ts'],
    include: ['tests/unit/**/*.spec.{ts,js}'],
    exclude: ['tests/unit/electron.spec.js', 'node_modules/**'],
    server: {
      deps: {
        inline: ['element-plus', 'prismjs'],
      },
    },
  },
})

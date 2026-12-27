import * as esbuild from 'esbuild'
import * as fs from 'fs'
import * as path from 'path'
import { builtinModules } from 'module'
import { createRequire } from 'module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const rootDir = path.resolve(import.meta.dirname, '..')
const pkg = require(path.join(rootDir, 'package.json'))

const args = process.argv.slice(2)
const isDev = args.includes('--dev')
const isWatch = args.includes('--watch')

const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])
const pkgDeps = Object.keys(pkg.dependencies || {})

function isExternalModule(id) {
  if (id.startsWith('.') || id.startsWith('/') || id.startsWith('@/')) return false
  if (nodeBuiltins.has(id)) return true
  if (id === 'electron' || id.startsWith('electron/')) return true
  for (const dep of pkgDeps) {
    if (id === dep || id.startsWith(`${dep}/`)) return true
  }
  return false
}

const externalDependenciesPlugin = {
  name: 'external-dependencies',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith('!!url-loader') || args.path.startsWith('@/')) return null
      if (isExternalModule(args.path)) {
        return { path: args.path, external: true }
      }
      return null
    })
  },
}

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}

const inlineUrlLoaderPlugin = {
  name: 'inline-url-loader',
  setup(build) {
    const prefix = /^!!url-loader\?limit=true!/
    build.onResolve({ filter: prefix }, (args) => {
      const target = args.path.replace(prefix, '')
      return {
        path: path.resolve(args.resolveDir, target),
        namespace: 'inline-url-loader',
      }
    })
    build.onLoad({ filter: /.*/, namespace: 'inline-url-loader' }, async (args) => {
      const data = await fs.promises.readFile(args.path)
      const ext = path.extname(args.path).toLowerCase()
      const mime = MIME_BY_EXT[ext] || 'application/octet-stream'
      const dataUri = `data:${mime};base64,${data.toString('base64')}`
      return {
        contents: `module.exports = ${JSON.stringify(dataUri)}`,
        loader: 'js',
      }
    })
  },
}

const rawTextPlugin = {
  name: 'raw-text',
  setup(build) {
    build.onLoad({ filter: /\.txt$/ }, async (args) => {
      const text = await fs.promises.readFile(args.path, 'utf8')
      return { contents: `module.exports = ${JSON.stringify(text)}`, loader: 'js' }
    })
    build.onLoad({ filter: /\.md$/ }, async (args) => {
      if (!args.path.includes(`${path.sep}skills${path.sep}`)) return null
      const text = await fs.promises.readFile(args.path, 'utf8')
      return { contents: `module.exports = ${JSON.stringify(text)}`, loader: 'js' }
    })
  },
}

const DECORATOR_RE = /@(Entity|Column|PrimaryGeneratedColumn|PrimaryColumn|CreateDateColumn|UpdateDateColumn|ManyToOne|OneToMany|OneToOne|ManyToMany|JoinColumn|JoinTable|Index|Unique|Check|Exclusion|BeforeInsert|AfterInsert|BeforeUpdate|AfterUpdate|BeforeRemove|AfterRemove|Service|Inject|InjectRepository)\b/

const emitDecoratorMetadataPlugin = {
  name: 'emit-decorator-metadata',
  setup(build) {
    build.onLoad({ filter: /\.ts$/ }, async (args) => {
      if (args.path.includes('node_modules')) return null
      const source = await fs.promises.readFile(args.path, 'utf8')
      if (!DECORATOR_RE.test(source)) return null
      const result = ts.transpileModule(source, {
        fileName: args.path,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2020,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          esModuleInterop: true,
          sourceMap: isDev,
          inlineSources: isDev,
        },
      })
      return { contents: result.outputText, loader: 'js' }
    })
  },
}

const srcAliasPlugin = {
  name: 'src-alias',
  setup(build) {
    const extensions = ['.ts', '.js', '.mjs', '.cjs', '.json', '/index.ts', '/index.js']
    build.onResolve({ filter: /^@\// }, (args) => {
      const base = path.resolve(rootDir, 'src', args.path.slice(2))
      if (fs.existsSync(base) && fs.statSync(base).isFile()) return { path: base }
      for (const ext of extensions) {
        const candidate = base + ext
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return { path: candidate }
      }
      return { path: base }
    })
  },
}

const commonOptions = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: isDev,
  minify: false,
  logLevel: 'warning',
  define: isDev ? {} : { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    srcAliasPlugin,
    inlineUrlLoaderPlugin,
    rawTextPlugin,
    emitDecoratorMetadataPlugin,
    externalDependenciesPlugin,
  ],
}

export async function createBuildOptions() {
  const staticBanner = isDev
    ? `const __static = require('path').join(__dirname, '../public');`
    : `const __static = require('electron').app && require('electron').app.isPackaged ? require('path').join(__dirname, '../dist') : require('path').join(__dirname, '../public');`

  const mainOptions = {
    ...commonOptions,
    entryPoints: [path.join(rootDir, 'src/background.ts')],
    outfile: path.join(rootDir, 'dist/background.js'),
    banner: { js: staticBanner },
  }

  const workerOptions = {
    ...commonOptions,
    entryPoints: [path.join(rootDir, 'src/main/cloud/installer-worker.ts')],
    outfile: path.join(rootDir, 'dist/cloud-install-worker.js'),
  }

  return { mainOptions, workerOptions }
}

async function run() {
  const outDir = path.join(rootDir, 'dist')
  if (!isDev && !isWatch) {
    // Only remove Electron main/worker artifacts so Vite's renderer output in dist/ is preserved.
    await Promise.all(
      ['background.js', 'background.js.map', 'cloud-install-worker.js', 'cloud-install-worker.js.map'].map((file) =>
        fs.promises.rm(path.join(outDir, file), { force: true }),
      ),
    )
  }
  await fs.promises.mkdir(outDir, { recursive: true })
  const { mainOptions, workerOptions } = await createBuildOptions()

  if (isWatch) {
    const [mainCtx, workerCtx] = await Promise.all([esbuild.context(mainOptions), esbuild.context(workerOptions)])
    await Promise.all([mainCtx.watch(), workerCtx.watch()])
    return { mainCtx, workerCtx }
  }

  await Promise.all([esbuild.build(mainOptions), esbuild.build(workerOptions)])
  console.log('[build-electron] Built dist/background.js & dist/cloud-install-worker.js')
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  run().catch((err) => {
    console.error('[build-electron] Failed:', err)
    process.exit(1)
  })
}

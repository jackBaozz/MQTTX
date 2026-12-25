import { createServer } from 'vite'
import { spawn } from 'child_process'
import * as path from 'path'
import { createRequire } from 'module'
import * as esbuild from 'esbuild'

const require = createRequire(import.meta.url)
const rootDir = path.resolve(import.meta.dirname, '..')
const electronPath = require('electron')

// Set dev mode before importing build-electron options so sourcemaps and __static point to public/.
process.argv.push('--dev')
const { createBuildOptions } = await import('./build-electron.mjs')

async function start() {
  const server = await createServer({
    root: rootDir,
    configFile: path.join(rootDir, 'vite.config.ts'),
  })
  await server.listen()
  const address = server.httpServer.address()
  const port = typeof address === 'object' && address ? address.port : 5173
  const devServerUrl = `http://localhost:${port}/`
  server.printUrls()

  const { mainOptions, workerOptions } = await createBuildOptions()
  let electronProcess = null
  let restarting = false

  const launchElectron = () => {
    if (electronProcess) {
      restarting = true
      electronProcess.kill('SIGTERM')
      electronProcess = null
    }
    const env = {
      ...process.env,
      NODE_ENV: process.env.NODE_ENV || 'development',
      WEBPACK_DEV_SERVER_URL: devServerUrl,
    }
    electronProcess = spawn(electronPath, [path.join(rootDir, 'dist_electron/background.js')], {
      stdio: 'inherit',
      env,
    })
    electronProcess.on('close', (code) => {
      if (restarting) {
        restarting = false
        return
      }
      shutdown(code ?? 0)
    })
  }

  let shuttingDown = false
  const shutdown = async (code = 0) => {
    if (shuttingDown) return
    shuttingDown = true
    if (electronProcess) {
      electronProcess.kill('SIGTERM')
      electronProcess = null
    }
    await server.close().catch(() => {})
    process.exit(code)
  }

  const restartPlugin = {
    name: 'electron-restart',
    setup(build) {
      let firstBuild = true
      build.onEnd((result) => {
        if (result.errors.length > 0) return
        if (firstBuild) {
          firstBuild = false
          return
        }
        console.log('[dev-electron] Main process rebuilt, restarting Electron...')
        launchElectron()
      })
    },
  }

  const mainCtx = await esbuild.context({
    ...mainOptions,
    plugins: [...mainOptions.plugins, restartPlugin],
  })
  const workerCtx = await esbuild.context(workerOptions)

  await Promise.all([mainCtx.rebuild(), workerCtx.rebuild()])
  await Promise.all([mainCtx.watch(), workerCtx.watch()])

  launchElectron()

  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))
}

start().catch((err) => {
  console.error('[dev-electron] Failed:', err)
  process.exit(1)
})

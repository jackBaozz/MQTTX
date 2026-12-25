import { protocol } from 'electron'
import * as fs from 'fs'
import * as path from 'path'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const registeredSchemes = new Set<string>()

export function resolveDistPath(): string {
  return path.resolve(__dirname, '../dist')
}

export function createProtocol(scheme: string, baseDir = resolveDistPath()): void {
  if (registeredSchemes.has(scheme)) {
    return
  }
  registeredSchemes.add(scheme)

  const rootDir = path.resolve(baseDir)

  protocol.handle(scheme, async (request) => {
    try {
      const requestUrl = new URL(request.url)
      let relativePath = decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '')
      if (!relativePath) {
        relativePath = 'index.html'
      }

      const filePath = path.resolve(rootDir, relativePath)
      if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
        return new Response('Forbidden', { status: 403 })
      }

      const data = await fs.promises.readFile(filePath)
      const ext = path.extname(filePath).toLowerCase()
      const contentType = MIME_TYPES[ext] || 'application/octet-stream'

      return new Response(new Uint8Array(data), {
        status: 200,
        headers: { 'content-type': contentType },
      })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'EISDIR') {
        return new Response('Not Found', { status: 404 })
      }
      return new Response('Internal Server Error', { status: 500 })
    }
  })
}

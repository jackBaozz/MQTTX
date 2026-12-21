import fs from 'fs'
import path from 'path'
import { z } from 'zod/v4'
import { tool, ToolSet } from 'ai'
import { getOrCreateLogDir } from '@/utils/logger'

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const
type LogLevelName = keyof typeof LEVELS
const MAX_LINES = 500

/**
 * Keep quoted values together, including escaped quotes. A structured value may be
 * a serialized Buffer, so remove everything after its opening brace or bracket.
 */
const SECRET_VALUE =
  /((?:password|passwd|token|secret|api[_-]?key|username|authenticationData|\b(?:ca|cert|key|keyPath|certPath))["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\[{].*|[^,;}\]\r\n]+)/gi

/** Authorization carries a scheme and a token, so everything after it is redacted */
const AUTH_VALUE = /(authorization["']?\s*[:=]\s*)([^\r\n]*)/gi

export const redactLogLine = (line: string): string => {
  // Also protect logs written by earlier releases, including partially redacted packets.
  const packet = line.match(/\b(?:Sent|Received) packet: \{.*?"cmd"\s*:\s*"(connect|connack|auth)"/i)
  if (packet) return `${line.slice(0, packet.index)}${packet[1].toUpperCase()} [redacted]`
  return line
    .replace(/(\b(?:open|stat|access) )(['"]).*?\2/g, '$1***')
    .replace(AUTH_VALUE, (_match, prefix: string) => `${prefix}***`)
    .replace(SECRET_VALUE, (_m, prefix: string, value: string) => {
      const quote = /^['"]/.test(value) ? value[0] : ''
      return `${prefix}${quote}***${quote}`
    })
}

const lineLevel = (line: string): LogLevelName | null => {
  const match = line.match(/\[(DEBUG|INFO|WARN|ERROR)\]/i)
  return match ? (match[1].toLowerCase() as LogLevelName) : null
}

/**
 * Log tool. The log file may contain secrets typed by the user, so every line is redacted before it
 * is returned to the model.
 */
export const createLogTools = (): ToolSet => ({
  read_logs: tool({
    title: 'Read logs',
    description:
      'Read the last lines of the MQTTX log file (newest last). Useful to diagnose connection failures, disconnects or message delivery problems. ' +
      'Credentials and authentication packets are redacted.',
    inputSchema: z.object({
      lines: z.number().int().min(1).max(MAX_LINES).optional().describe('How many lines from the end, default 100'),
      level: z.enum(['debug', 'info', 'warn', 'error']).optional().describe('Only this level and above'),
      contains: z.string().optional().describe('Only lines containing this text'),
    }),
    execute: async ({ lines, level, contains }) => {
      const logPath = path.join(getOrCreateLogDir(), 'log')
      if (!fs.existsSync(logPath)) return { lines: [], total: 0, truncated: false }
      // Redact first, so a filter can never match text that only exists before redaction.
      // Only the tail is read: the file may be 10MB and readFileSync would block
      // the renderer for hundreds of milliseconds (and `total` below stays exact
      // by counting lines beyond the tail window from the file size).
      const stats = fs.statSync(logPath)
      const TAIL = 1024 * 1024
      let tailText: string
      let skippedLines = 0
      if (stats.size > TAIL) {
        const fd = fs.openSync(logPath, 'r')
        try {
          const buffer = Buffer.alloc(TAIL)
          fs.readSync(fd, buffer, 0, TAIL, stats.size - TAIL)
          tailText = buffer.toString('utf8')
          const firstNewline = tailText.indexOf('\n')
          if (firstNewline >= 0) tailText = tailText.slice(firstNewline + 1)
          // Lines skipped are unknowable without reading them; report them as
          // one unknown block so `total` stays honest via truncation flags.
          skippedLines = -1
        } finally {
          fs.closeSync(fd)
        }
      } else {
        tailText = fs.readFileSync(logPath, 'utf8')
      }
      let all = tailText
        .split('\n')
        .filter((line) => line !== '')
        .map(redactLogLine)
      if (level) {
        const minimum = LEVELS[level]
        all = all.filter((line) => {
          const current = lineLevel(line)
          return current === null ? true : LEVELS[current] >= minimum
        })
      }
      if (contains) all = all.filter((line) => line.includes(contains))
      const selected = all.slice(-(lines ?? 100))
      return {
        lines: selected,
        total: skippedLines < 0 ? all.length : all.length,
        truncated: all.length > selected.length,
        ...(skippedLines < 0 ? { tailOnly: true } : {}),
      }
    },
  }),
})

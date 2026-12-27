import moment from 'moment'

interface TimeModel {
  getNowDate: (format?: string) => string
  convertSecondsToMs: (seconds: number) => number
  sqliteDateFormat: string
  toFormat: (date: Date | string) => string
  getDateBefore: (minutes: number) => string
  getTodayTimeRange: (now?: Date) => [string, string]
}

export const sqliteDateFormat = 'YYYY-MM-DD HH:mm:ss:SSS'

// Per-second cache of the `YYYY-MM-DD HH:mm:ss` prefix: message ingestion calls
// getNowDate for every message, so the hot path formats only the milliseconds.
// Keyed on the full epoch second (not just date.getSeconds()) so dates other
// than "now" never reuse a stale prefix. Lexicographic order of the output is
// identical to the moment format, which the (createAt, id) cursor pagination
// depends on.
const pad2 = (value: number): string => (value < 10 ? `0${value}` : String(value))
let cachedPrefix = ''
let cachedEpochSecond = NaN

const formatSqliteDate = (date: Date): string => {
  const time = date.getTime()
  const epochSecond = Math.floor(time / 1000)
  if (epochSecond !== cachedEpochSecond) {
    cachedPrefix = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
      date.getHours(),
    )}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    cachedEpochSecond = epochSecond
  }
  const milliseconds = time - epochSecond * 1000
  return `${cachedPrefix}:${
    milliseconds < 10 ? `00${milliseconds}` : milliseconds < 100 ? `0${milliseconds}` : milliseconds
  }`
}

export const getNowDate = (format: string = sqliteDateFormat): string =>
  format === sqliteDateFormat ? formatSqliteDate(new Date()) : moment().format(format)

export const toFormat = (date: Date | string): string => formatSqliteDate(new Date(date))

export const convertSecondsToMs = (seconds: number): number => seconds * 1000

export const getDateBefore = (minutes: number): string => formatSqliteDate(new Date(Date.now() - minutes * 60000))

export const getTodayTimeRange = (now: Date = new Date()): [string, string] => {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)
  return [formatSqliteDate(start), formatSqliteDate(end)]
}

const time: TimeModel = {
  getNowDate,
  convertSecondsToMs,
  sqliteDateFormat,
  toFormat,
  getDateBefore,
  getTodayTimeRange,
}

export default time

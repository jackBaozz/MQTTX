export const DEFAULT_TOAST_DURATION = 1500

type ToastOptions = {
  message?: unknown
  duration?: number
} & Record<string, unknown>

const withDuration = (options: unknown, duration: number): unknown => {
  if (typeof options === 'string' || options == null) {
    return { message: options, duration }
  }
  if (typeof options === 'object' && !Array.isArray(options)) {
    const record = options as ToastOptions
    return record.duration === undefined ? { ...record, duration } : record
  }
  return options
}

/**
 * Element UI's Message and Notification both default to a 3s duration.
 * Wrap them so callers that don't specify a duration get 1.5s instead;
 * an explicit duration (e.g. longer notices with actions) is left untouched.
 */
export const withDefaultToastDuration = <T>(toast: T, duration: number = DEFAULT_TOAST_DURATION): T => {
  const source = toast as any
  const wrapped: any = (...args: any[]) => source(withDuration(args[0], duration), ...args.slice(1))
  ;['success', 'warning', 'info', 'error'].forEach((type) => {
    if (typeof source[type] === 'function') {
      wrapped[type] = (...args: any[]) => source[type](withDuration(args[0], duration), ...args.slice(1))
    }
  })
  if (typeof source.closeAll === 'function') {
    wrapped.closeAll = source.closeAll.bind(source)
  }
  return wrapped as T
}

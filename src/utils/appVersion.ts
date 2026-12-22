/**
 * Fork builds append a suffix to the upstream version, e.g. `1.13.3-plus`.
 * Upstream APIs only know official releases, so fork builds must not be compared
 * against them or they would be told to "update" to the stock release.
 */
export const isForkVersion = (version: string): boolean => version.includes('-')

/**
 * Returns the upstream release this build is based on (`1.13.3-plus` -> `1.13.3`),
 * for the few places that still address upstream releases (CLI downloads).
 */
export const upstreamVersion = (version: string): string => version.split('-')[0]

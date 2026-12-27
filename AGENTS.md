---
description: MQTTX Desktop (v1.14.1-plus) workspace guardrails, UI/theme/i18n invariants, cross-platform monitor collector guidelines, and verification workflow.
---

# MQTTX Desktop Workspace Rules

## Scope & Git Discipline
- Only modify desktop app code (`src/`, `tests/`, `scripts/`, root configs). Do **not** touch `web/` or `cli/` unless explicitly requested.
- Never run `git commit` or `git push` unless the user explicitly asks.
- Never run multiple `yarn electron:build-*` commands concurrently (they share build/output directories and can corrupt `app.asar`).

## Tech Stack & UI Invariants (Vue 3 + Element Plus + Vite 8 + Electron)
- Use Vue 3 Element Plus APIs: `<el-radio-button value="...">` (not deprecated `label`).
- Element Plus `<el-icon class="el-icon-...">` starts with `el-icon `, not `el-icon-`; CSS selectors for dropdown/toolbar icon alignment must match `.el-icon` and `[class*=' el-icon-']`.
- Never combine `<el-table-column show-overflow-tooltip>` with an inner `<el-tooltip>` (causes overlapping double tooltips); omit `show-overflow-tooltip` and apply single-line ellipsis CSS to the inner element instead.
- Fixed table columns (`fixed="left"` / `fixed="right"`) must use **opaque** theme background variables (not translucent `rgba(...)`) and explicit `z-index` so horizontal scroll never bleeds through.
- ECharts panels must set `grid.containLabel: true` to prevent clipped axis labels, wrap chart instances with `markRaw` / `WeakMap` (avoid Vue 3 Proxy overhead), and respect `lowGraphicsMode`.
- Every new UI string must be added to all 6 locales (`zh`, `en`, `tr`, `ja`, `hu`, `ko`) and verified against `light`, `dark`, and `night` theme variables.
- Keep SQLite timestamps in `sqliteDateFormat` (`YYYY-MM-DD HH:mm:ss:SSS`). Keep live Node Monitor metrics/logs in bounded in-memory buffers—never persist live telemetry into SQLite `MessageEntity`.

## Cross-Platform Node Monitor Collectors (`src/main/monitor/collectors/`)
- **General**:
  - Do not add native C++ addons; rely on Node `os`/`fs` APIs, `/proc`/`/sys`, and built-in OS commands.
  - Keep heavy subsystems modular (e.g., `portCollector.ts` separated from `localCollector.ts` with zero circular imports), export pure parser functions for deterministic unit tests, reuse `DEFAULT_PRODUCER_METRIC_TOGGLES`, and enforce payload caps (e.g., `MAX_COLLECTED_PORTS`) in both collector and `validateMetricsPayload`.
  - Throttle slow enumerations with TTL caches and return `null` on transient total failure (preserving the last cached snapshot and retrying next tick) instead of overwriting cache with `[]`.
  - Whenever adding fields to `NodeSnapshot` or restoring them on encrypted unlock in `MonitorRingBuffer`, explicitly reset them in `upsertEncryptedState` and the locked/failed branches (including `ip`/`ips`, `gpuCount`, `maxGpuPercent`, `portCount`).
- **Windows (`win32`, Win10+ / Server 2016+, PowerShell 5.1+)**:
  - Reuse the warm `WindowsPowerShellSession` (UTF-8 encoding) and pass `minTimeoutMs` (cold timeout) on first invocation of cmdlet modules like `NetTCPIP`.
  - Use `New-Object System.Collections.ArrayList` (`[void]$list.Add(...)`) instead of `$arr += ...`.
  - Track per-query flags independently (`$tcpOk`, `$udpOk`) with per-protocol `netstat.exe -ano` fallback (handling localized non-English listening states via wildcard remote checks).
  - Guard nullable numeric fields (`$obj.OwningProcess -ne $null` in PS; reject `null`/`undefined`/`''` before `Number(...)` in TS) so missing PIDs never coerce to `0`.
  - Filter virtual display adapters and avoid misattributing WDDM GPU counters on multi-GPU hosts.
- **macOS (`darwin`)**:
  - Always pass `env: { ...process.env, LC_CTYPE: 'UTF-8' }` and `-ww` to `ps` so Finder/Dock launches emit untruncated UTF-8 Unicode/Chinese paths instead of BSD `strvis` `M-` escapes.
  - Prefer `netstat -anv -p tcp/udp` over `lsof` for cross-user PID visibility without `sudo`, compute the `pid` column offset dynamically from the header, read TCP state at `tokens[5]`, and filter UDP to `Foreign Address === '*.*'`.
- **Linux (`linux`)**:
  - Resolve `ss` via `/usr/sbin/ss`, `/sbin/ss`, `/usr/bin/ss`, `/bin/ss` before falling back to `'ss'`.
  - Match `users:(...)` on the raw line with `/\("([^"]*)",(?:pid=)?(\d+)/g` to preserve multi-space names and legacy iproute2 output.
  - In `/proc/net/*` fallback, read files on demand, return `null` if all reads fail, batch `/proc/<pid>/fd` scans (e.g., 32 PIDs/batch with early exit) to avoid `EMFILE`, and strip trailing ` (deleted)` from `/proc/<pid>/exe`.

## Verification & Honesty
- After edits, verify with: `npx oxfmt --check`, `yarn lint:ox`, `npx eslint <changed>`, `npx vue-tsc --noEmit`, targeted `npx vitest run <specs>`, and `yarn build` (plus `yarn build:electron` when modifying `src/main/`).
- For cross-platform changes (Windows / macOS / Linux), explicitly state what was **live-tested on the host OS** vs. **verified only via parser unit tests**, along with OS permission boundaries (e.g., Windows PID 4 `System`, non-admin `ExecutablePath`, non-root Linux `/proc/<pid>/exe`).

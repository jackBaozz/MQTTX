/**
 * Low-graphics mode: strips GPU-heavy visuals (blur, shadows, layout transitions,
 * animations) when rendering would otherwise fall back to a CPU-emulated GPU
 * (SwiftShader / llvmpipe / Basic Render Driver), which is slower than plain
 * software rasterization on GPU-less servers, VMs and remote desktops.
 *
 * Pure decision logic so it can be unit-tested; `background.ts` wires it to
 * Electron's GPU APIs (which are only accurate after `ready`).
 */

// CPU-emulated adapters, matched against the WebGL renderer string:
// SwiftShader (Chromium's fallback), llvmpipe/softpipe (Mesa), "Mesa OffScreen"
// (Mesa with no display server: cloud hosts and containers), Microsoft Basic
// Render Driver (Windows Server / no driver), and the VM graphics adapters.
const SOFTWARE_GPU_PATTERN =
  /swiftshader|llvmpipe|softpipe|mesa offscreen|basic render driver|vmware svga|virtualbox|qxl|cirrus|software/i

/** The slice of `app.getGPUInfo('basic')` this check needs (Electron types it as unknown). */
interface BasicGPUInfo {
  gpuDevice?: Array<{ vendorString?: string; deviceString?: string }>
}

export interface GPUFeatureStatusLike {
  gpu_compositing?: string
  rasterization?: string
  webgl?: string
  '2d_canvas'?: string
}

/**
 * Operator override for headless servers: `--low-graphics` / `MQTTX_LOW_GRAPHICS=1`
 * forces the mode on, `--no-low-graphics` / `MQTTX_LOW_GRAPHICS=0` forces it off.
 * `undefined` means "decide automatically".
 */
export const lowGraphicsOverride = (
  argv: string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): boolean | undefined => {
  if (argv.includes('--low-graphics') || env.MQTTX_LOW_GRAPHICS === '1') return true
  if (argv.includes('--no-low-graphics') || env.MQTTX_LOW_GRAPHICS === '0') return false
  return undefined
}

/** True when Chromium composites/rasterizes on a CPU-emulated GPU. */
export const isSoftwareRenderer = (gpu: unknown, status: GPUFeatureStatusLike): boolean => {
  const softwareStatus = (value?: string) => value === 'disabled_software' || value === 'unavailable_software'
  if (softwareStatus(status.gpu_compositing) || softwareStatus(status.rasterization)) return true
  const { gpuDevice } = (gpu ?? {}) as BasicGPUInfo
  return (gpuDevice ?? []).some(
    (device) =>
      SOFTWARE_GPU_PATTERN.test(device.vendorString ?? '') || SOFTWARE_GPU_PATTERN.test(device.deviceString ?? ''),
  )
}

/**
 * Resolves the effective mode. Priority: explicit override > hardware acceleration
 * setting off > software-GPU detection > default off (GPU present).
 * Never throws: an inspection failure keeps the normal visuals.
 */
export const resolveLowGraphicsMode = async (
  deps: {
    hardwareAccelerationEnabled: boolean
    getGPUInfo: () => Promise<unknown>
    getGPUFeatureStatus: () => GPUFeatureStatusLike
  },
  override: boolean | undefined = lowGraphicsOverride(),
): Promise<boolean> => {
  if (override !== undefined) return override
  if (!deps.hardwareAccelerationEnabled) return true
  // Each probe is settled on its own: a failing one must neither leave a dangling
  // rejected promise nor stop the other from being consulted.
  const [gpuInfo, featureStatus] = await Promise.all([
    deps.getGPUInfo().catch(() => undefined),
    Promise.resolve()
      .then(deps.getGPUFeatureStatus)
      .catch(() => ({} as GPUFeatureStatusLike)),
  ])
  return isSoftwareRenderer(gpuInfo, featureStatus)
}

/** User-facing preference from the settings page. `auto` follows the GPU detection. */
export type LowGraphicsPreference = 'auto' | 'on' | 'off'

export const normalizeLowGraphicsPreference = (value: unknown): LowGraphicsPreference => {
  if (value === 'on' || value === 'off') return value
  return 'auto'
}

/**
 * The effective mode: forced on/off wins, otherwise the detected software-GPU result.
 * `detected` is what the main process reported at startup (and on later changes).
 */
export const effectiveLowGraphicsMode = (preference: LowGraphicsPreference, detected: boolean): boolean =>
  preference === 'on' || (preference === 'auto' && detected)

/**
 * Detects a CPU-emulated GPU from inside a renderer, via the WebGL renderer string.
 *
 * `app.getGPUFeatureStatus()` in the main process is not usable for this: on macOS
 * it reports the in-process GPU (`gpu_compositing: disabled_software`, no GL) while
 * every window renders through a separate GPU process on Metal, so it flagged
 * GPU-equipped Macs as software rendering. The WebGL string is what the window
 * actually renders with, and on a GPU-less server it names the software adapter.
 *
 * `null` means "no answer" (WebGL unavailable, or a hardware GPU not in the
 * software list), in which case the caller falls back to the hardware-acceleration
 * setting instead of guessing.
 */
export const detectSoftwareRenderer = (webglRenderer: () => string | null): boolean | null => {
  const renderer = webglRenderer()
  if (renderer === null) return null
  return SOFTWARE_GPU_PATTERN.test(renderer)
}

/** Reads the renderer string of a fresh WebGL context in the current window. */
export const readWebGLRenderer = (): string | null => {
  try {
    const canvas = document.createElement('canvas')
    const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null
    if (!gl) return null
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
    // Free the context right away; it is only needed for this one string.
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return typeof renderer === 'string' ? renderer : null
  } catch {
    return null
  }
}

/** User-facing preference from the settings page. `auto` follows the GPU detection. */

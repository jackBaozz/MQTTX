/**
 * Low-graphics mode: strips GPU-heavy visuals (blur, shadows, layout transitions,
 * animations) when rendering would otherwise fall back to a CPU-emulated GPU
 * (SwiftShader / llvmpipe / Basic Render Driver), which is slower than plain
 * software rasterization on GPU-less servers, VMs and remote desktops.
 *
 * Pure decision logic so it can be unit-tested; `background.ts` wires it to
 * Electron's GPU APIs (which are only accurate after `ready`).
 */

const SOFTWARE_GPU_PATTERN =
  /swiftshader|llvmpipe|softpipe|basic render driver|vmware svga|virtualbox|qxl|cirrus|software/i

/** The slice of `app.getGPUInfo('basic')` this check needs (Electron types it as unknown). */
interface BasicGPUInfo {
  gpuDevice?: Array<{ vendorString?: string; deviceString?: string }>
}

export interface GPUFeatureStatusLike {
  gpu_compositing?: string
  rasterization?: string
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

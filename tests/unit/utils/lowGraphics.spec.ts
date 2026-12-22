import { expect } from 'chai'
import {
  effectiveLowGraphicsMode,
  isSoftwareRenderer,
  lowGraphicsOverride,
  normalizeLowGraphicsPreference,
  resolveLowGraphicsMode,
} from '@/utils/lowGraphics'

const hardwareStatus = { gpu_compositing: 'enabled', rasterization: 'enabled' }
const hardwareGPU = { gpuDevice: [{ vendorString: 'Apple', deviceString: 'Apple M2' }] }

describe('low-graphics detection', () => {
  // `process.env` and `process.argv` are read-only in the bundled test runtime, so
  // override precedence is covered by passing argv/env explicitly to the functions.
  describe('isSoftwareRenderer', () => {
    it('keeps normal visuals on a hardware GPU', () => {
      expect(isSoftwareRenderer(hardwareGPU, hardwareStatus)).to.equal(false)
    })

    it('flags a software compositing or rasterization status', () => {
      expect(isSoftwareRenderer(hardwareGPU, { gpu_compositing: 'disabled_software' })).to.equal(true)
      expect(isSoftwareRenderer(hardwareGPU, { rasterization: 'unavailable_software' })).to.equal(true)
    })

    it('flags CPU-emulated GPU adapters by name', () => {
      for (const deviceString of [
        'SwiftShader Device (Subzero)',
        'llvmpipe (LLVM 15.0.7, 256 bits)',
        'Microsoft Basic Render Driver',
        'VMware SVGA II Adapter',
        'VirtualBox Graphics Adapter',
        'QXL virtual GPU',
      ]) {
        expect(isSoftwareRenderer({ gpuDevice: [{ deviceString }] }, hardwareStatus), deviceString).to.equal(true)
      }
    })

    it('tolerates a missing or malformed GPU report', () => {
      expect(isSoftwareRenderer(undefined, {})).to.equal(false)
      expect(isSoftwareRenderer({}, {})).to.equal(false)
      expect(isSoftwareRenderer({ gpuDevice: undefined }, hardwareStatus)).to.equal(false)
    })
  })

  describe('lowGraphicsOverride', () => {
    it('is automatic when nothing is requested', () => {
      expect(lowGraphicsOverride([], {})).to.equal(undefined)
    })

    it('is forced on by flag or environment', () => {
      expect(lowGraphicsOverride(['--low-graphics'], {})).to.equal(true)
      expect(lowGraphicsOverride([], { MQTTX_LOW_GRAPHICS: '1' })).to.equal(true)
    })

    it('is forced off by flag or environment', () => {
      expect(lowGraphicsOverride(['--no-low-graphics'], {})).to.equal(false)
      expect(lowGraphicsOverride([], { MQTTX_LOW_GRAPHICS: '0' })).to.equal(false)
    })
  })

  describe('resolveLowGraphicsMode', () => {
    const detectors = (gpu: unknown, status = hardwareStatus) => ({
      hardwareAccelerationEnabled: true,
      getGPUInfo: async () => gpu,
      getGPUFeatureStatus: () => status,
    })

    it('stays off on a hardware GPU', async () => {
      expect(await resolveLowGraphicsMode(detectors(hardwareGPU))).to.equal(false)
    })

    it('turns on for a software GPU without inspecting the override', async () => {
      expect(await resolveLowGraphicsMode(detectors({ gpuDevice: [{ deviceString: 'llvmpipe' }] }))).to.equal(true)
    })

    it('turns on when hardware acceleration is disabled, without touching the GPU APIs', async () => {
      let called = false
      const mode = await resolveLowGraphicsMode({
        hardwareAccelerationEnabled: false,
        getGPUInfo: async () => {
          called = true
          return hardwareGPU
        },
        getGPUFeatureStatus: () => hardwareStatus,
      })
      expect(mode).to.equal(true)
      expect(called).to.equal(false)
    })

    it('keeps normal visuals when the GPU cannot be inspected', async () => {
      const mode = await resolveLowGraphicsMode({
        hardwareAccelerationEnabled: true,
        getGPUInfo: async () => {
          throw new Error('GPU process crashed')
        },
        getGPUFeatureStatus: () => {
          throw new Error('not ready')
        },
      })
      expect(mode).to.equal(false)
    })

    it('still trusts the probe that works when the other one fails', async () => {
      const byDevice = await resolveLowGraphicsMode({
        hardwareAccelerationEnabled: true,
        getGPUInfo: async () => ({ gpuDevice: [{ deviceString: 'SwiftShader' }] }),
        getGPUFeatureStatus: () => {
          throw new Error('not ready')
        },
      })
      expect(byDevice).to.equal(true)

      const byStatus = await resolveLowGraphicsMode({
        hardwareAccelerationEnabled: true,
        getGPUInfo: async () => {
          throw new Error('GPU process crashed')
        },
        getGPUFeatureStatus: () => ({ gpu_compositing: 'disabled_software' }),
      })
      expect(byStatus).to.equal(true)
    })

    it('lets an explicit override win over the detected result', async () => {
      const software = detectors({ gpuDevice: [{ deviceString: 'llvmpipe' }] })
      expect(await resolveLowGraphicsMode(software, false)).to.equal(false)
      expect(await resolveLowGraphicsMode(detectors(hardwareGPU), true)).to.equal(true)
    })
  })

  describe('low-graphics preference', () => {
    it('falls back to auto for anything unsaved or unknown', () => {
      expect(normalizeLowGraphicsPreference(undefined)).to.equal('auto')
      expect(normalizeLowGraphicsPreference('yes')).to.equal('auto')
      expect(normalizeLowGraphicsPreference('on')).to.equal('on')
      expect(normalizeLowGraphicsPreference('off')).to.equal('off')
    })

    it('auto follows detection while on / off ignore it', () => {
      expect(effectiveLowGraphicsMode('auto', true)).to.equal(true)
      expect(effectiveLowGraphicsMode('auto', false)).to.equal(false)
      expect(effectiveLowGraphicsMode('on', false)).to.equal(true)
      expect(effectiveLowGraphicsMode('off', true)).to.equal(false)
    })
  })
})

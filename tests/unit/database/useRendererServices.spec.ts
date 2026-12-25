import { expect } from 'chai'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import useRendererServices from '@/database/useRendererServices'
import useServices from '@/database/useServices'

import { createRequire } from 'module'

const nodeRequire = createRequire(import.meta.url)
const ts = nodeRequire(resolve('node_modules/typescript'))

describe('useRendererServices', () => {
  it('exposes the exact same service keys as useServices', () => {
    const sourceUseServices = readFileSync(resolve('src/database/useServices.ts'), 'utf8')
    const sourceRenderer = readFileSync(resolve('src/database/useRendererServices.ts'), 'utf8')

    const extractKeys = (source: string) => {
      const match = source.match(/export type Services = \{([\s\S]*?)\}/)
      expect(match, 'Services type definition').to.not.equal(null)
      return match![1]
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.split(':')[0].trim())
        .sort()
    }

    const expectedKeys = extractKeys(sourceUseServices)
    expect(expectedKeys).to.have.lengthOf(15)
    expect(extractKeys(sourceRenderer)).to.deep.equal(expectedKeys)

    const renderer = useRendererServices()
    expect(Object.keys(renderer).sort()).to.deep.equal(expectedKeys)
    expect(typeof useServices).to.equal('function')
  })

  it('emits zero runtime imports for typeorm, typedi, services, or models', () => {
    const source = readFileSync(resolve('src/database/useRendererServices.ts'), 'utf8')
    const emitted = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2019,
        esModuleInterop: true,
      },
    }).outputText

    expect(emitted).to.include('rendererServices')
    expect(emitted).to.not.match(/require\(['"][^'"]*(typeorm|typedi|\/services\/|\/models\/)/)
    expect(emitted).to.not.match(/from\s+['"][^'"]*(typeorm|typedi|\/services\/|\/models\/)/)
  })
})

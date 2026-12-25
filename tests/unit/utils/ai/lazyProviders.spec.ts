import { expect } from 'chai'
import { createRequire } from 'module'
import { vi } from 'vitest'
import type { LanguageModelV4 } from '@ai-sdk/provider'

const nodeRequire = createRequire(import.meta.url)

const factories: Record<string, string> = {
  OpenAI: nodeRequire.resolve('@ai-sdk/openai'),
  DeepSeek: nodeRequire.resolve('@ai-sdk/deepseek'),
  Anthropic: nodeRequire.resolve('@ai-sdk/anthropic'),
  xAI: nodeRequire.resolve('@ai-sdk/xai'),
  Google: nodeRequire.resolve('@ai-sdk/google'),
  'Azure OpenAI': nodeRequire.resolve('@ai-sdk/azure'),
  SiliconFlow: nodeRequire.resolve('@ai-sdk/openai'),
  Alibaba: nodeRequire.resolve('@ai-sdk/alibaba'),
  Mistral: nodeRequire.resolve('@ai-sdk/mistral'),
  Groq: nodeRequire.resolve('@ai-sdk/groq'),
  Cohere: nodeRequire.resolve('@ai-sdk/cohere'),
  'Together AI': nodeRequire.resolve('@ai-sdk/togetherai'),
  Fireworks: nodeRequire.resolve('@ai-sdk/fireworks'),
  DeepInfra: nodeRequire.resolve('@ai-sdk/deepinfra'),
  Cerebras: nodeRequire.resolve('@ai-sdk/cerebras'),
  'Moonshot AI': nodeRequire.resolve('@ai-sdk/moonshotai'),
  MiniMax: nodeRequire.resolve('@ai-sdk/minimax'),
  'Z.AI': nodeRequire.resolve('@ai-sdk/zai'),
  Perplexity: nodeRequire.resolve('@ai-sdk/perplexity'),
  'Vercel AI Gateway': nodeRequire.resolve('@ai-sdk/gateway'),
}

const isProviderSdkModule = (id: string) => /node_modules[\\/]@ai-sdk[\\/](?!provider(?:-utils)?[\\/])/.test(id)

describe('lazy AI providers', () => {
  const sdkModuleIds = Array.from(new Set(Object.values(factories)))
  const savedModules = new Map<string, NodeModule | undefined>()

  beforeEach(() => {
    vi.resetModules()
    savedModules.clear()
    for (const id of Object.keys(nodeRequire.cache)) {
      if (isProviderSdkModule(id)) {
        savedModules.set(id, nodeRequire.cache[id])
        delete nodeRequire.cache[id]
      }
    }
    for (const id of sdkModuleIds) {
      if (!savedModules.has(id)) {
        savedModules.set(id, nodeRequire.cache[id])
      }
      delete nodeRequire.cache[id]
    }
  })

  afterEach(() => {
    for (const id of Object.keys(nodeRequire.cache)) {
      if (isProviderSdkModule(id)) {
        delete nodeRequire.cache[id]
      }
    }
    for (const [id, mod] of savedModules.entries()) {
      if (mod) nodeRequire.cache[id] = mod
    }
  })

  const loadedProviders = () => Object.keys(nodeRequire.cache).filter(isProviderSdkModule)

  it('does not evaluate provider modules when importing models', async () => {
    const { AImodelsOptions } = await import('@/utils/ai/models')
    expect(AImodelsOptions).not.to.be.empty
    expect(loadedProviders(), 'SDK modules evaluated during import').to.deep.equal([])
  })

  it('resolves each factory on first use', async () => {
    const { AImodelsOptions } = await import('@/utils/ai/models')
    expect(loadedProviders(), 'SDK modules evaluated during import').to.deep.equal([])

    for (const entry of AImodelsOptions) {
      expect(factories[entry.value], `${entry.value} has a known SDK module`).to.exist
      const moduleId = factories[entry.value]
      // SiliconFlow shares OpenAI; evict the entry point again to check its wrapper too.
      delete nodeRequire.cache[moduleId]

      const provider = entry.providerCreator({
        baseURL: 'https://provider.example.test/custom/',
        apiKey: 'test-api-key',
      })
      expect(nodeRequire.cache[moduleId], `${entry.value} resolves its factory`).not.to.equal(undefined)

      const model: LanguageModelV4 = provider.languageModel(entry.children[0].value)
      expect(model.modelId, entry.value).to.equal(entry.children[0].value)
    }
  })

  it('resolves the OpenAI fallback on first use', async () => {
    const { AImodelsOptions, getModelProvider } = await import('@/utils/ai/models')
    expect(loadedProviders(), 'SDK modules evaluated during import').to.deep.equal([])

    const openaiId = factories.OpenAI
    const originalWarn = console.warn
    console.warn = () => undefined
    try {
      const modelId = AImodelsOptions[0].children[0].value
      const model = getModelProvider({
        model: modelId,
        apiKey: 'test-api-key',
        baseURL: 'https://provider.example.test/custom/',
        providerType: 'unsupported' as any,
      })
      expect(nodeRequire.cache[openaiId], 'fallback resolves OpenAI on first use').not.to.equal(undefined)
      expect(model.modelId).to.equal(modelId)
    } finally {
      console.warn = originalWarn
    }
  })
})

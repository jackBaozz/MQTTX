import alibabaColor from '@/assets/images/ai-providers/alibaba-color.svg'
import anthropicMono from '@/assets/images/ai-providers/anthropic.svg'
import azureColor from '@/assets/images/ai-providers/azure-color.svg'
import cerebrasMono from '@/assets/images/ai-providers/cerebras.svg'
import claudeColor from '@/assets/images/ai-providers/claude-color.svg'
import cohereColor from '@/assets/images/ai-providers/cohere-color.svg'
import deepinfraColor from '@/assets/images/ai-providers/deepinfra-color.svg'
import deepseekColor from '@/assets/images/ai-providers/deepseek-color.svg'
import fireworksColor from '@/assets/images/ai-providers/fireworks-color.svg'
import geminiColor from '@/assets/images/ai-providers/gemini-color.svg'
import gemmaColor from '@/assets/images/ai-providers/gemma-color.svg'
import googleColor from '@/assets/images/ai-providers/google-color.svg'
import grokMono from '@/assets/images/ai-providers/grok.svg'
import groqMono from '@/assets/images/ai-providers/groq.svg'
import kimiMono from '@/assets/images/ai-providers/kimi.svg'
import metaColor from '@/assets/images/ai-providers/meta-color.svg'
import minimaxColor from '@/assets/images/ai-providers/minimax-color.svg'
import mistralColor from '@/assets/images/ai-providers/mistral-color.svg'
import moonshotMono from '@/assets/images/ai-providers/moonshot.svg'
import openaiMono from '@/assets/images/ai-providers/openai.svg'
import perplexityColor from '@/assets/images/ai-providers/perplexity-color.svg'
import qwenColor from '@/assets/images/ai-providers/qwen-color.svg'
import siliconcloudColor from '@/assets/images/ai-providers/siliconcloud-color.svg'
import togetherColor from '@/assets/images/ai-providers/together-color.svg'
import vercelMono from '@/assets/images/ai-providers/vercel.svg'
import xaiMono from '@/assets/images/ai-providers/xai.svg'
import zaiMono from '@/assets/images/ai-providers/zai.svg'
import zhipuColor from '@/assets/images/ai-providers/zhipu-color.svg'

/**
 * Brand icons for AI providers and model series.
 *
 * The SVGs live in `src/assets/images/ai-providers` (source and license are documented in that
 * folder's README). A brand uses its colour icon when it has one, otherwise its monochrome icon drawn
 * with `fill="currentColor"`.
 *
 * Monochrome icons do not follow the text colour when they are used inside an `<img>`, so
 * `AiProviderIcon.vue` paints them through a CSS mask with `background-color: currentColor`. That
 * keeps black logos visible in the light, dark and night themes. Colour icons are plain images.
 */
export interface ProviderIconAsset {
  src: string
  /** Drawn with `currentColor` through a CSS mask instead of shown as an image */
  mono?: boolean
}

/** Icon brand -> its colour icon, or its monochrome icon when the brand only publishes one */
export const PROVIDER_ICONS: Record<string, ProviderIconAsset> = {
  alibaba: { src: alibabaColor },
  anthropic: { src: anthropicMono, mono: true },
  azure: { src: azureColor },
  // `cerebras-color` mixes currentColor (black in an <img>) with its brand colour, so it is unusable
  // in the dark themes; the monochrome icon follows the text colour everywhere.
  cerebras: { src: cerebrasMono, mono: true },
  claude: { src: claudeColor },
  cohere: { src: cohereColor },
  deepinfra: { src: deepinfraColor },
  deepseek: { src: deepseekColor },
  fireworks: { src: fireworksColor },
  gemini: { src: geminiColor },
  gemma: { src: gemmaColor },
  google: { src: googleColor },
  grok: { src: grokMono, mono: true },
  groq: { src: groqMono, mono: true },
  // `kimi-color` is mostly white, which disappears on the light theme backgrounds.
  kimi: { src: kimiMono, mono: true },
  meta: { src: metaColor },
  minimax: { src: minimaxColor },
  mistral: { src: mistralColor },
  moonshot: { src: moonshotMono, mono: true },
  openai: { src: openaiMono, mono: true },
  perplexity: { src: perplexityColor },
  qwen: { src: qwenColor },
  siliconcloud: { src: siliconcloudColor },
  together: { src: togetherColor },
  vercel: { src: vercelMono, mono: true },
  xai: { src: xaiMono, mono: true },
  zai: { src: zaiMono, mono: true },
  zhipu: { src: zhipuColor },
}

/** Provider `value` from `AImodelsOptions` -> icon brand. */
const PROVIDER_BRANDS: Record<string, string> = {
  OpenAI: 'openai',
  DeepSeek: 'deepseek',
  Anthropic: 'anthropic',
  xAI: 'xai',
  Google: 'google',
  'Azure OpenAI': 'azure',
  SiliconFlow: 'siliconcloud',
  Alibaba: 'alibaba',
  Mistral: 'mistral',
  Groq: 'groq',
  Cohere: 'cohere',
  'Together AI': 'together',
  Fireworks: 'fireworks',
  DeepInfra: 'deepinfra',
  Cerebras: 'cerebras',
  'Moonshot AI': 'moonshot',
  MiniMax: 'minimax',
  'Z.AI': 'zai',
  Perplexity: 'perplexity',
  'Vercel AI Gateway': 'vercel',
}

/**
 * Model id fragment -> series icon brand, checked in order so that the first match wins.
 * A model of a known family gets its family logo (Claude, Gemini, Grok, Qwen, Kimi, GLM, ...),
 * everything else falls back to the provider icon.
 */
const MODEL_BRANDS: Record<string, string> = {
  claude: 'claude',
  gemini: 'gemini',
  gemma: 'gemma',
  grok: 'grok',
  qwen: 'qwen',
  qwq: 'qwen',
  kimi: 'kimi',
  glm: 'zhipu',
  llama: 'meta',
  mistral: 'mistral',
  mixtral: 'mistral',
  magistral: 'mistral',
  ministral: 'mistral',
  codestral: 'mistral',
  command: 'cohere',
  minimax: 'minimax',
  deepseek: 'deepseek',
  sonar: 'perplexity',
  'gpt-': 'openai',
}

/** Icon brand that represents a provider on its own. */
export const providerIconBrand = (provider: string): string | undefined => PROVIDER_BRANDS[provider]

/** Icon brand of the model's series, when its id belongs to a known family. */
export const modelIconBrand = (model: string): string | undefined => {
  const id = model.toLowerCase()
  for (const [fragment, brand] of Object.entries(MODEL_BRANDS)) {
    if (id.includes(fragment)) return brand
  }
  return undefined
}

/**
 * Icon asset for a provider, using the model's series icon when the id belongs to one.
 * Returns `undefined` for an unknown provider so callers can skip the icon.
 */
export const resolveProviderIcon = (provider: string, model?: string): ProviderIconAsset | undefined => {
  const brand = (model ? modelIconBrand(model) : undefined) ?? providerIconBrand(provider)
  return brand ? PROVIDER_ICONS[brand] : undefined
}

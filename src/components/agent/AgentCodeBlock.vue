<template>
  <div
    class="agent-code-block"
    :class="{
      'is-terminal': isTerminal,
      'is-wrapped': wrapped,
      'is-collapsed': isCollapsed,
    }"
    data-test="code-block"
  >
    <div class="code-head">
      <div class="code-lang">
        <span v-if="isTerminal" class="code-term-prefix" aria-hidden="true">&gt;_</span>
        <span v-else class="code-lang-dot" aria-hidden="true"></span>
        <span class="code-lang-label">{{ filename || languageLabel }}</span>
        <span v-if="lineCount > 1" class="code-lines">{{ lineCount }}L</span>
      </div>
      <div class="code-actions">
        <button
          v-if="collapsible"
          type="button"
          class="code-btn"
          :title="collapseLabel"
          :aria-label="collapseLabel"
          @click="expanded = !expanded"
        >
          <el-icon :class="expanded ? 'el-icon-arrow-up' : 'el-icon-arrow-down'">
            <component :is="expanded ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" />
          </el-icon>
        </button>
        <button
          type="button"
          class="code-btn"
          :class="{ active: wrapped }"
          :title="t('agent.codeBlock.toggleWrap', 'Toggle word wrap')"
          :aria-label="t('agent.codeBlock.toggleWrap', 'Toggle word wrap')"
          :aria-pressed="String(wrapped)"
          @click="wrapped = !wrapped"
        >
          <el-icon class="el-icon-s-fold"><el-icon-s-fold /></el-icon>
        </button>
        <button
          type="button"
          class="code-btn code-btn-text"
          :class="{ done: copied }"
          :title="copied ? copiedText : copyText"
          :aria-label="copied ? copiedText : copyText"
          data-test="code-copy"
          @click="copyCode"
        >
          <el-icon :class="copied ? 'el-icon-check' : 'el-icon-document-copy'">
            <component :is="copied ? 'el-icon-check' : 'el-icon-document-copy'" />
          </el-icon>
          <span>{{ copied ? copiedText : copyText }}</span>
        </button>
      </div>
    </div>
    <div class="code-body">
      <pre :class="languageClass || 'language-none'"><code :class="languageClass" v-html="highlightedHtml"></code></pre>
      <div v-if="isCollapsed" class="code-fade">
        <button type="button" class="code-expand-btn" @click="expanded = true">
          <el-icon class="el-icon-arrow-down"><el-icon-arrow-down /></el-icon>
          <span>{{ expandLabel }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { formatLanguageLabel, highlightCode, isTerminalLanguage, normalizeLanguage } from '@/utils/ai/agent/markdown'

const COLLAPSE_THRESHOLD_LINES = 36
const FEEDBACK_RESET_MS = 1800

export default defineComponent({
  name: 'AgentCodeBlock',
  props: {
    code: {
      type: String,
      required: true,
    },
    language: {
      type: String,
      default: '',
    },
    filename: {
      type: String,
      default: '',
    },
    closed: {
      type: Boolean,
      default: true,
    },
    copyText: {
      type: String,
      default: 'Copy',
    },
    copiedText: {
      type: String,
      default: 'Copied',
    },
  },
  data() {
    return {
      wrapped: false,
      expanded: false,
      copied: false,
      copyTimer: null as number | null,
    }
  },
  computed: {
    languageClass(): string {
      const normalized = normalizeLanguage(this.language)
      return normalized ? `language-${normalized}` : ''
    },
    languageLabel(): string {
      return formatLanguageLabel(this.language)
    },
    isTerminal(): boolean {
      return isTerminalLanguage(this.language)
    },
    lineCount(): number {
      return this.code ? this.code.split('\n').length : 0
    },
    collapsible(): boolean {
      return this.closed && this.lineCount > COLLAPSE_THRESHOLD_LINES
    },
    isCollapsed(): boolean {
      return this.collapsible && !this.expanded
    },
    collapseLabel(): string {
      return this.expanded ? this.t('agent.codeBlock.collapse', 'Collapse') : this.t('agent.codeBlock.expand', 'Expand')
    },
    expandLabel(): string {
      return this.t('agent.codeBlock.showAllLines', `Show all ${this.lineCount} lines`, { n: this.lineCount })
    },
    highlightedHtml(): string {
      return highlightCode(this.code, this.language)
    },
  },
  beforeUnmount(): void {
    if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
  },
  methods: {
    t(key: string, fallback: string, params?: Record<string, unknown>): string {
      const translator = (this as any).$t
      if (typeof translator !== 'function') return fallback
      const result = String(translator.call(this, key, params))
      return result === key ? fallback : result
    },
    async copyCode(): Promise<void> {
      if (!navigator.clipboard?.writeText) return
      try {
        await navigator.clipboard.writeText(this.code)
        this.copied = true
        if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
        this.copyTimer = window.setTimeout(() => {
          this.copied = false
          this.copyTimer = null
        }, FEEDBACK_RESET_MS)
      } catch {
        // Clipboard unavailable
      }
    },
  },
})
</script>

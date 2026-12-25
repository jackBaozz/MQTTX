<template>
  <div v-if="reasoning" class="reasoning" :class="{ 'is-open': isOpen, 'is-streaming': isStreaming }">
    <button
      type="button"
      class="reasoning-trigger"
      :aria-expanded="String(isOpen)"
      data-test="reasoning-trigger"
      @click="toggle"
    >
      <span class="reasoning-icon" aria-hidden="true">
        <el-icon :class="isStreaming ? 'is-loading el-icon-loading' : 'el-icon-cpu'">
          <component :is="isStreaming ? 'el-icon-loading' : 'el-icon-cpu'" />
        </el-icon>
      </span>
      <span class="reasoning-label" :class="{ shimmer: isStreaming }">{{ triggerLabel }}</span>
      <el-icon class="reasoning-chev el-icon-arrow-right" aria-hidden="true"><el-icon-arrow-right /></el-icon>
    </button>
    <div class="reasoning-collapse">
      <div class="reasoning-collapse-inner">
        <div
          v-if="hasOpened"
          ref="body"
          class="reasoning-body"
          @scroll.passive="onBodyScroll"
          v-html="renderedReasoning"
        ></div>
      </div>
    </div>
  </div>
  <div v-else class="thinking">
    <span class="thinking-pulse" aria-hidden="true"></span>
    <span class="shimmer">{{ t('agent.thinking', 'Thinking...') }}</span>
  </div>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { renderSafeMarkdown } from '@/utils/ai/agent/markdown'
import { REASONING_AUTO_CLOSE_DELAY } from '@/utils/ai/agent/timing'

export default defineComponent({
  name: 'AgentThinking',
  props: {
    reasoning: {
      type: String,
      default: '',
    },
    isStreaming: {
      type: Boolean,
      default: false,
    },
    // Times recorded on the reasoning part while it streamed; legacy reasoning has none
    startedAt: {
      type: Number as PropType<number | null>,
      default: null,
    },
    finishedAt: {
      type: Number as PropType<number | null>,
      default: null,
    },
  },
  data() {
    return {
      isOpen: false,
      /** Defers Markdown rendering of historical reasoning blocks until first expanded */
      hasOpened: false,
      userToggled: false,
      hasAutoClosed: false,
      hasEverStreamed: false,
      stickToBottom: true,
      now: Date.now(),
      closeTimer: null as number | null,
      tickTimer: null as number | null,
    }
  },
  computed: {
    hasDuration(): boolean {
      return typeof this.startedAt === 'number' && typeof this.finishedAt === 'number'
    },
    durationSeconds(): number {
      if (!this.hasDuration) return 0
      return Math.max(1, Math.round((this.finishedAt! - this.startedAt!) / 1000))
    },
    liveElapsedSeconds(): number {
      if (!this.isStreaming || typeof this.startedAt !== 'number') return 0
      return Math.max(0, Math.floor((this.now - this.startedAt) / 1000))
    },
    triggerLabel(): string {
      if (this.isStreaming) {
        const base = this.t('agent.thinking', 'Thinking...')
        return this.liveElapsedSeconds > 0 ? `${base} ${this.liveElapsedSeconds}s` : base
      }
      if (this.hasDuration) {
        return this.t('agent.thoughtFor', `Thought for ${this.durationSeconds}s`, { s: this.durationSeconds })
      }
      return this.t('agent.thought', 'Thought')
    },
    renderedReasoning(): string {
      return this.hasOpened ? renderSafeMarkdown(this.reasoning, this.isStreaming) : ''
    },
  },
  watch: {
    isStreaming(streaming: boolean): void {
      if (streaming) {
        this.hasEverStreamed = true
        this.hasAutoClosed = false
        this.clearCloseTimer()
        this.startTick()
        if (!this.userToggled) {
          this.isOpen = true
          this.hasOpened = true
        }
        return
      }
      this.stopTick()
      if (this.hasEverStreamed && !this.userToggled && this.isOpen && !this.hasAutoClosed) {
        this.clearCloseTimer()
        this.closeTimer = window.setTimeout(() => {
          this.isOpen = false
          this.hasAutoClosed = true
          this.closeTimer = null
        }, REASONING_AUTO_CLOSE_DELAY)
      }
    },
    reasoning(): void {
      if (!this.isStreaming || !this.stickToBottom) return
      this.$nextTick(() => this.scrollToLatest())
    },
  },
  created() {
    this.isOpen = this.isStreaming
    this.hasOpened = this.isStreaming
    if (this.isStreaming) {
      this.hasEverStreamed = true
      this.startTick()
    }
  },
  beforeUnmount(): void {
    this.clearCloseTimer()
    this.stopTick()
  },
  methods: {
    t(key: string, fallback: string, params?: Record<string, unknown>): string {
      const translator = (this as any).$t
      if (typeof translator !== 'function') return fallback
      const result = String(translator.call(this, key, params))
      return result === key ? fallback : result
    },
    toggle(): void {
      this.clearCloseTimer()
      this.userToggled = true
      this.isOpen = !this.isOpen
      if (this.isOpen) this.hasOpened = true
    },
    startTick(): void {
      if (this.tickTimer !== null) return
      this.now = Date.now()
      this.tickTimer = window.setInterval(() => {
        this.now = Date.now()
      }, 1000)
    },
    stopTick(): void {
      if (this.tickTimer !== null) {
        window.clearInterval(this.tickTimer)
        this.tickTimer = null
      }
    },
    clearCloseTimer(): void {
      if (this.closeTimer !== null) {
        window.clearTimeout(this.closeTimer)
        this.closeTimer = null
      }
    },
    onBodyScroll(): void {
      const body = this.$refs.body as HTMLElement | undefined
      if (!body) return
      this.stickToBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 24
    },
    /** Follow the latest thinking unless the user scrolled up inside the block */
    scrollToLatest(): void {
      const body = this.$refs.body as HTMLElement | undefined
      if (!body) return
      body.scrollTop = body.scrollHeight
    },
  },
})
</script>

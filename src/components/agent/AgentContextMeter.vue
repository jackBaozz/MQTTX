<template>
  <el-popover
    v-if="tokens > 0"
    v-model:visible="visible"
    class="context-meter-wrap"
    placement="top-end"
    trigger="hover"
    :show-after="180"
    :hide-after="160"
    popper-class="agent-context-popover"
  >
    <div class="ctx-card" data-test="context-card">
      <div class="ctx-card-head">
        <div class="ctx-card-title">
          <span class="ctx-card-pct">{{ percent }}%</span>
          <span v-if="estimated" class="ctx-card-badge">{{ $t('agent.contextCard.estimated') }}</span>
        </div>
        <span class="ctx-card-total">{{ formattedTotal }}</span>
      </div>
      <div class="ctx-progress">
        <div
          class="ctx-progress-bar"
          :class="{ 'is-warn': percent >= compactPercent, 'is-danger': percent >= 85 }"
          :style="{ width: `${percent}%` }"
        ></div>
        <span
          class="ctx-progress-mark"
          :style="{ left: `${compactPercent}%` }"
          :title="$t('agent.contextAutoCompact', { percent: compactPercent })"
        ></span>
      </div>
      <div v-if="breakdownRows.length" class="ctx-breakdown">
        <div v-for="row in breakdownRows" :key="row.key" class="ctx-row">
          <span class="ctx-row-label">{{ $t(row.labelKey) }}</span>
          <span class="ctx-row-value">{{ row.value }}</span>
        </div>
      </div>
      <div class="ctx-card-foot">
        <span class="ctx-foot-hint">{{ $t('agent.contextAutoCompact', { percent: compactPercent }) }}</span>
        <button
          v-if="canCompact"
          type="button"
          class="ctx-compact-btn"
          :disabled="compacting || busy"
          data-test="compact-now"
          @click="compactNow"
        >
          <el-icon v-if="compacting" class="is-loading el-icon-loading"><el-icon-loading /></el-icon>
          <span>{{ $t('agent.contextCard.compactNow') }}</span>
        </button>
      </div>
    </div>

    <template #reference>
      <button type="button" class="context-meter" :aria-label="contextUsageText" data-test="context-meter">
        <svg class="context-ring" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <circle class="ring-track" cx="7" cy="7" r="5.5"></circle>
          <circle
            class="ring-value"
            :class="{ 'ring-warn': percent >= compactPercent, 'ring-danger': percent >= 85 }"
            cx="7"
            cy="7"
            r="5.5"
            :stroke-dasharray="ringDash"
          ></circle>
        </svg>
        <span class="context-percent">{{ percent }}%</span>
      </button>
    </template>
  </el-popover>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import type { AgentContextUsage } from '@/types/agent'
import { COMPACT_THRESHOLD, contextPercent, formatTokens } from '@/utils/ai/agent/contextBudget'

const COMPACT_PERCENT = Math.round(COMPACT_THRESHOLD * 100)
const RING_LENGTH = 2 * Math.PI * 5.5

interface BreakdownRow {
  key: string
  labelKey: string
  value: string
}

export default defineComponent({
  name: 'AgentContextMeter',
  props: {
    tokens: {
      type: Number,
      default: 0,
    },
    window: {
      type: Number,
      default: 0,
    },
    estimated: {
      type: Boolean,
      default: true,
    },
    usage: {
      type: Object as PropType<AgentContextUsage | null>,
      default: null,
    },
    canCompact: {
      type: Boolean,
      default: false,
    },
    compacting: {
      type: Boolean,
      default: false,
    },
    busy: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['compact-now'],
  data() {
    return {
      compactPercent: COMPACT_PERCENT,
      visible: false,
    }
  },
  computed: {
    percent(): number {
      return contextPercent(this.tokens, this.window)
    },
    ringDash(): string {
      return `${(this.percent / 100) * RING_LENGTH} ${RING_LENGTH}`
    },
    usedLabel(): string {
      const approx = this.estimated ? (this.$t('agent.contextApprox') as string) : ''
      return `${approx}${formatTokens(this.tokens)}`
    },
    formattedTotal(): string {
      return `${this.usedLabel} / ${formatTokens(this.window)}`
    },
    contextUsageText(): string {
      return this.$t('agent.contextUsage', {
        used: this.usedLabel,
        total: formatTokens(this.window),
        percent: this.percent,
      }) as string
    },
    breakdownRows(): BreakdownRow[] {
      if (!this.usage || this.estimated) return []
      const items: Array<{ key: string; labelKey: string; count?: number; skipZero?: boolean }> = [
        { key: 'input', labelKey: 'agent.contextCard.input', count: this.usage.inputTokens },
        { key: 'output', labelKey: 'agent.contextCard.output', count: this.usage.outputTokens },
        {
          key: 'reasoning',
          labelKey: 'agent.contextCard.reasoning',
          count: this.usage.reasoningTokens,
          skipZero: true,
        },
        { key: 'cached', labelKey: 'agent.contextCard.cached', count: this.usage.cachedInputTokens, skipZero: true },
      ]
      return items
        .filter((item) => typeof item.count === 'number' && (!item.skipZero || item.count > 0))
        .map((item) => ({ key: item.key, labelKey: item.labelKey, value: formatTokens(item.count as number) }))
    },
  },
  methods: {
    compactNow(): void {
      this.visible = false
      this.$emit('compact-now')
    },
  },
})
</script>

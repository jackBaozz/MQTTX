<template>
  <agent-step-group
    v-if="block.kind === 'steps'"
    :steps="block.steps"
    :connection-names="connectionNames"
    @view="$emit('view', $event)"
  />
  <div v-else-if="block.kind === 'credentials'" class="credential-status">
    <span class="st" :class="block.state" aria-hidden="true">
      <el-icon v-if="block.state === 'done'" class="el-icon-check"><el-icon-check /></el-icon>
      <el-icon v-else-if="block.state === 'denied'" class="el-icon-circle-close"><el-icon-circle-close /></el-icon>
      <el-icon v-else-if="block.state === 'running'" class="is-loading el-icon-loading"><el-icon-loading /></el-icon>
      <el-icon v-else class="el-icon-close"><el-icon-close /></el-icon>
    </span>
    {{ $t('agent.credentialCard.' + block.state) }}
  </div>
  <agent-approval-card
    v-else-if="block.kind === 'approval'"
    :part="block.part"
    :connection-names="connectionNames"
    :pending-count="block.pendingCount || 1"
    @decide="$emit('approve', { toolCallId: block.part.toolCallId, decision: $event })"
  />
  <div v-else-if="block.kind === 'stepLimit'" class="notice">
    <el-icon class="el-icon-video-pause"><el-icon-video-pause /></el-icon>
    {{ $t('agent.pausedAfterSteps', { n: block.steps }) }}
    <button class="btn" type="button" @click="$emit('continue')">{{ $t('agent.continue') }}</button>
  </div>
  <agent-thinking
    v-else-if="block.kind === 'reasoning'"
    :reasoning="block.part.text"
    :is-streaming="block.streaming"
    :started-at="block.part.startedAt"
    :finished-at="block.part.finishedAt"
  />
  <agent-file-card v-else-if="block.kind === 'file'" :part="block.part" />
  <message-render
    v-else
    :content="block.content"
    :streaming="Boolean(block.streaming)"
    :copy-text="$t('common.copy')"
    :copied-text="$t('common.copied')"
  />
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import AgentStepGroup from './AgentStepGroup.vue'
import AgentApprovalCard from './AgentApprovalCard.vue'
import AgentThinking from './AgentThinking.vue'
import AgentFileCard from './AgentFileCard.vue'
import MessageRender from './MessageRender.vue'

export default defineComponent({
  name: 'BlockRender',
  components: { AgentStepGroup, AgentApprovalCard, AgentThinking, AgentFileCard, MessageRender },
  props: {
    block: {
      type: Object as PropType<any>,
      required: true,
    },
    connectionNames: {
      type: Object as PropType<Record<string, string>>,
      default: () => ({}),
    },
  },
  emits: ['view', 'approve', 'continue'],
})
</script>

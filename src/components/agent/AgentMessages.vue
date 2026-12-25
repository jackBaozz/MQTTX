<template>
  <div
    ref="scroll"
    class="messages"
    @scroll.passive="onScroll"
    @wheel.passive="onWheel"
    @touchstart.passive="onTouchStart"
  >
    <agent-welcome
      v-if="messages.length === 0 && !isSending && !streamingMessage"
      @suggest="$emit('suggest', $event)"
    />

    <div ref="column" class="column conversation">
      <template v-for="message in messages" :key="message.id">
        <div v-if="message.role === 'user'" class="turn-user">
          <div class="user-message">
            <div v-if="skillsOf(message).length" class="user-skills">
              <span
                v-for="(skill, skillIndex) in skillsOf(message)"
                :key="skillIndex"
                class="user-skill"
                data-test="skill-chip"
              >
                <el-icon v-if="skillIcon(skill).startsWith('el-icon-')" class="chip-ico" :class="skillIcon(skill)">
                  <component :is="skillIcon(skill)" />
                </el-icon>
                <i v-else class="chip-ico" :class="skillIcon(skill)"></i>
                <span class="chip-name" :title="skillChipLabel(skill)">{{ skillChipLabel(skill) }}</span>
              </span>
            </div>
            <div v-if="connectionsOf(message).length" class="user-skills">
              <span
                v-for="(connection, connectionIndex) in connectionsOf(message)"
                :key="connectionIndex"
                class="user-mention"
                :class="{ openable: connectionExists(connection), gone: !connectionExists(connection) }"
                :title="connectionExists(connection) ? '' : $t('agent.mentions.gone')"
                data-test="connection-chip"
                @click="openConnection(connection)"
              >
                <span class="chip-dot" :class="{ off: !connectionConnected(connection) }"></span>
                <span class="chip-name" :title="connectionChipLabel(connection)"
                  ><span class="chip-at">@</span>{{ connectionChipLabel(connection) }}</span
                >
              </span>
            </div>
            <div v-if="attachmentsOf(message).length" class="user-attachments">
              <template v-for="(attachment, attachmentIndex) in attachmentsOf(message)" :key="attachmentIndex">
                <img
                  v-if="attachment.kind === 'image' && imageUrl(attachment)"
                  class="user-image"
                  :src="imageUrl(attachment)"
                  :alt="attachment.name"
                  @click="openImage(attachment)"
                />
                <span v-else-if="attachment.kind === 'image'" class="user-image-missing">{{
                  $t('agent.fileCard.missing')
                }}</span>
                <span
                  v-else
                  class="user-file"
                  :class="`kind-${attachment.kind}`"
                  :title="attachment.path || attachment.name"
                >
                  <span class="user-file-name">{{ attachment.name }}</span>
                  <span class="user-file-size">{{ formatSize(attachment.size) }}</span>
                </span>
              </template>
            </div>
            <div v-if="message.content" class="bubble">{{ message.content }}</div>
            <div v-if="message.content" class="msg-actions user-actions">
              <button
                type="button"
                class="icon-btn"
                :class="{ copied: copiedMessageId === message.id }"
                :data-tip="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                :aria-label="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                @click="copyUser(message)"
              >
                <el-icon v-if="copiedMessageId === message.id" class="el-icon-check"><el-icon-check /></el-icon>
                <i v-else class="iconfont icon-copy"></i>
              </button>
            </div>
          </div>
        </div>
        <div v-else-if="message.role === 'assistant'" class="turn-agent">
          <div class="avatar"><agent-icon :size="16" colored /></div>
          <div class="agent-content">
            <block-render
              v-for="(block, index) in blocksOf(message)"
              :key="index"
              :block="block"
              :connection-names="connectionNames"
              @approve="$emit('approve', $event)"
              @continue="$emit('continue')"
              @view="$emit('view', $event)"
            />
            <div class="msg-actions" :class="{ always: message === lastAssistant }">
              <button
                type="button"
                class="icon-btn"
                :class="{ copied: copiedMessageId === message.id }"
                :data-tip="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                :aria-label="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                @click="copy(message)"
              >
                <el-icon v-if="copiedMessageId === message.id" class="el-icon-check"><el-icon-check /></el-icon>
                <i v-else class="iconfont icon-copy"></i>
              </button>
              <button
                v-if="message === lastAssistant"
                type="button"
                class="icon-btn"
                :data-tip="$t('agent.regenerate')"
                :aria-label="$t('agent.regenerate')"
                @click="$emit('regenerate')"
              >
                <i class="iconfont icon-refresh"></i>
              </button>
            </div>
          </div>
        </div>
        <div v-else-if="compactionOf(message)" class="compaction" data-test="compaction">
          <button
            type="button"
            class="compaction-head"
            :aria-expanded="String(expandedCompaction === message.id)"
            @click="toggleCompaction(message.id)"
          >
            <span class="rule"></span>
            <span class="label">
              <el-icon class="el-icon-collection-tag compaction-ico" aria-hidden="true">
                <el-icon-collection-tag />
              </el-icon>
              {{ $t('agent.compacted') }}
              <el-icon :class="expandedCompaction === message.id ? 'el-icon-arrow-up' : 'el-icon-arrow-down'">
                <component :is="expandedCompaction === message.id ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" />
              </el-icon>
            </span>
            <span class="rule"></span>
          </button>
          <p v-if="expandedCompaction === message.id" class="compaction-summary">
            {{ compactionOf(message)?.summary }}
          </p>
        </div>
      </template>

      <div v-if="compacting" class="turn-agent" data-test="compacting">
        <div class="avatar"><agent-icon :size="16" colored /></div>
        <div class="agent-content">
          <div class="thinking">
            <el-icon class="is-loading el-icon-loading"><el-icon-loading /></el-icon>
            <span class="shimmer">{{ $t('agent.compacting') }}</span>
          </div>
        </div>
      </div>

      <div v-if="!compacting && (isSending || streamingBlocks.length)" class="turn-agent is-streaming">
        <div class="avatar"><agent-icon :size="16" colored /></div>
        <div class="agent-content">
          <agent-thinking
            v-if="isSending && !hasReasoningPart(streamingMessage)"
            :reasoning="''"
            :is-streaming="true"
          />
          <block-render
            v-for="(block, index) in streamingBlocks"
            :key="index"
            :block="block"
            :connection-names="connectionNames"
            @approve="$emit('approve', $event)"
            @continue="$emit('continue')"
            @view="$emit('view', $event)"
          />
        </div>
      </div>

      <div v-if="errorMessage" class="error-block">
        <span class="ico">
          <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
        </span>
        <div class="msg-text">
          <b>{{ $t('agent.requestFailed') }}</b
          >{{ errorMessage }}
        </div>
        <button class="btn" type="button" @click="$emit('retry')">{{ $t('agent.retry') }}</button>
      </div>
    </div>

    <transition name="agent-jump">
      <button
        v-if="showJump"
        type="button"
        class="jump"
        :class="{ 'has-activity': Boolean(streamingMessage || isSending) }"
        :aria-label="$t('agent.jumpToLatest')"
        :title="$t('agent.jumpToLatest')"
        @click="jumpToBottom"
      >
        <el-icon class="el-icon-arrow-down"><el-icon-arrow-down /></el-icon>
      </button>
    </transition>
  </div>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { mapGetters } from 'vuex'
import fs from 'fs'
import { shell } from '@electron/remote'
import {
  AgentAttachmentPart,
  AgentCompactionPart,
  AgentConnectionPart,
  AgentMessage,
  AgentSkillPart,
} from '@/types/agent'
import { formatBytes } from '@/utils/formatter'
import { resolveArchiveSync } from '@/utils/ai/agent/files'
import { AgentSkillName, SKILL_ICONS, renderSkillChip } from '@/utils/ai/agent/skills'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'
import { compactionPartOf, getPartsText } from '@/utils/ai/agent/messageParts'
import AgentWelcome from './AgentWelcome.vue'
import AgentThinking from './AgentThinking.vue'
import AgentIcon from './AgentIcon.vue'
import BlockRender from './BlockRender.vue'

const blockCache = new WeakMap<AgentMessage, any[]>()

/**
 * Groups consecutive tool parts so the message renders as thinking / text / steps / approval blocks.
 * A legacy message that stored the whole reply's thinking in one string gets a leading thinking block.
 */
function buildBlocks(message: AgentMessage, streaming = false): any[] {
  const blocks: any[] = []
  const parts = message.parts ?? []
  if (message.reasoning && !parts.some((part) => part.type === 'reasoning')) {
    blocks.push({ kind: 'reasoning', part: { text: message.reasoning }, streaming: false })
  }
  let steps: any[] = []
  let pendingApprovals: any[] = []
  const flush = () => {
    if (steps.length) {
      // A finished save_files shows a file card right after its step group
      const saved = steps.filter((part: any) => part.toolName === 'save_files' && part.state === 'done')
      blocks.push({ kind: 'steps', steps })
      for (const part of saved) blocks.push({ kind: 'file', part })
      steps = []
    }
    if (pendingApprovals.length) {
      blocks.push({ kind: 'approval', part: pendingApprovals[0], pendingCount: pendingApprovals.length })
      pendingApprovals = []
    }
  }
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    const isLast = i === parts.length - 1
    if (part.type === 'text') {
      flush()
      if (part.text) blocks.push({ kind: 'text', content: part.text, streaming: streaming && isLast })
    } else if (part.type === 'reasoning') {
      flush()
      blocks.push({ kind: 'reasoning', part, streaming: streaming && isLast && part.finishedAt === undefined })
    } else if (part.type === 'step-limit') {
      flush()
      blocks.push({ kind: 'stepLimit', steps: part.steps })
    } else if (part.type === 'tool' && part.credentials) {
      // The pending prompt occupies the composer. Only its result belongs in the transcript.
      if (streaming && part.state === 'awaiting-credentials') continue
      flush()
      const stale = !streaming && (part.state === 'awaiting-credentials' || part.state === 'running')
      blocks.push({ kind: 'credentials', state: stale ? 'error' : part.state })
    } else if (part.type === 'tool') {
      steps.push(part)
      if (part.state === 'awaiting-approval') pendingApprovals.push(part)
    }
  }
  flush()
  return blocks
}

const AgentMessages = defineComponent({
  name: 'AgentMessages',
  components: { AgentWelcome, AgentThinking, AgentIcon, BlockRender },
  props: {
    messages: {
      type: Array as PropType<AgentMessage[]>,
      default: () => [],
    },
    streamingMessage: {
      type: Object as PropType<AgentMessage | null>,
      default: null,
    },
    isSending: {
      type: Boolean,
      default: false,
    },
    connectionNames: {
      type: Object as PropType<Record<string, string>>,
      default: () => ({}),
    },
    errorMessage: {
      type: String as PropType<string | null>,
      default: null,
    },
    /** A summary of the older turns is being written before the reply starts */
    compacting: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['suggest', 'approve', 'continue', 'view', 'regenerate', 'retry', 'load-more', 'copy'],
  data() {
    return {
      showJump: false,
      /** Stick-to-bottom lock (inspired by AI Elements Conversation / use-stick-to-bottom) */
      stickToBottom: true,
      imageUrls: {} as Record<string, string>,
      /** Id of the compaction summary the user expanded */
      expandedCompaction: null as string | null,
      /** Id of the message whose copy button recently succeeded */
      copiedMessageId: null as string | null,
      copyTimer: null as number | null,
      resizeObserver: null as ResizeObserver | null,
    }
  },
  computed: {
    /** Live client per connection id, for the state dot of a mentioned connection */
    ...mapGetters(['activeConnection']),
    scrollEl(): HTMLElement {
      return this.$refs.scroll as HTMLElement
    },
    lastAssistant(): AgentMessage | null {
      if (this.streamingMessage || this.isSending) return null
      return [...this.messages].reverse().find((message) => message.role === 'assistant') ?? null
    },
    streamingBlocks(): any[] {
      return this.streamingMessage ? buildBlocks(this.streamingMessage, true) : []
    },
  },
  watch: {
    messages() {
      this.syncImageUrls()
      this.followNewContent()
    },
    streamingMessage() {
      this.followNewContent()
    },
  },
  mounted() {
    this.syncImageUrls()
    const column = this.$refs.column as HTMLElement | undefined
    if (column && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.stickToBottom) {
          const el = this.scrollEl
          if (el) el.scrollTop = el.scrollHeight
        }
      })
      this.resizeObserver.observe(column)
    }
  },
  beforeUnmount() {
    if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
    if (this.resizeObserver) {
      this.resizeObserver.disconnect()
      this.resizeObserver = null
    }
    for (const url of Object.values(this.imageUrls)) {
      if (url) URL.revokeObjectURL(url)
    }
  },
  methods: {
    compactionOf(message: AgentMessage): AgentCompactionPart | undefined {
      return compactionPartOf(message)
    },
    toggleCompaction(id: string): void {
      this.expandedCompaction = this.expandedCompaction === id ? null : id
    },
    blocksOf(message: AgentMessage) {
      // Historical messages never change, so their blocks are built once
      const cached = blockCache.get(message)
      if (cached) return cached
      const blocks = buildBlocks(message, false)
      blockCache.set(message, blocks)
      return blocks
    },
    hasReasoningPart(message: AgentMessage | null): boolean {
      return (message?.parts ?? []).some((part) => part.type === 'reasoning')
    },
    onWheel(event: WheelEvent) {
      // Any deliberate upward scroll immediately releases stick-to-bottom so streaming never fights the user
      if (event.deltaY < 0) {
        this.stickToBottom = false
      }
    },
    onTouchStart() {
      if (!this.isNearBottom(24)) {
        this.stickToBottom = false
      }
    },
    onScroll() {
      const el = this.scrollEl
      if (!el) return
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight
      this.showJump = distance > 160
      if (distance <= 24) {
        this.stickToBottom = true
      } else if (distance > 80) {
        this.stickToBottom = false
      }
      if (el.scrollTop < 40) this.$emit('load-more')
    },
    jumpToBottom() {
      this.stickToBottom = true
      this.scrollToBottom('smooth')
    },
    scrollToBottom(behavior: ScrollBehavior = 'smooth') {
      const el = this.scrollEl
      if (!el) return
      this.stickToBottom = true
      if (behavior === 'auto') {
        el.scrollTop = el.scrollHeight
      } else {
        el.scrollTo({ top: el.scrollHeight, behavior })
      }
      this.showJump = false
    },
    isNearBottom(threshold = 80): boolean {
      const el = this.scrollEl
      return !el || el.scrollHeight - el.scrollTop - el.clientHeight < threshold
    },
    markCopied(messageId: string) {
      this.copiedMessageId = messageId
      if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
      this.copyTimer = window.setTimeout(() => {
        this.copiedMessageId = null
        this.copyTimer = null
      }, 1800)
    },
    copy(message: AgentMessage) {
      const text = getPartsText(message.parts ?? []) || message.content
      this.$emit('copy', text)
      this.markCopied(message.id)
    },
    copyUser(message: AgentMessage) {
      this.$emit('copy', message.content)
      this.markCopied(message.id)
    },
    attachmentsOf(message: AgentMessage): AgentAttachmentPart[] {
      return (message.parts ?? []).filter((part): part is AgentAttachmentPart => part.type === 'attachment')
    },
    skillsOf(message: AgentMessage): AgentSkillPart[] {
      return (message.parts ?? []).filter((part): part is AgentSkillPart => part.type === 'skill')
    },
    connectionsOf(message: AgentMessage): AgentConnectionPart[] {
      return (message.parts ?? []).filter((part): part is AgentConnectionPart => part.type === 'connection')
    },
    /** The connection still exists, so the chip can open it */
    connectionExists(part: AgentConnectionPart): boolean {
      return Boolean(this.connectionNames[part.connectionId])
    },
    /** Live state of the mentioned connection, shown by the chip dot */
    connectionConnected(part: AgentConnectionPart): boolean {
      return isConnectionConnected(this.activeConnection as ActiveConnection, part.connectionId)
    },
    /** The icon the `/` menu shows for this skill, so both chips look the same */
    skillIcon(skill: AgentSkillPart): string {
      return SKILL_ICONS[skill.skill as AgentSkillName] ?? ''
    },
    /** The current name of the connection, falling back to the name stored with the message */
    connectionChipLabel(part: AgentConnectionPart): string {
      return this.connectionNames[part.connectionId] || part.name
    },
    openConnection(part: AgentConnectionPart) {
      if (this.connectionExists(part)) this.$emit('view', part.connectionId)
    },
    skillChipLabel(skill: AgentSkillPart): string {
      return renderSkillChip(skill.skill, (key) => this.$t(key) as string)
    },
    formatSize(size: number): string {
      return formatBytes(size)
    },
    imageUrl(part: AgentAttachmentPart): string {
      return part.relativePath ? this.imageUrls[part.relativePath] ?? '' : ''
    },
    openImage(part: AgentAttachmentPart) {
      if (!part.relativePath) return
      const filePath = resolveArchiveSync(part.relativePath)
      if (filePath) shell.openPath(filePath)
    },
    /** Loads attached images from disk into blob URLs, once per file, and releases the ones no longer shown */
    syncImageUrls() {
      const live = new Set<string>()
      for (const message of this.messages) {
        for (const part of this.attachmentsOf(message)) {
          if (part.kind !== 'image' || !part.relativePath) continue
          live.add(part.relativePath)
          if (this.imageUrls[part.relativePath] !== undefined) continue
          const filePath = resolveArchiveSync(part.relativePath)
          let url = ''
          if (filePath) {
            try {
              const data = new Uint8Array(fs.readFileSync(filePath))
              url = URL.createObjectURL(new Blob([data], { type: part.mediaType || 'image/png' }))
            } catch {
              url = ''
            }
          }
          this.imageUrls[part.relativePath] = url
        }
      }
      for (const path of Object.keys(this.imageUrls)) {
        if (live.has(path)) continue
        const url = this.imageUrls[path]
        if (url) URL.revokeObjectURL(url)
        delete this.imageUrls[path]
      }
    },
    /** Follows growing content instantaneously when locked to bottom, avoiding smooth-scroll jitter during streaming */
    followNewContent() {
      if (!this.stickToBottom) return
      this.$nextTick(() => {
        if (this.stickToBottom) this.scrollToBottom('auto')
      })
    },
  },
})

export default Object.assign(AgentMessages, { buildBlocks, blockCache })
</script>

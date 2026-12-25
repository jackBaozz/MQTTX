<template>
  <header class="agent-header">
    <div class="title">
      <button
        v-if="mode === 'full'"
        type="button"
        class="icon-btn"
        :data-tip="sidebarCollapsed ? $t('agent.showSidebar') : $t('agent.hideSidebar')"
        :aria-label="sidebarCollapsed ? $t('agent.showSidebar') : $t('agent.hideSidebar')"
        @click="$emit('toggle-sidebar')"
      >
        <i :class="sidebarCollapsed ? 'iconfont icon-show-connections' : 'iconfont icon-hide-connections'"></i>
      </button>
      <strong>MQTTX Agent</strong>
      <span
        v-if="mode === 'full' && conversationTitle"
        class="conv-title"
        :title="conversationTitle"
        @dblclick="$emit('rename')"
        >{{ conversationTitle }}</span
      >
    </div>
    <div class="actions">
      <button
        v-if="canExport"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.exportMarkdown')"
        :aria-label="$t('agent.exportMarkdown')"
        data-test="export-markdown"
        @click="$emit('export')"
      >
        <el-icon class="el-icon-download"><el-icon-download /></el-icon>
      </button>
      <button
        v-if="mode === 'float'"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.history')"
        :aria-label="$t('agent.history')"
        @click.stop="$emit('history')"
      >
        <el-icon class="el-icon-time"><el-icon-time /></el-icon>
      </button>
      <button
        v-if="mode === 'float' || sidebarCollapsed"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.newChat')"
        :aria-label="$t('agent.newChat')"
        @click="$emit('new-chat')"
      >
        <el-icon class="el-icon-chat-dot-square"><el-icon-chat-dot-square /></el-icon>
      </button>
      <button
        type="button"
        class="icon-btn"
        :data-tip="mode === 'full' ? $t('agent.exitFullScreen') : $t('agent.fullScreen')"
        :aria-label="mode === 'full' ? $t('agent.exitFullScreen') : $t('agent.fullScreen')"
        @click="$emit('toggle-full')"
      >
        <!-- Element has no exit icon, so both are drawn: corners pointing out to enter, in to exit -->
        <svg class="full-screen-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            :d="
              mode === 'full'
                ? 'M5.5 1.5v4h-4M10.5 1.5v4h4M10.5 14.5v-4h4M5.5 14.5v-4h-4'
                : 'M1.5 5.5v-4h4M14.5 5.5v-4h-4M14.5 10.5v4h-4M1.5 10.5v4h4'
            "
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
          />
        </svg>
      </button>
      <button
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.close')"
        :aria-label="$t('agent.close')"
        @click="$emit('close')"
      >
        <el-icon class="el-icon-close"><el-icon-close /></el-icon>
      </button>
    </div>
  </header>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'

export default defineComponent({
  name: 'AgentHeader',
  props: {
    mode: {
      type: String as PropType<'float' | 'full'>,
      default: 'float',
    },
    conversationTitle: {
      type: String,
      default: '',
    },
    sidebarCollapsed: {
      type: Boolean,
      default: false,
    },
    canExport: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['toggle-sidebar', 'rename', 'export', 'history', 'new-chat', 'toggle-full', 'close'],
})
</script>

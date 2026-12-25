<template>
  <div class="mcp-call-block">
    <div class="mcp-call-header" @click="toggleExpanded">
      <el-icon class="is-loading el-icon-loading"><el-icon-loading /></el-icon>
      <span>{{ $t('agent.mcpCalling') }}</span>
      <span class="server-name" v-if="serverName">{{ serverName }}</span>
      <span class="separator" v-if="serverName && toolName"> - </span>
      <span class="tool-name" v-if="toolName">{{ toolName }}</span>
      <el-icon :class="expanded ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" class="expand-icon">
        <component :is="expanded ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" />
      </el-icon>
    </div>
    <div class="mcp-call-content" v-if="expanded">
      <pre><code>{{ content }}</code></pre>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'

export default defineComponent({
  name: 'MCPCallCard',
  props: {
    content: {
      type: String,
      required: true,
    },
  },
  data() {
    return {
      expanded: false,
    }
  },
  computed: {
    serverName(): string {
      try {
        const serverMatch = this.content.match(/"server"\s*:\s*"([^"]+)"/)
        return serverMatch ? serverMatch[1] : ''
      } catch (error) {
        console.error('Failed to extract server name:', error)
        return ''
      }
    },
    toolName(): string {
      try {
        const toolMatch = this.content.match(/"tool"\s*:\s*"([^"]+)"/)
        return toolMatch ? toolMatch[1] : ''
      } catch (error) {
        console.error('Failed to extract tool name:', error)
        return ''
      }
    },
  },
  methods: {
    toggleExpanded() {
      this.expanded = !this.expanded
    },
  },
})
</script>

<style lang="scss">
.mcp-call-block {
  background-color: var(--color-bg-primary);
  border-radius: 8px;
  padding: 0;
  margin: 12px 0;
  border: 1px solid var(--color-border-default);

  .mcp-call-header {
    display: flex;
    align-items: center;
    padding: 12px 16px;
    cursor: pointer;
    i {
      margin-right: 8px;
      color: var(--color-text-light);
      font-size: 14px;

      &.expand-icon {
        margin-right: 0;
        margin-left: auto;
      }
    }

    span {
      font-size: 14px;
      color: var(--color-text-light);

      &.server-name {
        margin-left: 5px;
      }

      &.separator {
        margin: 0 6px;
      }
    }
  }

  .mcp-call-content {
    padding: 0 16px 16px;
    pre {
      margin: 0;
      white-space: pre-wrap;
      word-wrap: break-word;
      background-color: transparent;
      padding: 0 !important;
      border-radius: 0;
      font-size: 14px;
      color: var(--color-text-default);
    }
    code {
      font-family: Menlo, Monaco, 'Courier New', monospace;
      background-color: transparent;
    }
  }
}
</style>

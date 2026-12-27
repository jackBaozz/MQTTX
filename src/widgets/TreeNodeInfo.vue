<template>
  <div class="tree-node-info">
    <!-- Base node -->
    <div v-if="isBaseNode" class="tree-node-info-title">
      <template v-for="(item, index) in connectionInfoItems" :key="index">
        <div>{{ item.label }}</div>
        <div
          class="node-info-item copyable-box"
          :title="String($t('common.copyTarget', { target: item.label }))"
          @click="copyValue(item.value, String(item.label))"
        >
          <span class="copyable-text">{{ item.value }}</span>
          <i class="iconfont icon-copy copy-icon" aria-hidden="true"></i>
        </div>
      </template>
    </div>
    <!-- Full Topic (shown for all nodes except the base node) -->
    <template v-else>
      <div>{{ $t('connections.fullTopic') }}</div>
      <el-tooltip
        :effect="currentTheme !== 'light' ? 'light' : 'dark'"
        :disabled="fullTopicPath.length < 25"
        placement="top"
        :content="fullTopicPath"
        :show-after="500"
      >
        <div
          ref="topicPath"
          class="node-info-item copyable-box ellipsis"
          :title="String($t('common.copyTarget', { target: $t('connections.fullTopic') }))"
          @click="copyValue(fullTopicPath, String($t('connections.fullTopic')))"
        >
          <span class="copyable-text">{{ fullTopicPath }}</span>
          <i class="iconfont icon-copy copy-icon" aria-hidden="true"></i>
        </div>
      </el-tooltip>
    </template>
    <!-- Topic node without payload -->
    <div v-if="!node.message || (node.message && checkPayloadEmpty(node.message.payload))">
      <template v-if="node.subTopicCount === 0 && node.messageCount > 0">
        <el-alert class="no-payload-alert" type="warning" :closable="false">{{
          $t('viewer.noPayloadFromTopicNode')
        }}</el-alert>
      </template>
    </div>
    <!-- Sub topics section -->
    <div v-if="node.subTopicCount > 0">
      <div>
        {{ $t('connections.subTopics') }} ({{ node.subTopicCount }} ·
        {{ $tc('viewer.levelCount', subTopicLevels, { count: subTopicLevels }) }})
      </div>
      <div class="mt-2">
        <el-tag
          v-for="child in visibleSubTopics"
          :key="child.id"
          type="info"
          size="small"
          class="mr-2 mb-2"
          disable-transitions
        >
          {{ displayTopicLevelLabel(child.label) }}
        </el-tag>
        <div v-if="hiddenSubTopicsCount > 0" class="more-sub-topics">
          {{ $tc('viewer.moreSubTopics', hiddenSubTopicsCount, { count: hiddenSubTopicsCount }) }}
        </div>
      </div>
    </div>
    <!-- Topic node with payload -->
    <div v-if="node.message && !checkPayloadEmpty(node.message.payload)">
      <div>{{ $t('connections.receivedTime') }}</div>
      <div
        class="node-info-item copyable-box"
        :title="String($t('common.copyTarget', { target: $t('connections.receivedTime') }))"
        @click="copyValue(String(node.message.createAt), String($t('connections.receivedTime')))"
      >
        <span class="copyable-text">{{ node.message.createAt }}</span>
        <i class="iconfont icon-copy copy-icon" aria-hidden="true"></i>
      </div>
      <div class="flex justify-between payload-header">
        <span
          >Payload
          <el-tag v-if="node.message.retain" type="info" size="small">{{ $t('connections.retained') }}</el-tag></span
        >
        <span class="payload-meta">
          <span>QoS: {{ node.message.qos }}</span>
          <el-tooltip
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            placement="top"
            :content="$t('common.copyTarget', { target: 'Payload' })"
            :show-after="500"
          >
            <i class="iconfont icon-copy copy-icon" @click="copyPayload"></i>
          </el-tooltip>
        </span>
      </div>
      <pre
        class="payload-container mt-2 mb-2"
      ><code :class="`language-${payloadFormat}`" v-html="latestMessage"></code></pre>
      <MqttProperties
        v-if="node.message.properties"
        class="tree-node-info-mqtt-properties"
        :show-colon="false"
        :properties="node.message.properties"
      />
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { mapGetters } from 'vuex'
import { displayTopicLevelLabel, findFullTopicPath, isPayloadEmpty } from '@/utils/topicTree'
import Prism from '@/utils/prism'
import { jsonStringify, jsonParse } from '@/utils/jsonUtils'
import { isXML, escapeXmlForHtml } from '@/utils/xmlUtils'
import { escapeHtml } from '@/utils/highlightSearch'
import MqttProperties from '@/components/MqttProperties.vue'

const MAX_SUB_TOPICS = 100
// Above this size the Prism pass and json-bigint round-trip cost more than
// they are worth for an info pane; plain escaped text renders instantly.
const HIGHLIGHT_MAX_LENGTH = 16 * 1024

export default defineComponent({
  name: 'TreeNodeInfo',
  components: {
    MqttProperties,
  },
  props: {
    node: {
      type: Object as PropType<TopicTreeNode>,
      required: true,
    },
    treeData: {
      type: Array as PropType<TopicTreeNode[]>,
      required: true,
    },
  },
  computed: {
    ...mapGetters(['currentTheme']),
    isBaseNode(): boolean {
      return this.node.connectionInfo !== undefined
    },
    latestMessage(): string {
      const payload = this.node.message?.payload || ''
      if (payload.length > HIGHLIGHT_MAX_LENGTH) {
        return escapeHtml(payload.toString())
      }
      if (this.payloadFormat === 'json') {
        return escapeHtml(jsonStringify(jsonParse(payload.toString()), null, 2))
      }
      if (this.payloadFormat === 'xml') {
        // Escape HTML entities for XML content
        return escapeXmlForHtml(payload.toString())
      }
      return escapeHtml(payload.toString())
    },
    payloadFormat(): string {
      try {
        const message = this.node.message?.payload || ''
        const messageStr = message.toString()

        JSON.parse(messageStr)
        return 'json'
      } catch (e) {
        const message = this.node.message?.payload || ''
        const messageStr = message.toString()
        if (isXML(messageStr)) {
          return 'xml'
        }
        return 'plaintext'
      }
    },
    fullTopicPath(): string {
      const path = findFullTopicPath(this.treeData, this.node.id)
      if (path !== null) {
        return path === '' ? '/' : path
      }
      return this.node.message?.topic || ''
    },
    subTopics(): TopicTreeNode[] {
      return this.node.children ?? []
    },
    visibleSubTopics(): TopicTreeNode[] {
      return this.subTopics.slice(0, MAX_SUB_TOPICS)
    },
    hiddenSubTopicsCount(): number {
      return Math.max(this.subTopics.length - MAX_SUB_TOPICS, 0)
    },
    subTopicLevels(): number {
      let levels = 0
      const walk = (nodes: TopicTreeNode[], depth: number) => {
        for (const child of nodes) {
          if (depth > levels) levels = depth
          if (child.children && child.children.length > 0) {
            walk(child.children, depth + 1)
          }
        }
      }
      walk(this.subTopics, 1)
      return levels
    },
    connectionInfoItems() {
      if (!this.node.connectionInfo) return []
      const { name, clientId } = this.node.connectionInfo
      return [
        { label: this.$t('connections.name'), value: name },
        { label: this.$t('connections.brokerIP'), value: this.getFullHost(this.node.connectionInfo) },
        { label: 'Client ID', value: clientId },
      ]
    },
  },
  mounted() {
    this.highlightPayload()
  },
  updated() {
    this.highlightPayload()
  },
  methods: {
    highlightPayload() {
      if ((this.node.message?.payload || '').length <= HIGHLIGHT_MAX_LENGTH) {
        this.$nextTick(() => {
          if (this.$el instanceof HTMLElement) {
            Prism.highlightAllUnder(this.$el)
          }
        })
      }
    },
    getFullHost(connectionInfo: ConnectionModel) {
      const { protocol, host, port, path } = connectionInfo
      let fullHost = `${protocol}://${host}:${port}`
      if (protocol && ['ws', 'wss'].includes(protocol) && path) {
        fullHost += `${path}`
      }
      return fullHost
    },
    checkPayloadEmpty(payload: string | Buffer | null | undefined): boolean {
      return isPayloadEmpty(payload)
    },
    displayTopicLevelLabel,
    copyPayload(): void {
      const payload = this.node.message?.payload
      if (payload === undefined || payload === null) return
      this.copyValue(payload.toString(), 'Payload')
    },
    copyValue(text: string, target?: string): void {
      if (!text) return
      this.$copyText(text)
        .then(() => {
          this.$message.success(
            target ? String(this.$t('common.copyTargetSuccess', { target })) : String(this.$t('common.copySuccess')),
          )
        })
        .catch(() => {
          this.$message.error(
            target ? String(this.$t('common.copyTargetFailed', { target })) : String(this.$t('common.copyFailed')),
          )
        })
    },
  },
})
</script>

<style lang="scss">
.tree-node-info {
  .el-tag.el-tag--info {
    color: var(--color-text-default);
  }
  .node-info-item {
    background-color: var(--color-bg-select_lang);
    padding: 6px 12px;
    margin: 6px 0 12px 0;
    border-radius: 8px;
    word-break: break-all;
    overflow-wrap: break-word;
  }
  .node-info-item.ellipsis {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    word-break: normal;
  }
  .copyable-box {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      box-shadow 0.15s ease;
    .copyable-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    &:not(.ellipsis) .copyable-text {
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .copy-icon {
      flex-shrink: 0;
      font-size: 13px;
      color: var(--color-text-light);
      transition: color 0.15s ease;
    }
    &:hover .copy-icon {
      color: var(--color-main-green);
    }
  }
  .copy-icon {
    cursor: pointer;
    &:hover {
      color: var(--color-main-green);
    }
  }
  .payload-header {
    align-items: center;
  }
  .payload-meta {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }
  .more-sub-topics {
    color: var(--color-text-light);
  }
  .no-payload-alert {
    padding: 6px 12px;
    .el-alert__content {
      padding: 0;
    }
  }
  .payload-container {
    max-height: 320px;
    overflow-y: auto;
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    width: 100%;
    pre {
      margin: 0;
      white-space: pre-wrap;
      word-wrap: break-word;
    }
  }
  .mqtt-properties.tree-node-info-mqtt-properties {
    margin-top: 12px;
    .properties {
      .property-item {
        display: flex;
        flex-direction: column;
        margin: 6px 0 12px 0;
        .value {
          background-color: var(--color-bg-select_lang);
          padding: 6px 12px;
          border-radius: 8px;
          margin-top: 6px;
        }
      }
      &.user-properties {
        .editor-header {
          margin-bottom: 6px;
        }
        .el-textarea.is-disabled .el-textarea__inner {
          color: var(--color-text-default);
          border: 1px solid var(--color-border-default);
        }
      }
    }
  }
}
</style>

<template>
  <div ref="msgLeftItem" class="msg-left-item">
    <div v-if="functionName || schemaName" class="msg-tag">
      <el-tag size="small">
        <span>&nbsp;{{ $t('connections.usedScript') }}</span>
        <span v-if="functionName"
          >&nbsp;<b>{{ functionName }}</b
          >&nbsp;{{ $t('script.functionName') }}&nbsp;</span
        >
        <span v-if="functionName && schemaName">{{ $t('connections.usedScriptAnd') }}</span
        ><span v-if="schemaName"
          >&nbsp;<b>{{ schemaName }}</b
          >&nbsp;{{ $t('script.schemaName') }}&nbsp;</span
        ></el-tag
      >
    </div>
    <div v-if="msgError" class="msg-tag">
      <el-tag type="danger" size="small">
        <span>{{ msgError }}</span>
        <span v-if="batch && msgError === 'BATCH_LIMIT_EXCEEDED'"> · {{ $t('connections.batchLimitUnparsed') }}</span>
      </el-tag>
    </div>
    <span
      class="topic-color"
      :style="{
        background: color,
        height: topicColorStyle.height,
        top: topicColorStyle.top,
      }"
    >
    </span>
    <div ref="leftPayload" class="left-payload payload" @contextmenu.prevent="customMenu($event)">
      <p class="left-info">
        <span class="topic" :title="batch && batch.carrier === 'topic' ? topic : undefined"
          >Topic: <span v-if="searchParams.topic" v-html="highlightedTopic"></span
          ><template v-else>{{ displayedTopic }}</template></span
        >
        <span class="qos">QoS: {{ qos }}</span>
        <el-tag v-if="batch" class="batch-tag" type="info" size="small">Batch × {{ batch.count || 0 }}</el-tag>
        <el-tag
          v-if="gzipDecompressed"
          class="gzip-tag"
          type="info"
          size="small"
          :title="$t('connections.gzipDecompressed')"
          >GZIP</el-tag
        >
        <span v-if="retain" class="retain">{{ $t('connections.retained') }}</span>
      </p>
      <MqttProperties v-if="hasProperties" class="meta" :properties="properties" direction="left" />
      <template v-if="batch">
        <div v-if="batch.error" class="batch-error-preview">
          <p class="batch-notice">{{ $t('connections.batchRejectedPreview') }}</p>
          <pre class="batch-hex">{{ payload }}</pre>
          <p v-if="payload.length / 2 < payloadBytes" class="batch-preview-note">
            {{
              $t('connections.batchHexPreview', {
                saved: formatBytes(payload.length / 2),
                total: formatBytes(payloadBytes),
              })
            }}
          </p>
        </div>
        <BatchItems
          v-else
          :items="batchItems"
          :count="batch.count"
          :summary="Boolean(batch.summary)"
          direction="left"
          @view-all="handleShowFullMsg"
        />
        <p v-if="conversionFallback" class="batch-notice">{{ $t('connections.batchConversionFallback') }}</p>
      </template>
      <template v-else-if="isLargeMsg">
        <div class="large-message">
          <pre v-html="highlightedPayloadPreview"></pre>
          <el-tooltip
            placement="bottom"
            :effect="theme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('connections.messageTooLargeToHide')"
          >
            <el-button type="info" plain size="small" class="see-more-btn" @click="handleShowFullMsg()">{{
              $t('common.seeMore')
            }}</el-button>
          </el-tooltip>
        </div>
      </template>
      <template v-else>
        <pre v-if="!shouldHighlight && !searchParams.payload">{{ highlightedPayload }}</pre>
        <pre v-else-if="!shouldHighlight" v-html="highlightedPayload"></pre>
        <pre v-else ref="highlightedCode"><code class="language-json" v-html="prismHighlightedPayload"></code></pre>
      </template>
    </div>
    <p class="left-time time">{{ createAt }}</p>
    <FullMsgDialog
      v-if="showFullMsg"
      v-model:visible="showFullMsg"
      :msgId="msgId"
      :msgType="msgType"
      :batch-items="batch && !batch.error && !batch.summary ? batchItems : undefined"
      :export-text="batch && !batch.error && !batch.summary ? payload : undefined"
      :export-format="batch ? 'json' : undefined"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { mapGetters } from 'vuex'
import { formatBytes } from '@/utils/formatter'
import { StoredBatchItem } from '@/utils/batchPayload'
import FullMsgDialog from './FullMsgDialog.vue'
import BatchItems from './BatchItems.vue'
import Prism from '@/utils/prism'
import { SHOW_MAX_LENGTH, normalizeMaxPayloadDisplaySize } from '@/utils/data'
import MqttProperties from './MqttProperties.vue'
import { highlightSearchTerm, highlightInPrismCode, escapeHtml } from '@/utils/highlightSearch'

// Above this size the Prism tokenizer costs more than the highlight is worth;
// the payload renders as plain (escaped) text instead.
const PRISM_HIGHLIGHT_MAX_LENGTH = 16 * 1024

export default defineComponent({
  name: 'MsgLeftItem',
  components: {
    FullMsgDialog,
    BatchItems,
    MqttProperties,
  },
  props: {
    topic: {
      type: String,
      required: true,
    },
    qos: {
      type: Number,
      required: true,
    },
    payload: {
      type: String,
      required: true,
    },
    createAt: {
      type: String,
      required: true,
    },
    msgId: {
      type: String,
      required: true,
    },
    meta: {
      type: String,
      required: false,
      default: undefined,
    },
    retain: {
      type: Boolean,
      required: false,
      default: false,
    },
    properties: {
      type: Object as PropType<PushPropertiesModel>,
      required: false,
      default: () => ({}),
    },
    color: {
      type: String,
      required: false,
      default: '',
    },
    searchParams: {
      type: Object as PropType<{ topic: string; payload: string }>,
      required: false,
      default: () => ({ topic: '', payload: '' }),
    },
  },
  emits: ['showmenu'],
  data() {
    return {
      showFullMsg: false,
      formatBytes,
    }
  },
  computed: {
    ...mapGetters({
      jsonHighlight: 'jsonHighlight',
      theme: 'currentTheme',
      maxPayloadDisplaySize: 'maxPayloadDisplaySize',
    }),
    // Rendering-time decision (the old mounted() flip caused a second full
    // re-render of every JSON bubble) plus a size cap so a large payload never
    // hits the Prism tokenizer at all.
    shouldHighlight(): boolean {
      return (
        !this.batch &&
        this.jsonHighlight !== false &&
        Boolean(this.payload) &&
        this.payload.length <= PRISM_HIGHLIGHT_MAX_LENGTH &&
        ['JSON', 'CBOR', 'MsgPack'].includes(this.msgType ?? '') &&
        !this.msgError
      )
    },
    parsedMeta() {
      return this.meta ? JSON.parse(this.meta) : undefined
    },
    batch() {
      return this.meta ? this.parsedMeta.batch : undefined
    },
    payloadBytes() {
      return this.meta ? this.parsedMeta.payloadBytes : 0
    },
    conversionFallback(): boolean {
      return Boolean(this.meta && this.parsedMeta.batchConversionFallback)
    },
    batchItems(): StoredBatchItem[] {
      return this.batch && !this.batch.error ? JSON.parse(this.payload) : []
    },
    displayedTopic(): string {
      return this.batch?.carrier === 'topic' ? this.batch.logicalTopic || this.topic : this.topic
    },
    highlightedTopic(): string {
      if (this.searchParams.topic) {
        return highlightSearchTerm(this.displayedTopic, this.searchParams.topic, 'search-highlight')
      }
      return escapeHtml(this.displayedTopic)
    },
    prismHighlightedPayload(): string {
      try {
        return Prism.languages.json
          ? Prism.highlight(this.payload, Prism.languages.json, 'json')
          : escapeHtml(this.payload)
      } catch {
        return escapeHtml(this.payload)
      }
    },
    highlightedPayload(): string {
      if (this.searchParams.payload) {
        return highlightSearchTerm(this.payload, this.searchParams.payload, 'search-highlight')
      }
      if (this.shouldHighlight) {
        // Direct grammar call: highlightAllUnder rescanned the whole component DOM
        // and used the heavier language-js grammar for JSON payloads.
        return this.prismHighlightedPayload
      }
      return this.shouldHighlight ? escapeHtml(this.payload) : this.payload
    },
    highlightedPayloadPreview(): string {
      const preview = this.payload.substr(0, this.showMaxLen)
      if (this.searchParams.payload) {
        return highlightSearchTerm(preview, this.searchParams.payload, 'search-highlight')
      }
      return escapeHtml(preview)
    },
    topicColorStyle() {
      const hasFunctionOrSchema = this.functionName || this.schemaName
      if (!hasFunctionOrSchema && !this.msgError) {
        return { height: 'calc(100% - 38px)', top: '11px' }
      } else if (hasFunctionOrSchema && this.msgError) {
        return { height: 'calc(100% - 78px)', top: '55px' }
      } else {
        return { height: 'calc(100% - 56px)', top: '32px' }
      }
    },
    functionName() {
      return this.meta ? this.parsedMeta.functionName : null
    },
    schemaName() {
      return this.meta ? this.parsedMeta.schemaName : null
    },
    msgType() {
      return this.meta ? this.parsedMeta.msgType : null
    },
    msgError() {
      return this.meta ? this.parsedMeta.msgError : null
    },
    gzipDecompressed() {
      return this.meta ? this.parsedMeta.gzipDecompressed : false
    },
    isLargeMsg() {
      // Dynamic check covers history rows stored before the current display-size
      // setting: a stored `isLargeData` flag alone misses older large payloads.
      return (
        Boolean(this.meta && this.parsedMeta.isLargeData) ||
        this.payload.length >= normalizeMaxPayloadDisplaySize(this.maxPayloadDisplaySize)
      )
    },
    showMaxLen() {
      return SHOW_MAX_LENGTH
    },
    // Most messages carry no MQTT 5 properties: skip mounting the child component.
    hasProperties(): boolean {
      if (!this.properties) return false
      const props = this.properties as { [key: string]: unknown }
      return Object.keys(props).some((key) => props[key] != null)
    },
  },
  mounted() {
    if (this.searchParams.payload) {
      this.applyHighlighting()
    }
  },
  methods: {
    customMenu(event: MouseEvent) {
      this.$emit('showmenu', this.payload, event)
    },
    applyHighlighting() {
      if (!this.shouldHighlight) return
      const codeElement = this.$refs.highlightedCode as HTMLElement
      if (!codeElement) return
      // Always clear first: an emptied search box must remove stale highlights,
      // not just re-apply new ones.
      this.clearHighlights(codeElement)
      if (this.searchParams.payload) {
        highlightInPrismCode(codeElement, this.searchParams.payload, 'search-highlight')
      }
    },
    clearHighlights(element: HTMLElement) {
      const highlights = element.querySelectorAll('.search-highlight')
      highlights.forEach((highlight) => {
        const parent = highlight.parentNode
        if (parent) {
          parent.replaceChild(document.createTextNode(highlight.textContent || ''), highlight)
          parent.normalize()
        }
      })
    },
    highlightJSON() {
      // Kept for API compatibility: highlighting is now computed synchronously
      // in `highlightedPayload` / `shouldHighlight`, so no post-mount pass runs.
    },
    handleShowFullMsg() {
      this.showFullMsg = true
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/mixins.scss';

.msg-left-item {
  @include msg-item;
  @include search-highlight;
  text-align: left;
  position: relative;
  // `layout style` (no `paint`): isolates each bubble's layout/style recalculation
  // from its siblings, while still letting the -4px topic color bar and the
  // shadow paint outside this box.
  contain: layout style;
  .msg-tag:nth-child(2) {
    margin-top: 2px;
  }
  .topic-color {
    height: calc(100% - 62px);
    display: inline-block;
    width: 4px;
    position: absolute;
    top: 32px;
    border-radius: 8px;
    left: -4px;
  }
  .left-payload {
    background: var(--color-bg-messagebox);
    border-radius: 0px 10px 10px 10px;
    position: relative;
    box-shadow: 0 1px 3px var(--color-shadow-message);
  }
  .left-payload,
  .left-time {
    position: relative;
    right: 0px;
  }

  .batch-error-preview {
    margin-top: 10px;
    color: var(--color-text-tips);
    .batch-hex {
      max-height: 4.8em;
      margin: 0;
      overflow: auto;
      word-break: break-all;
    }
    .batch-preview-note {
      margin-top: 8px;
      font-size: 12px;
    }
  }
}
</style>

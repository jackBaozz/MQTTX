<template>
  <div class="msg-right-item">
    <div v-if="functionName || schemaName">
      <el-tag size="mini">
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
    <div class="right-payload payload" @contextmenu.prevent="customMenu($event)">
      <p class="right-info">
        <span class="topic"
          >Topic: <span v-if="searchParams.topic" v-html="highlightedTopic"></span
          ><template v-else>{{ topic }}</template></span
        >
        <span class="qos">QoS: {{ qos }}</span>
        <el-tag v-if="batch" class="batch-tag" type="info" size="mini">Batch × {{ batch.count }}</el-tag>
      </p>
      <MqttProperties v-if="hasProperties" class="meta" :properties="properties" direction="right" />
      <BatchItems
        v-if="batch"
        :items="batchItems"
        :count="batch.count"
        direction="right"
        @view-all="showFullMsg = true"
      />
      <!-- Published bubbles had no large-message folding: a 512KB~2MB payload
           went straight into the DOM as a single <pre> text node. -->
      <div v-else-if="isLargeMsg" class="large-message">
        <pre v-html="highlightedPayloadPreview"></pre>
        <el-tooltip
          placement="bottom"
          :effect="theme !== 'light' ? 'light' : 'dark'"
          :open-delay="500"
          :content="$t('connections.messageTooLargeToHide')"
        >
          <el-button type="info" plain size="mini" class="see-more-btn" @click="showFullMsg = true">{{
            $t('common.seeMore')
          }}</el-button>
        </el-tooltip>
      </div>
      <pre v-else-if="!searchParams.payload">{{ highlightedPayload }}</pre>
      <pre v-else v-html="highlightedPayload"></pre>
    </div>
    <p class="right-time time">{{ createAt }}</p>
    <FullMsgDialog
      v-if="showFullMsg"
      :visible.sync="showFullMsg"
      :batch-items="batchItems"
      :export-text="payload"
      export-format="txt"
    />
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import MqttProperties from './MqttProperties.vue'
import BatchItems from './BatchItems.vue'
import FullMsgDialog from './FullMsgDialog.vue'
import { getPublishedBatchItems, StoredBatchItem } from '@/utils/batchPayload'
import { highlightSearchTerm, escapeHtml } from '@/utils/highlightSearch'
import { SHOW_MAX_LENGTH, normalizeMaxPayloadDisplaySize } from '@/utils/data'

@Component({
  components: {
    MqttProperties,
    BatchItems,
    FullMsgDialog,
  },
})
export default class MsgRightItem extends Vue {
  @Prop({ required: true }) public topic!: string
  @Prop({ required: true }) public qos!: number
  @Prop({ required: true }) public payload!: string
  @Prop({ required: true }) public createAt!: string
  @Prop({ required: false }) public meta?: string
  @Prop({ required: false, default: () => ({}) }) public properties!: PushPropertiesModel
  @Prop({ required: false, default: () => ({ topic: '', payload: '' }) }) public searchParams!: {
    topic: string
    payload: string
  }

  @Getter('currentTheme') private theme!: Theme
  @Getter('maxPayloadDisplaySize') private maxPayloadDisplaySize!: number

  private showFullMsg = false

  // Published bubbles fold the same way received ones do, judged at render time
  // so rows stored before a threshold change are still covered.
  get isLargeMsg(): boolean {
    return (
      Boolean(this.meta && this.parsedMeta?.isLargeData) ||
      this.payload.length >= normalizeMaxPayloadDisplaySize(this.maxPayloadDisplaySize)
    )
  }

  get highlightedPayloadPreview(): string {
    const preview = this.payload.slice(0, SHOW_MAX_LENGTH)
    if (this.searchParams.payload) {
      return highlightSearchTerm(preview, this.searchParams.payload, 'search-highlight')
    }
    return escapeHtml(preview)
  }

  get batchItems(): StoredBatchItem[] {
    return getPublishedBatchItems(this.payload, this.batch.payloadType || 'Plaintext')
  }

  get highlightedTopic(): string {
    if (this.searchParams.topic) {
      return highlightSearchTerm(this.topic, this.searchParams.topic, 'search-highlight')
    }
    return escapeHtml(this.topic)
  }

  get highlightedPayload(): string {
    if (this.searchParams.payload) {
      return highlightSearchTerm(this.payload, this.searchParams.payload, 'search-highlight')
    }
    return this.payload
  }

  public customMenu(event: MouseEvent) {
    this.$emit('showmenu', this.payload, event)
  }

  get parsedMeta() {
    return this.meta ? JSON.parse(this.meta) : undefined
  }

  get batch() {
    return this.parsedMeta?.batch
  }

  get functionName() {
    return this.parsedMeta?.functionName ?? null
  }

  get schemaName() {
    return this.parsedMeta?.schemaName ?? null
  }

  // Most messages carry no MQTT 5 properties: skip mounting the child component.
  get hasProperties(): boolean {
    if (!this.properties) return false
    const props = this.properties as { [key: string]: unknown }
    return Object.keys(props).some((key) => props[key] != null)
  }
}
</script>

<style lang="scss">
@import '~@/assets/scss/mixins.scss';

.msg-right-item {
  text-align: right;
  @include msg-item;
  // Same isolation as received bubbles; `paint` is left out so the shadow shows.
  contain: layout style;
  .right-payload {
    color: var(--color-text-active);
    background: var(--color-text-right_block);
    border-radius: 10px 0 10px 10px;
    text-align: left;
    box-shadow: 0 1px 3px var(--color-shadow-sendbtn);
  }
  .right-payload,
  .right-time {
    position: relative;
    left: 0px;
  }

  .search-highlight {
    background-color: #ffeb3b !important;
    color: #000 !important;
    padding: 1px 2px;
    border-radius: 2px;
    font-weight: bold;
  }
}
</style>

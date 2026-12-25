<template>
  <div :class="['batch-items', direction]">
    <div v-for="(item, index) in previewItems" :key="index" class="batch-row">
      <span class="batch-index">{{ index + 1 }}</span>
      <span class="batch-content" :title="item.title"
        >{{ item.text
        }}<span v-if="item.binary" class="batch-muted">
          ({{ $t('connections.batchBinary') }}, {{ formatBytes(item.bytes) }})</span
        ></span
      >
    </div>
    <p v-if="summary" class="batch-summary batch-muted">
      {{ $tc('connections.batchSummary', count, { saved: items.length, total: count, bytes: summaryBytes }) }}
    </p>
    <el-button
      v-else-if="items.length > previewItems.length"
      class="see-more-btn"
      type="info"
      plain
      size="small"
      @click="$emit('view-all')"
    >
      {{ $t('common.seeMore') }}
    </el-button>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import {
  BATCH_PREVIEW_ITEMS,
  BATCH_SUMMARY_BYTES,
  StoredBatchItem,
  BatchItemDisplay,
  getBatchItemDisplay,
} from '@/utils/batchPayload'
import { formatBytes } from '@/utils/formatter'

export default defineComponent({
  name: 'BatchItems',
  props: {
    items: {
      type: Array as PropType<StoredBatchItem[]>,
      required: true,
    },
    count: {
      type: Number,
      required: true,
    },
    summary: {
      type: Boolean,
      default: false,
    },
    direction: {
      type: String,
      default: 'left',
    },
  },
  emits: ['view-all'],
  data() {
    return {
      formatBytes,
      summaryBytes: BATCH_SUMMARY_BYTES,
    }
  },
  computed: {
    previewItems(): BatchItemDisplay[] {
      return this.items.slice(0, BATCH_PREVIEW_ITEMS).map(getBatchItemDisplay)
    },
  },
})
</script>

<style lang="scss">
.batch-items {
  margin-top: 10px;
  .batch-row {
    font-family: monospace;
    font-size: 13px;
    line-height: 1.6;
    min-height: 1.6em;
    display: flex;
    gap: 10px;
  }
  .batch-index {
    flex: 0 0 1ch;
    color: var(--color-text-tips);
    text-align: right;
    font-size: 12px;
  }
  .batch-content {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .batch-muted {
    color: var(--color-text-tips);
    font-size: 12px;
  }
  p.batch-summary {
    margin-top: 8px;
    font-family: inherit;
  }
  &.right {
    .batch-index,
    .batch-muted {
      color: var(--color-text-right_info);
    }
  }
}
</style>

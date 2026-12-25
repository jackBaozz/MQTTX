<template>
  <div class="threshold-editor">
    <div class="editor-header">
      <span class="editor-label">{{ $t('viewer.thresholdsType') }}</span>
      <div class="editor-type-row">
        <el-select
          v-model="localThresholdsType"
          size="small"
          class="thresholds-type"
          @change="emitThresholdsTypeChange"
        >
          <el-option :label="$t('viewer.absolute')" value="Absolute" />
          <el-option :label="$t('viewer.percentage')" value="Percentage" />
        </el-select>
        <el-button icon="el-icon-plus" class="btn-props-plus" link @click="addThreshold"></el-button>
      </div>
    </div>
    <div class="editor-rows">
      <div v-for="(threshold, index) in localThresholds" :key="index" class="editor-row">
        <el-input
          type="number"
          v-model.number="threshold.value"
          size="small"
          class="threshold-value"
          :placeholder="$t('viewer.thresholdValue')"
          @input="onThresholdChange"
        />
        <el-color-picker
          v-model="threshold.color"
          size="small"
          color-format="hex"
          class="threshold-color"
          @change="onThresholdChange"
        />
        <el-button icon="el-icon-delete" class="btn-delete" link @click="removeThreshold(index)" />
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'

interface ThresholdItem {
  value: number
  color: string
}

export default defineComponent({
  name: 'ThresholdEditor',
  props: {
    modelValue: {
      type: Array as PropType<ThresholdItem[]>,
      default: () => [],
    },
    thresholdsType: {
      type: String as PropType<'Absolute' | 'Percentage'>,
      default: 'Absolute',
    },
  },
  emits: ['update:modelValue', 'update:thresholdsType'],
  data() {
    return {
      localThresholds: [] as ThresholdItem[],
      localThresholdsType: 'Absolute' as 'Absolute' | 'Percentage',
    }
  },
  watch: {
    modelValue: {
      deep: true,
      immediate: true,
      handler(newValue: ThresholdItem[]) {
        if (JSON.stringify(this.localThresholds) !== JSON.stringify(newValue)) {
          this.localThresholds = [...(newValue || [])]
        }
      },
    },
    thresholdsType: {
      immediate: true,
      handler(newType: 'Absolute' | 'Percentage') {
        this.localThresholdsType = newType
      },
    },
  },
  methods: {
    addThreshold() {
      this.localThresholds.push({ value: 0, color: '#FF0000' })
      this.emitChange()
    },
    removeThreshold(index: number) {
      this.localThresholds.splice(index, 1)
      this.emitChange()
    },
    onThresholdChange() {
      this.emitChange()
    },
    emitThresholdsTypeChange() {
      this.$emit('update:thresholdsType', this.localThresholdsType)
    },
    emitChange() {
      this.$emit('update:modelValue', [...this.localThresholds])
    },
  },
})
</script>

<style lang="scss" scoped>
// Own root class: the shared editor's global rules would flatten this layout.
.threshold-editor {
  // Label above the controls, like the other fields of the form
  .editor-header {
    .editor-type-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .editor-label {
      display: block;
      padding-bottom: 6px;
      font-size: 13px;
      font-weight: 500;
      line-height: 1.4;
      color: var(--color-text-default);
    }

    .thresholds-type {
      flex: 1;
      min-width: 0;
    }
  }

  .editor-rows {
    margin-top: 12px;
  }

  .editor-row {
    display: flex;
    align-items: center;
    gap: 8px;

    &:not(:last-child) {
      margin-bottom: 8px;
    }

    .threshold-value {
      flex: 1;
      min-width: 0;
    }

    .threshold-color {
      flex-shrink: 0;
    }

    .btn-delete {
      flex-shrink: 0;
    }
  }

  .btn-props-plus {
    font-size: 12px;
  }

  .btn-delete {
    color: var(--color-text-light);
  }
}
</style>

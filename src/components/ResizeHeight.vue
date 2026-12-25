<template>
  <div id="resize-height" class="resize-height" @mousedown="handleMousedown"></div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { trackDrag } from '@/utils/trackDrag'

export default defineComponent({
  name: 'ResizeHeight',
  props: {
    modelValue: {
      type: Number,
      required: true,
    },
  },
  emits: ['update:modelValue', 'change'],
  data() {
    return {
      stopResizing: null as (() => void) | null,
    }
  },
  beforeUnmount() {
    this.stopResizing?.()
  },
  methods: {
    handleMousedown(event: MouseEvent) {
      const startValue = this.modelValue
      this.stopResizing = trackDrag(event, (_dx, dy) => {
        const nextValue = startValue - dy
        this.$emit('update:modelValue', nextValue)
        this.$emit('change', nextValue)
      })
    },
  },
})
</script>

<style lang="scss">
.resize-height {
  width: 100%;
  height: 2px;
  cursor: row-resize;
  text-align: center;
  transition: all 0.1s;
  &:hover,
  &:active {
    background-color: var(--color-main-green);
  }
  .el-icon-more {
    position: relative;
    top: -4px;
  }
}
</style>

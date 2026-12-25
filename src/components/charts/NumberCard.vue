<template>
  <el-card class="number-card" shadow="never">
    <div class="value">
      {{ value }}
      <el-icon v-if="icon && icon.startsWith('el-icon-')" :class="['ml-2', icon]">
        <component :is="icon" />
      </el-icon>
      <i v-else-if="icon" :class="['ml-2', icon]"></i>
    </div>
    <div class="label">{{ label }}</div>
  </el-card>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'

export default defineComponent({
  name: 'NumberCard',
  props: {
    value: {
      type: [Number, String] as PropType<number | string>,
      required: true,
    },
    label: {
      type: String,
      required: true,
    },
    icon: {
      type: String,
      default: '',
    },
  },
})
</script>

<style lang="scss" scoped>
.number-card {
  padding: 16px 0px;
  text-align: center;
  border: 0px;

  .value {
    display: inline-flex;
    align-items: center;
    font-size: 24px;
    font-weight: bold;
    color: #fff;
  }

  .label {
    margin-top: 8px;
    font-size: 14px;
    color: #fff;
  }
}
</style>

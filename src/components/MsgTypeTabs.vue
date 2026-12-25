<template>
  <div class="msg-type-tabs">
    <a :class="['msg-type-item', { active: modelValue === 'all' }]" href="javascript:;" @click="changeValue('all')">{{
      $t('connections.all')
    }}</a>
    <a
      :class="['msg-type-item', { active: modelValue === 'received' }]"
      href="javascript:;"
      @click="changeValue('received')"
      >{{ $t('connections.received') }}</a
    >
    <a
      :class="['msg-type-item', { active: modelValue === 'publish' }]"
      href="javascript:;"
      @click="changeValue('publish')"
      >{{ $t('connections.published') }}</a
    >
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'

export default defineComponent({
  name: 'MsgTypeTabs',
  props: {
    modelValue: {
      type: String as PropType<MessageType>,
      default: 'all',
    },
  },
  emits: ['update:modelValue', 'change'],
  methods: {
    changeValue(val: MessageType) {
      this.$emit('update:modelValue', val)
      this.$emit('change', val)
    },
  },
})
</script>

<style lang="scss">
.msg-type-tabs {
  .msg-type-item {
    padding-right: 12px;
    padding-left: 12px;
    color: var(--color-text-default);
    border-right: 1px solid var(--color-border-default);
    font-size: 12px;
    &:last-child {
      border-right: none;
      padding-right: 0px;
    }
    &.active {
      color: var(--color-main-green);
    }
  }
}
</style>

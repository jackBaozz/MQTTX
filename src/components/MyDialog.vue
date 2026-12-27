<template>
  <el-dialog
    :model-value="visible"
    :title="title"
    :width="width"
    :top="top"
    :append-to-body="appendToBody"
    :class="['my-dialog', customClass]"
    :close-on-click-modal="false"
    @update:model-value="$emit('update:visible', $event)"
    @open="open"
    @close="close"
    @keyup.enter="handleEnterEvent"
  >
    <slot></slot>
    <template #footer>
      <div :class="['dialog-footer', { 'has-footer-left': $slots['footer-left'] }]">
        <slot name="footer-left"></slot>
        <el-button class="cancel" link size="small" @click="hideDialog">
          {{ $t('common.cancel') }}
        </el-button>
        <el-button class="confirm-button" link :loading="confirmLoading" :disabled="btnDisabled" @click="confirmClick"
          >{{ confirmBtnText === '' ? $t('common.confirm') : confirmBtnText }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script lang="ts">
import { defineComponent } from 'vue'

export default defineComponent({
  name: 'MyDialog',
  props: {
    // The title name to display
    title: {
      type: String,
      required: true,
    },
    // The width of the dialog
    width: {
      type: String,
      default: '560px',
    },
    // Show dialog
    visible: {
      type: Boolean,
      default: false,
    },
    // Confirm button loading
    confirmLoading: {
      type: Boolean,
      default: false,
    },
    // Dialog confirm button text
    confirmBtnText: {
      type: String,
      default: '',
    },
    // Confirm button disabled status
    btnDisabled: {
      type: Boolean,
      default: false,
    },
    // Dialog margin-top value
    top: {
      type: String,
      default: '15vh',
    },
    // Append dialog element directly to document.body (avoids ancestor stacking-context trapping)
    appendToBody: {
      type: Boolean,
      default: false,
    },
    // Extra class forwarded to Element Plus's el-dialog root element
    customClass: {
      type: String,
      default: '',
    },
  },
  emits: ['confirm', 'open', 'close', 'update:visible', 'keyupEnter'],
  data() {
    return {
      showDialog: this.visible,
    }
  },
  watch: {
    visible(val: boolean) {
      this.showDialog = val
    },
  },
  methods: {
    confirmClick() {
      // Confirm event
      this.$emit('confirm')
    },
    open() {
      // Open the dialog event
      this.$emit('open')
    },
    close() {
      this.$emit('update:visible', false)
      // Close the dialog event
      this.$emit('close')
    },
    hideDialog() {
      // Hide the Dialog event
      this.$emit('update:visible', false)
    },
    handleEnterEvent() {
      // Trigger enter event
      this.$emit('keyupEnter')
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/variable.scss';

.my-dialog {
  .dialog-footer.has-footer-left {
    display: flex;
    align-items: center;
    .cancel {
      margin-left: auto;
    }
  }
  .el-dialog--center .el-dialog__body {
    padding: 32px 24px 0;
  }
  .el-dialog__footer {
    text-align: right !important;
    padding: 14px 24px 20px;
    .el-button.is-link,
    .el-button--text {
      font-size: 14px;
      padding: 4px 0;
      color: var(--color-text-default);
      &:hover,
      &:focus {
        color: var(--color-main-green);
      }
    }
    .el-button.is-link.confirm-button,
    .confirm-button {
      margin-left: 24px;
      color: var(--color-main-green);
      &:hover,
      &:focus {
        color: var(--color-minor-green);
      }
      &.is-disabled,
      &.is-disabled:hover {
        color: var(--color-main-green);
        opacity: 0.5;
      }
    }
    .el-button.is-loading:before {
      background-color: transparent;
    }
  }
}
</style>

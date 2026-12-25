<template>
  <div class="message-viewer-header">
    <el-tooltip
      :effect="theme !== 'light' ? 'light' : 'dark'"
      placement="bottom"
      :show-after="openDelay"
      :content="$t('viewer.olderMessage')"
    >
      <i class="nav-icon nav-left" :class="{ 'is-disabled': previousDisabled }" @click="$emit('previous')">
        <el-icon class="el-icon-arrow-left"><el-icon-arrow-left /></el-icon>
      </i>
    </el-tooltip>
    <slot></slot>
    <div class="nav-right">
      <el-tooltip
        :effect="theme !== 'light' ? 'light' : 'dark'"
        placement="bottom"
        :show-after="openDelay"
        :content="$t('viewer.newerMessage')"
      >
        <i class="nav-icon" :class="{ 'is-disabled': nextDisabled }" @click="$emit('next')">
          <el-icon class="el-icon-arrow-right"><el-icon-arrow-right /></el-icon>
        </i>
      </el-tooltip>
      <el-tooltip
        :effect="theme !== 'light' ? 'light' : 'dark'"
        placement="bottom"
        :show-after="openDelay"
        :content="$t('viewer.goToLatestMessage')"
      >
        <i class="nav-icon" :class="{ 'is-disabled': latestDisabled }" @click="$emit('latest')">
          <el-icon class="el-icon-d-arrow-right"><el-icon-d-arrow-right /></el-icon>
        </i>
      </el-tooltip>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'

export default defineComponent({
  name: 'MessageViewerHeader',
  props: {
    previousDisabled: {
      type: Boolean,
      default: false,
    },
    nextDisabled: {
      type: Boolean,
      default: false,
    },
    latestDisabled: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['previous', 'next', 'latest'],
  data() {
    return {
      openDelay: 500,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
    }),
  },
})
</script>

<style lang="scss" scoped>
.message-viewer-header {
  display: flex;
  border-bottom: 1px solid var(--color-border-default);
  background: var(--color-bg-primary);

  .nav-icon {
    width: 40px;
    height: 100%;
    min-height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    font-weight: 600;
    color: var(--color-text-title);
    background: var(--color-bg-normal);
    cursor: pointer;
    transition: all 0.15s ease;
    flex-shrink: 0;

    &:hover {
      background: var(--color-main-green);
      color: #fff;
    }

    &.is-disabled {
      opacity: 0.25;
      cursor: not-allowed;
      pointer-events: none;
      background: transparent;
    }

    &.nav-left {
      border-right: 1px solid var(--color-border-default);
    }
  }

  .nav-right {
    display: flex;
    align-items: stretch;
    border-left: 1px solid var(--color-border-default);

    .nav-icon {
      height: auto;
      border-left: 1px solid var(--color-border-default);

      &:first-child {
        border-left: none;
      }
    }
  }
}
</style>

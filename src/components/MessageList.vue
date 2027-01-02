<template>
  <div
    ref="messageListBox"
    class="message-list messages-display"
    :style="{ height: `${height}px`, marginTop: `${marginTop}px` }"
  >
    <span v-show="showBeforeLoadingIcon" class="loading-icon">
      <el-icon class="el-icon-loading is-loading"><el-icon-loading /></el-icon>
    </span>
    <div v-if="messages.length" class="scroller">
      <template v-for="item in messages" :key="item.id">
        <MsgLeftItem
          v-if="!item.out"
          ref="receivedItems"
          :msgId="item.id || ''"
          :color="topicColor(item.topic)"
          :searchParams="searchParams"
          v-bind="item"
          @showmenu="(...args: unknown[]) => handleShowContextMenu(args, item)"
        />
        <MsgRightItem
          v-else
          :color="topicColor(item.topic)"
          :searchParams="searchParams"
          v-bind="item"
          @showmenu="(...args: unknown[]) => handleShowContextMenu(args, item)"
        />
      </template>
    </div>
    <span v-show="showAfterLoadingIcon" class="loading-icon after">
      <el-icon class="el-icon-loading is-loading"><el-icon-loading /></el-icon>
    </span>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import throttle from 'lodash/throttle'
import MsgRightItem from '@/components/MsgRightItem.vue'
import MsgLeftItem from '@/components/MsgLeftItem.vue'
import { matchTopicMethod } from '@/utils/topicMatch'
import { MAX_MESSAGES_COUNT, SCROLL_OFFSET_MAX_NUM } from '@/utils/constant'

interface ScrollOffset {
  offset: number
  mode: 'before' | 'after'
}

export default defineComponent({
  name: 'MessageList',
  components: {
    MsgRightItem,
    MsgLeftItem,
  },
  props: {
    messages: {
      type: Array as PropType<MessageModel[]>,
      required: true,
    },
    height: {
      type: Number,
      required: true,
    },
    subscriptions: {
      type: Array as PropType<SubscriptionModel[]>,
      required: true,
    },
    marginTop: {
      type: Number,
      required: true,
    },
    searchParams: {
      type: Object as PropType<{ topic: string; payload: string }>,
      required: false,
      default: () => ({ topic: '', payload: '' }),
    },
  },
  emits: ['loadMoreMsg', 'showContextMenu', 'hideNewMsgsTip'],
  data() {
    return {
      showBeforeLoadingIcon: false,
      showAfterLoadingIcon: false,
      loadSwitch: true,
      scrollOffset: {
        offset: Number.MAX_SAFE_INTEGER,
        mode: 'before',
      } as ScrollOffset,
      throttledGetScrollOffset: null as unknown as ReturnType<typeof throttle>,
    }
  },
  computed: {
    topicColor(): (topic: string) => string {
      const subscriptions = this.subscriptions.map(({ topic, color }) => ({ topic, color }))
      const colors = new Map<string, string>()
      return (topic) => {
        if (!colors.has(topic)) {
          if (colors.size >= MAX_MESSAGES_COUNT) colors.delete(colors.keys().next().value!)
          colors.set(topic, subscriptions.find((sub) => matchTopicMethod(sub.topic, topic))?.color || '')
        }
        return colors.get(topic)!
      }
    },
  },
  watch: {
    // Shallow watch: `searchParams` is only ever replaced as a new object on
    // submit/clear (never mutated in place), so each search applies exactly once.
    async searchParams() {
      await this.$nextTick()
      const items = this.$refs.receivedItems as Array<InstanceType<typeof MsgLeftItem>> | undefined
      items?.forEach((item) => item.applyHighlighting())
    },
    async scrollOffset(val: ScrollOffset) {
      if (
        this.loadSwitch &&
        this.showBeforeLoadingIcon === false &&
        this.showAfterLoadingIcon === false &&
        val.offset === 0
      ) {
        this.$emit('loadMoreMsg', val.mode)
      }
    },
  },
  created() {
    this.throttledGetScrollOffset = throttle(this.getScrollOffset, 200)
  },
  mounted() {
    this.$nextTick(() => {
      const scrollRef = this.getScrollBox()
      scrollRef.addEventListener('scroll', this.throttledGetScrollOffset)
    })
  },
  beforeUnmount() {
    this.getScrollBox()?.removeEventListener('scroll', this.throttledGetScrollOffset)
    this.throttledGetScrollOffset.cancel()
  },
  methods: {
    handleShowContextMenu(msgItemInfo: unknown[] | IArguments, message: MessageModel) {
      this.$emit('showContextMenu', msgItemInfo, message)
    },
    resetState() {
      this.throttledGetScrollOffset?.cancel()
      this.showBeforeLoadingIcon = false
      this.showAfterLoadingIcon = false
      this.loadSwitch = true
      this.scrollOffset = {
        offset: Number.MAX_SAFE_INTEGER,
        mode: 'before',
      }
    },
    getScrollBox() {
      return this.$refs.messageListBox as Element
    },
    getScrollOffset() {
      const { scrollTop, scrollHeight, clientHeight } = this.getScrollBox()
      const scrollBottom = scrollHeight - scrollTop - clientHeight
      if (scrollTop <= SCROLL_OFFSET_MAX_NUM) {
        this.scrollOffset = { offset: scrollTop, mode: 'before' }
      } else if (scrollBottom <= SCROLL_OFFSET_MAX_NUM) {
        const offset = scrollBottom <= 1 ? 0 : scrollBottom
        this.scrollOffset = { offset, mode: 'after' }
        this.$emit('hideNewMsgsTip')
      }
    },
  },
})
</script>

<style lang="scss">
.message-list {
  padding: 0 16px;
  overflow-y: scroll;
  overflow-x: hidden;
  // Fixed-height scroller: strict containment keeps a new message or a scroll from
  // re-laying out / repainting anything outside this box (the topbar, sidebar,
  // footer). Requires a definite size, which the inline `height` style provides.
  contain: strict;

  .loading-icon {
    position: absolute;
    top: 6px;
    display: inline-block;
    width: 100%;
    text-align: center;
    font-size: 14px;
    color: var(--color-main-green);
    &.after {
      top: unset;
      bottom: 6px;
    }
  }
}
</style>

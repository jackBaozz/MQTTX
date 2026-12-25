<template>
  <aside class="history">
    <div class="history-topbar">
      <h1 class="history-title">{{ $t('agent.chats') }}</h1>
      <button
        class="history-new"
        type="button"
        :title="$t('agent.newChat')"
        :aria-label="$t('agent.newChat')"
        @click="$emit('new-chat')"
      >
        <i class="iconfont icon-create-new"></i>
      </button>
    </div>
    <div class="history-list">
      <template v-for="group in groups" :key="group.key">
        <template v-if="group.items.length">
          <div class="group-title">{{ $t(group.labelKey) }}</div>
          <div
            v-for="conversation in group.items"
            :key="conversation.id"
            class="conv"
            :class="{
              active: conversation.id === activeId,
              'menu-open': menuVisible && menuTargetId === conversation.id,
            }"
            @click="$emit('select', conversation.id)"
            @contextmenu.prevent="openMenuAt(conversation.id, $event)"
          >
            <span class="conv-name" :title="conversation.title || $t('agent.untitled')">{{
              conversation.title || $t('agent.untitled')
            }}</span>
            <span class="conv-tail">
              <el-icon v-if="conversation.id === runningId" class="live is-loading el-icon-loading">
                <el-icon-loading />
              </el-icon>
              <template v-else>
                <span class="conv-time">{{ formatTime(conversation.updateAt) }}</span>
                <button
                  class="conv-actions row-action-trigger"
                  type="button"
                  :class="{ 'menu-open': menuVisible && menuTargetId === conversation.id }"
                  :aria-label="$t('agent.conversationMenu')"
                  :title="$t('agent.conversationMenu')"
                  @click.stop="openMenuFromButton(conversation.id, $event)"
                >
                  <i class="iconfont icon-more"></i>
                </button>
              </template>
            </span>
          </div>
        </template>
      </template>
    </div>
    <contextmenu v-model:visible="menuVisible" v-bind="menuConfig" :anchor="menuAnchor">
      <a href="javascript:;" class="context-menu__item" @click="choose('rename')">
        <i class="iconfont icon-edit"></i>{{ $t('agent.rename') }}
      </a>
      <a href="javascript:;" class="context-menu__item danger" @click="choose('delete')">
        <i class="iconfont icon-delete"></i>{{ $t('agent.delete') }}
      </a>
    </contextmenu>
  </aside>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import Contextmenu from '@/components/Contextmenu.vue'
import getContextmenuPosition from '@/utils/getContextmenuPosition'
import { formatConversationTime } from '@/utils/ai/agent/conversationTime'

type ConversationLike = { id: string; title: string; updateAt: string | number | Date }

/**
 * Estimated room for the right-click entry; the `⋯` entry is measured.
 */
const MENU_WIDTH = 140
const MENU_HEIGHT = 90

export default defineComponent({
  name: 'AgentSidebar',
  components: { Contextmenu },
  props: {
    conversations: {
      type: Array as PropType<ConversationLike[]>,
      default: () => [],
    },
    activeId: {
      type: String as PropType<string | null>,
      default: null,
    },
    runningId: {
      type: String as PropType<string | null>,
      default: null,
    },
  },
  emits: ['new-chat', 'select', 'rename', 'delete'],
  data() {
    return {
      menuVisible: false,
      menuConfig: { top: 0, left: 0 } as ContextmenuModel,
      /** The conversation the open menu belongs to, so its row keeps the hover look */
      menuTargetId: null as string | null,
      menuAnchor: null as DOMRect | null,
    }
  },
  computed: {
    groups() {
      const now = Date.now()
      const startOfToday = new Date().setHours(0, 0, 0, 0)
      const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000
      const sevenDaysAgo = startOfToday - 6 * 24 * 60 * 60 * 1000
      const buckets = [
        { key: 'today', labelKey: 'agent.today', items: [] as ConversationLike[] },
        { key: 'yesterday', labelKey: 'agent.yesterday', items: [] as ConversationLike[] },
        { key: 'week', labelKey: 'agent.previous7Days', items: [] as ConversationLike[] },
        { key: 'older', labelKey: 'agent.older', items: [] as ConversationLike[] },
      ]
      for (const conversation of this.conversations) {
        const time = this.toTime(conversation.updateAt, now)
        if (time >= startOfToday) buckets[0].items.push(conversation)
        else if (time >= startOfYesterday) buckets[1].items.push(conversation)
        else if (time >= sevenDaysAgo) buckets[2].items.push(conversation)
        else buckets[3].items.push(conversation)
      }
      return buckets
    },
  },
  watch: {
    menuVisible(visible: boolean) {
      if (!visible) {
        this.menuTargetId = null
        this.menuAnchor = null
      }
    },
  },
  methods: {
    /** Right click on a row opens the menu where the pointer is */
    openMenuAt(id: string, event: MouseEvent) {
      if (this.menuVisible) {
        this.menuVisible = false
        return
      }
      const { x, y } = getContextmenuPosition(event, MENU_WIDTH, MENU_HEIGHT)
      this.menuConfig = { top: y, left: x }
      this.menuAnchor = null
      this.menuTargetId = id
      this.menuVisible = true
    },
    openMenuFromButton(id: string, event: MouseEvent) {
      if (this.menuVisible) {
        this.menuVisible = false
        return
      }
      this.menuAnchor = (event.currentTarget as HTMLElement).getBoundingClientRect()
      this.menuTargetId = id
      this.menuVisible = true
    },
    choose(command: 'rename' | 'delete') {
      const id = this.menuTargetId
      this.menuVisible = false
      if (id) this.$emit(command, id)
    },
    formatTime(value: string | number | Date): string {
      return formatConversationTime(this.toTime(value, Date.now()))
    },
    toTime(value: string | number | Date, fallback: number): number {
      if (value instanceof Date) return value.getTime()
      if (typeof value === 'number') return value
      const parsed = new Date(String(value).replace(' ', 'T')).getTime()
      return Number.isNaN(parsed) ? fallback : parsed
    },
  },
})
</script>

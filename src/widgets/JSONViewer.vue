<template>
  <div class="json-tree-view">
    <MessageViewerHeader
      v-if="currentMessage && currentMessage.createAt"
      class="json-header"
      :previous-disabled="!canGoToPrevious"
      :next-disabled="!canGoToNext"
      :latest-disabled="currentIndex === 0"
      @previous="goToPrevious"
      @next="goToNext"
      @latest="goToLatest"
    >
      <div class="header-content">
        <MessageHeaderMeta :message="currentMessage" />
        <div class="header-tools">
          <el-input
            v-model="searchQuery"
            :placeholder="$t('viewer.searchInJson')"
            size="small"
            prefix-icon="el-icon-search"
            clearable
            class="search-input"
            @input="onSearchInput"
          />
          <el-tooltip
            :effect="theme !== 'light' ? 'light' : 'dark'"
            placement="bottom"
            :show-after="500"
            :content="$t('viewer.visualizeJsonTree')"
          >
            <el-icon class="tool-icon el-icon-pie-chart" @click="openVisualTreeModal"><el-icon-pie-chart /></el-icon>
          </el-tooltip>
          <el-tooltip
            placement="bottom"
            :effect="theme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('common.copy')"
          >
            <i
              class="tool-icon iconfont icon-copy"
              :class="{ 'is-disabled': !currentMessage || !currentMessage.payload }"
              @click="copyPayload(currentMessage && currentMessage.payload ? currentMessage.payload : '')"
            ></i>
          </el-tooltip>
        </div>
      </div>
    </MessageViewerHeader>

    <div v-if="messages.length > 0" class="json-content-wrapper">
      <div ref="jsonContainer" class="json-container">
        <json-tree-view :data="parseJson(currentMessage.payload)" :options="treeOptions" />
      </div>
    </div>

    <div v-else class="no-messages">
      <p>{{ $t('common.noData') }}</p>
    </div>

    <my-dialog
      v-model:visible="showVisualTreeModal"
      top="30px"
      :fullscreen="true"
      :title="$t('viewer.visualizeJsonTree')"
      width="96%"
      class="visualize-tree-dialog"
      :btn-disabled="true"
      @close="handleVisualizeTreeDialogClose"
      @open="handleVisualizeTreeDialogOpen"
    >
      <div class="visualize-tree-toolbar">
        <el-input-number
          v-model="defaultExpandLevel"
          controls-position="right"
          class="expand-level-input"
          :min="0"
          size="small"
          @change="handleExpandLevelChange"
        ></el-input-number>
        <span class="visualize-tree-about">
          <el-tooltip
            :content="$t('viewer.visualizeJsonTreeTooltip')"
            placement="top"
            :effect="theme !== 'light' ? 'light' : 'dark'"
          >
            <i class="iconfont icon-about"></i>
          </el-tooltip>
        </span>
      </div>
      <tree-visual
        v-if="showVisualTreeModal && treeData"
        id="json-tree-view"
        :data="treeData"
        :default-expand-level="defaultExpandLevel"
        :is-json-mode="true"
        :enable-zoom="true"
        :enable-toolbox="true"
        style="height: calc(100vh - 190px)"
        :tooltip-formatter="customTooltipFormatter"
      />
    </my-dialog>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { mapGetters } from 'vuex'
import JsonTreeView, { TreeViewOptions } from '@/widgets/JsonTreeView.vue'
import TreeVisual from '@/components/charts/TreeVisual.vue'
import MyDialog from '@/components/MyDialog.vue'
import MessageHeaderMeta from '@/widgets/MessageHeaderMeta.vue'
import MessageViewerHeader from '@/widgets/MessageViewerHeader.vue'
import { JsonTreeConverter } from '@/utils/jsonTreeConverter'
import { highlightInPrismCode, escapeHtml } from '@/utils/highlightSearch'
import { jsonParse, toPlainObject } from '@/utils/jsonUtils'

export default defineComponent({
  name: 'JsonViewer',
  components: {
    JsonTreeView,
    TreeVisual,
    MyDialog,
    MessageHeaderMeta,
    MessageViewerHeader,
  },
  props: {
    messages: {
      type: Array as PropType<MessageModel[]>,
      default: () => [],
    },
    hasMore: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['request-older'],
  data() {
    return {
      searchQuery: '',
      currentIndex: 0,
      searchTimeout: null as ReturnType<typeof setTimeout> | null,
      showVisualTreeModal: false,
      defaultExpandLevel: 1,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
    }),
    currentTheme(): string {
      return this.theme || 'light'
    },
    treeOptions(): TreeViewOptions {
      return {
        maxDepth: 4,
        rootObjectKey: 'message',
        modifiable: false,
        link: false,
        limitRenderDepth: false,
      }
    },
    currentMessage(): MessageModel {
      return this.messages[this.currentIndex] || ({} as MessageModel)
    },
    canGoToPrevious(): boolean {
      return this.currentIndex < this.messages.length - 1
    },
    canGoToNext(): boolean {
      return this.currentIndex > 0
    },
    treeData() {
      try {
        const parsed = this.parseJson(this.currentMessage.payload)
        return JsonTreeConverter.convertJsonToTreeData(parsed)
      } catch {
        return null
      }
    },
  },
  watch: {
    currentIndex(): void {
      this.$nextTick(() => {
        if (this.searchQuery.trim()) {
          this.applySearchHighlight()
        }
      })
    },
  },
  mounted() {
    window.addEventListener('keydown', this.handleKeydown)
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.handleKeydown)
    if (this.searchTimeout !== null) {
      clearTimeout(this.searchTimeout)
      this.searchTimeout = null
    }
  },
  methods: {
    customTooltipFormatter(params: any): string {
      const data = params.data

      const lines: string[] = []
      lines.push(
        `<div style="font-weight: bold; color: #2563eb; margin-bottom: 4px;">${escapeHtml(String(data.id))}</div>`,
      )
      lines.push(`<div style="color: #6b7280; font-size: 11px;">Type: ${escapeHtml(String(data.vtype))}</div>`)
      const childCount = data.children ? data.children.length : 0
      lines.push(`<div style="color: #059669; margin-top: 2px;">Children: ${childCount}</div>`)

      return `<div style="max-width: 320px; line-height: 1.4;">${lines.join('')}</div>`
    },
    openVisualTreeModal(): void {
      this.showVisualTreeModal = true
    },
    handleVisualizeTreeDialogClose(): void {
      this.showVisualTreeModal = false
    },
    handleVisualizeTreeDialogOpen(): void {
      // Load saved expand level from localStorage
      const expandLevel = localStorage.getItem('json-tree-expand-level')
      this.defaultExpandLevel = expandLevel ? parseInt(expandLevel) : 1
    },
    goToPrevious(): void {
      if (this.canGoToPrevious) {
        this.currentIndex++
      } else if (this.hasMore) {
        this.$emit('request-older')
      }
    },
    goToNext(): void {
      if (this.canGoToNext) {
        this.currentIndex--
      }
    },
    goToLatest(): void {
      this.currentIndex = 0
    },
    parseJson(payload: string): any {
      try {
        const parsed = jsonParse(payload)
        return toPlainObject(parsed)
      } catch {
        return payload
      }
    },
    getContainerEl(): HTMLElement | null {
      const el = this.$refs.jsonContainer as HTMLElement | undefined
      return el || null
    },
    copyPayload(payload: string): void {
      if (!payload) return
      this.$copyText(payload)
        .then(() => {
          this.$message.success(this.$tc('common.copySuccess'))
        })
        .catch(() => {
          this.$message.error(this.$tc('common.copyFail'))
        })
    },
    onSearchInput(): void {
      if (this.searchTimeout !== null) {
        clearTimeout(this.searchTimeout)
      }
      this.searchTimeout = setTimeout(() => {
        this.applySearchHighlight()
      }, 300)
    },
    clearSearchHighlights(): void {
      const container = this.getContainerEl()
      if (!container) return

      const highlighted = container.querySelectorAll('span.search-highlight')
      highlighted.forEach((el) => {
        const parent = el.parentNode as Node
        if (parent) {
          const text = el.textContent || ''
          const textNode = document.createTextNode(text)
          parent.replaceChild(textNode, el)
          parent.normalize()
        }
      })
    },
    applySearchHighlight(): void {
      const container = this.getContainerEl()
      if (!container) return

      this.clearSearchHighlights()
      this.$nextTick(() => {
        if (!this.searchQuery.trim()) return
        highlightInPrismCode(container, this.searchQuery)
        this.$nextTick(() => this.scrollToFirstHighlight())
      })
    },
    scrollToFirstHighlight(): void {
      const container = this.getContainerEl()
      if (!container) return

      const first = container.querySelector('.search-highlight') as HTMLElement | null
      if (first) {
        first.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
          inline: 'nearest',
        })
      }
    },
    handleExpandLevelChange(value: number): void {
      this.defaultExpandLevel = value
      localStorage.setItem('json-tree-expand-level', value.toString())
    },
    handleKeydown(e: KeyboardEvent) {
      const active = document.activeElement as HTMLElement | null
      const isEditable =
        !!active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
      if (isEditable) return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        this.goToPrevious()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        this.goToNext()
      }
    },
  },
})
</script>

<style lang="scss" scoped>
@import '@/assets/scss/mixins.scss';
.json-tree-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--color-bg-normal);
  color: var(--color-text-default);

  .json-header {
    align-items: stretch;
  }

  .header-content {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;

    .header-tools {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-left: auto;

      .search-input {
        width: 200px;
      }

      .tool-icon {
        font-size: 16px;
        color: var(--color-text-default);
        cursor: pointer;
        padding: 6px;
        border-radius: 4px;
        transition: all 0.15s ease;

        &:hover {
          color: var(--color-main-green);
          background: var(--color-bg-normal);
        }

        &.is-disabled {
          opacity: 0.3;
          cursor: not-allowed;
          pointer-events: none;
        }
      }
    }
  }

  .json-content-wrapper {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .json-container {
    padding: 16px;
    background: var(--color-bg-normal);
    flex: 1;
    overflow: auto;
  }

  .no-messages {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-bg-normal);
    p {
      margin: 0;
      color: var(--color-text-light);
      font-size: 14px;
      text-align: center;
      padding: 20px;
      border: 1px dashed var(--color-border-default);
      border-radius: 8px;
      background: var(--color-bg-primary);
    }
  }
}

:deep(.search-highlight) {
  @include search-highlight;
}
:deep(.tree-view-item) {
  background: var(--color-bg-normal) !important;
  color: var(--color-text-default) !important;
  .tree-view-item-key {
    color: var(--color-main-green) !important;
  }
  .tree-view-item-value {
    &.tree-view-item-value-string {
      color: hsl(119, 34%, 47%) !important;
    }
    &.tree-view-item-value-number {
      color: hsl(35, 99%, 36%) !important;
    }
    &.tree-view-item-value-boolean {
      color: hsl(301, 63%, 40%) !important;
    }
    &.tree-view-item-value-null {
      color: hsl(35, 99%, 36%) !important;
    }
  }
}
</style>

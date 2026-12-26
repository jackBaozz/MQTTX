<template>
  <div class="dashboard-container">
    <div class="dashboard-topbar">
      <h1 class="dashboard-titlebar">{{ $t('viewer.dashboards') }}</h1>
      <div class="dashboard-tailbar">
        <el-tooltip placement="bottom" :show-after="500" :content="$t('viewer.createDashboard')">
          <a href="javascript:;" class="new-button" @click="createDashboard">
            <i class="iconfont icon-create-new"></i>
          </a>
        </el-tooltip>
        <el-tooltip placement="bottom" :show-after="500" :content="$t('viewer.hideDashboards')">
          <a href="javascript:;" class="new-button" @click="$emit('toggle-list', false)">
            <i class="iconfont icon-hide-connections"></i>
          </a>
        </el-tooltip>
      </div>
    </div>
    <div class="dashboards-list">
      <el-tree
        ref="tree"
        :indent="4"
        draggable
        :data="dashboards"
        :current-node-key="selectedId"
        node-key="id"
        highlight-current
        :allow-drop="allowDrop"
        :allow-drag="allowDrag"
        @node-drop="handleDrop"
        @node-click="handleNodeClick"
      >
        <template #default="{ data }">
          <span class="custom-tree-node">
            <div
              class="dashboard-item"
              :class="{ 'menu-open': menuVisible && menuTargetId === data.id }"
              :title="rowTitle(data)"
              @contextmenu.prevent="openMenuAt(data, $event)"
            >
              <span class="dashboard-name">{{ data.name }}</span>
              <button
                type="button"
                class="dashboard-oper-trigger row-action-trigger"
                :class="{ 'menu-open': menuVisible && menuTargetId === data.id }"
                :aria-label="$t('viewer.dashboardMenu')"
                :title="$t('viewer.dashboardMenu')"
                @click.stop="openMenuFromButton(data, $event)"
                @mousedown.stop="onOperPointerDown"
              >
                <i class="iconfont icon-more"></i>
              </button>
            </div>
          </span>
        </template>
      </el-tree>
      <contextmenu v-model:visible="menuVisible" v-bind="menuConfig" :anchor="menuAnchor">
        <a href="javascript:;" class="context-menu__item" @click="handleEdit">
          <i class="iconfont icon-edit"></i>{{ $t('common.edit') }}
        </a>
        <a href="javascript:;" class="context-menu__item danger" @click="handleDelete">
          <i class="iconfont icon-delete"></i>{{ $t('common.delete') }}
        </a>
      </contextmenu>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import Contextmenu from '@/components/Contextmenu.vue'
import getContextmenuPosition from '@/utils/getContextmenuPosition'
import '@/assets/font/iconfont'

// Estimate for the right-click path, which places before the menu renders.
const MENU_WIDTH = 140
const MENU_HEIGHT = 90

export default defineComponent({
  name: 'DashboardsList',
  components: { Contextmenu },
  props: {
    dashboards: {
      type: Array as PropType<DashboardModel[]>,
      default: () => [],
    },
    selectedId: {
      type: String as PropType<string | null>,
      default: null,
    },
  },
  emits: ['toggle-list', 'create-dashboard', 'edit-dashboard', 'delete-dashboard', 'dashboard-selected', 'reordered'],
  data() {
    return {
      // === ROW MENU ===
      menuVisible: false,
      menuConfig: { top: 0, left: 0 } as ContextmenuModel,
      // The row the open menu acts on; cleared when the menu closes.
      menuTargetId: null as string | null,
      menuAnchor: null as DOMRect | null,
      /**
       * True while a press that started on the ⋯ button is still held, so the tree
       * does not turn that press into a row drag (see `allowDrag`).
       */
      operPointerActive: false,
    }
  },
  computed: {
    menuTarget(): DashboardModel | null {
      return this.dashboards.find((dashboard) => dashboard.id === this.menuTargetId) || null
    },
  },
  watch: {
    menuVisible(visible: boolean) {
      if (!visible) {
        this.menuTargetId = null
        this.menuAnchor = null
      }
    },
    selectedId: {
      immediate: true,
      handler() {
        this.syncCurrentKey()
      },
    },
    dashboards() {
      this.syncCurrentKey()
    },
  },
  mounted() {
    document.addEventListener('mouseup', this.onDocumentMouseUp)
  },
  beforeUnmount() {
    document.removeEventListener('mouseup', this.onDocumentMouseUp)
  },
  methods: {
    createDashboard() {
      this.$emit('create-dashboard')
    },
    /** Right-click on a row: open at the pointer, or close if already open. */
    openMenuAt(row: DashboardModel, event: MouseEvent): void {
      if (this.closeMenuIfOpen()) return

      const { x, y } = getContextmenuPosition(event, MENU_WIDTH, MENU_HEIGHT)
      this.menuConfig.left = x
      this.menuConfig.top = y
      this.menuAnchor = null
      this.menuTargetId = row.id || null
      this.menuVisible = true
    },
    openMenuFromButton(row: DashboardModel, event: MouseEvent): void {
      if (this.closeMenuIfOpen()) return

      this.menuAnchor = (event.currentTarget as HTMLElement).getBoundingClientRect()
      this.menuTargetId = row.id || null
      this.menuVisible = true
    },
    /** A second right-click / ⋯ click closes the open menu. */
    closeMenuIfOpen(): boolean {
      if (!this.menuVisible) return false
      this.menuVisible = false
      return true
    },
    /** Closes the menu first, then emits the row event with the same payload as before. */
    handleEdit(): void {
      const target = this.menuTarget
      this.menuVisible = false
      if (target) this.$emit('edit-dashboard', target)
    },
    handleDelete(): void {
      const target = this.menuTarget
      this.menuVisible = false
      if (target) this.$emit('delete-dashboard', target)
    },
    onOperPointerDown(): void {
      this.operPointerActive = true
    },
    onDocumentMouseUp(): void {
      this.operPointerActive = false
    },
    /**
     * Native tooltip for a row: the description is only shown on hover, so the
     * row itself stays a single line.
     */
    rowTitle(dashboard: DashboardModel): string {
      const description = (dashboard.description || '').trim()
      return description ? `${dashboard.name}\n${description}` : dashboard.name
    },
    handleNodeClick(data: DashboardModel) {
      if (this.selectedId === data.id) return
      this.$emit('dashboard-selected', data)
    },
    allowDrop(draggingNode: any, dropNode: any, type: 'prev' | 'inner' | 'next') {
      return type !== 'inner'
    },
    /**
     * Element starts a row drag from the node content. A press that began on the
     * ⋯ button must only open the menu, so it is excluded here.
     */
    allowDrag() {
      return !this.operPointerActive
    },
    handleDrop(draggingNode: any, dropNode: any, position: 'before' | 'after' | 'inner') {
      if (!draggingNode || !dropNode) return
      if (position === 'inner') return
      const sourceId = draggingNode.data.id
      const targetId = dropNode.data.id
      if (!sourceId || !targetId || sourceId === targetId) return
      const list = [...this.dashboards]
      const from = list.findIndex((d) => d.id === sourceId)
      const to = list.findIndex((d) => d.id === targetId)
      if (from === -1 || to === -1) return
      const [moved] = list.splice(from, 1)
      let insertIndex = to
      if (position === 'after') insertIndex = to + (from < to ? 0 : 1)
      if (position === 'before') insertIndex = to + (from < to ? -1 : 0)
      insertIndex = Math.max(0, Math.min(insertIndex, list.length))
      list.splice(insertIndex, 0, moved)
      this.$emit(
        'reordered',
        list.map((d) => d.id),
      )
    },
    syncCurrentKey() {
      this.$nextTick(() => {
        const tree: any = this.$refs.tree
        if (tree && this.selectedId) {
          tree.setCurrentKey(this.selectedId)
        }
      })
    },
  },
})
</script>

<style lang="scss" scoped>
@import '@/assets/scss/variable.scss';
@import '@/assets/scss/mixins.scss';

.dashboard-container {
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;

  .dashboard-topbar {
    @include flex-space-between;
    height: 48px;
    flex-shrink: 0;
    padding-left: 16px;
    border-bottom: 1px solid var(--color-border-default);
    -webkit-app-region: drag;

    a {
      -webkit-app-region: no-drag;
    }

    // Second-level navigation inside the Viewer tabs, not a page title.
    .dashboard-titlebar {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--color-text-title);
    }

    .dashboard-tailbar {
      display: flex;
      align-items: center;
      gap: 4px;
      margin-right: 12px;
    }

    .new-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      color: var(--color-text-light);
      transition:
        color 0.15s ease,
        background-color 0.15s ease;

      .icon-create-new,
      .icon-hide-connections {
        font-size: 16px;
        color: inherit;
      }

      &:hover {
        color: var(--color-main-green);
      }
    }
  }

  .dashboards-list {
    flex: 1;
    overflow-y: hidden;

    &:hover {
      overflow-y: overlay;
    }

    // Element renders the tree (and its rows / drop indicator) itself, so the
    // scope attribute stays on .dashboards-list above and everything below the
    // tree root goes through :deep().
    :deep(.el-tree) {
      height: 100%;
      // Same 8px around the rows as their side margin, so the selected row
      // does not touch the header divider.
      padding: 8px 0;
      box-sizing: border-box;
      background-color: var(--color-bg-normal);
      .el-tree-node__content {
        margin: 0 8px;
        height: 40px;
        border-radius: 8px;
      }
      // Dashboards are not nested, so the slot Element keeps for the expand arrow would only indent the rows
      .el-tree-node__expand-icon.is-leaf {
        display: none;
      }

      // Hover only on the rows that are not already selected.
      .el-tree-node:not(.is-current) > .el-tree-node__content:hover {
        background-color: var(--color-bg-item);
      }

      .is-current > .el-tree-node__content {
        background-color: var(--color-bg-item);

        .dashboard-name {
          color: var(--color-text-title);
        }
      }

      // Element draws the drag feedback with this element (blue by default).
      .el-tree__drop-indicator {
        background-color: var(--color-main-green);
      }
    }

    .custom-tree-node {
      flex: 1;
      // Element's row content is `display:flex; align-items:center`, so without
      // this the slot is only as tall as its text and .dashboard-item (height
      // 100%) cannot fill the 40px row (it showed a 19.5px highlight).
      align-self: stretch;
      display: flex;
      align-items: center;
      justify-content: space-between;
      min-width: 0;
    }

    .dashboard-item {
      height: 100%;
      width: 100%;
      cursor: pointer;
      position: relative;
      transition: background 0.3s ease;
      user-select: none;
      border-radius: 8px;
      // 8px row margin + 8px padding = the 16px text inset used by the Agent list.
      padding: 0 8px;
      display: flex;
      align-items: center;
      min-width: 0;

      .dashboard-name {
        flex: 1;
        min-width: 0;
        // The ⋯ button's slot is always reserved, so the ellipsis never moves
        // when the button appears on hover.
        padding-right: 28px;
        font-size: 13px;
        font-weight: 400;
        color: var(--color-text-default);
        white-space: nowrap;
        text-overflow: ellipsis;
        overflow: hidden;
      }

      .dashboard-oper-trigger {
        position: absolute;
        top: 50%;
        right: 4px;
        transform: translateY(-50%);
        opacity: 0;
        pointer-events: none;
      }

      // Same reveal for hover and for the row whose menu is open.
      &:hover .dashboard-oper-trigger,
      &:focus-within .dashboard-oper-trigger,
      &.menu-open .dashboard-oper-trigger {
        opacity: 1;
        pointer-events: auto;
      }

      // Keep the row the menu acts on highlighted while the menu is open.
      &.menu-open {
        background-color: var(--color-bg-item);
      }
    }
  }
}
</style>

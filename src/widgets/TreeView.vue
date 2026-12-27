<template>
  <div class="tree-view">
    <div class="tree-view-header viewer-toolbar">
      <el-input v-model="filterText" :placeholder="$t('viewer.filterDesc')" size="small" clearable class="mr-3" />
      <div class="tree-view-header-actions">
        <el-tooltip
          :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          placement="top"
          :content="$t('viewer.expendAll')"
          :show-after="500"
        >
          <el-button size="small" icon="el-icon-arrow-down" :disabled="data.length === 0" @click="expandAll">
          </el-button>
        </el-tooltip>
        <el-tooltip
          :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          placement="top"
          :content="$t('viewer.collapseAll')"
          :show-after="500"
        >
          <el-button size="small" icon="el-icon-arrow-up" :disabled="data.length === 0" @click="collapseAll">
          </el-button>
        </el-tooltip>
        <el-dropdown class="tree-operations" trigger="click" @command="handleCommand">
          <el-button size="small" class="more-btn">
            <i class="iconfont icon-more"></i>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu class="tree-oper-item">
              <el-dropdown-item command="visualizeTree" :disabled="data.length === 0">
                <el-icon class="el-icon-pie-chart"><el-icon-pie-chart /></el-icon>{{ $t('viewer.visualizeTree') }}
              </el-dropdown-item>
              <el-dropdown-item command="syncConnection">
                <i class="iconfont icon-refresh"></i>{{ $t('viewer.syncConnection') }}
              </el-dropdown-item>
              <el-dropdown-item class="delete-item" command="clearTree" divided>
                <i class="iconfont icon-clear-history"></i>{{ $t('viewer.clearTopicTree') }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>
    <el-tree
      ref="tree"
      :data="data"
      :props="defaultProps"
      node-key="id"
      :default-expanded-keys="expandedKeys"
      :expand-on-click-node="false"
      :filter-node-method="filterNode"
      @node-click="handleNodeClick"
      @node-expand="handleNodeExpand"
      @node-collapse="handleNodeCollapse"
    >
      <template #default="{ node, data: nodeData }">
        <span class="custom-tree-node">
          <span class="tree-node-row">
            <el-tooltip
              v-if="isTextOverflow(nodeData, node)"
              :content="
                nodeData.connectionInfo && nodeData.connectionInfo.name
                  ? `${nodeData.connectionInfo.name}@${displayLabel(nodeData)}`
                  : displayLabel(nodeData)
              "
              placement="top"
              :effect="currentTheme !== 'light' ? 'light' : 'dark'"
              :show-after="500"
            >
              <span class="tree-node-label">
                <span v-if="nodeData.connectionInfo && nodeData.connectionInfo.name"
                  >{{ nodeData.connectionInfo.name }}@</span
                >{{ displayLabel(nodeData) }}
              </span>
            </el-tooltip>
            <span v-else class="tree-node-label">
              <span v-if="nodeData.connectionInfo && nodeData.connectionInfo.name"
                >{{ nodeData.connectionInfo.name }}@</span
              >{{ displayLabel(nodeData) }}
            </span>
            <el-tag
              v-if="nodeData.message && !checkPayloadEmpty(nodeData.message.payload)"
              size="small"
              class="value-tag ml-2"
            >
              {{ truncatePayload(nodeData.message.payload) }}
            </el-tag>
          </span>
          <span class="tree-node-meta">
            <span v-if="nodeData.subTopicCount">{{
              $tc('viewer.subTopicCountText', nodeData.subTopicCount, { count: nodeData.subTopicCount })
            }}</span>
            <span v-if="nodeData.messageCount" class="ml-2">{{
              $tc('viewer.messageCountText', nodeData.messageCount, { count: nodeData.messageCount })
            }}</span>
          </span>
        </span>
      </template>
    </el-tree>
    <my-dialog
      v-model:visible="visualizeTreeDialogVisible"
      top="30px"
      :fullscreen="true"
      :title="$t('viewer.visualizeTree')"
      width="96%"
      class="visualize-tree-dialog"
      :btn-disabled="true"
      @close="handleVisualizeTreeDialogClose"
      @open="handleVisualizeTreeDialogOpen"
    >
      <div class="visualize-tree-toolbar">
        <el-select v-model="selectedTreeRoot" size="small" :style="{ width: '250px' }">
          <el-option
            v-for="node in data"
            :key="node.id"
            :label="node.connectionInfo ? `${node.connectionInfo.name}@${node.label}` : node.label"
            :value="node.id"
          >
          </el-option>
        </el-select>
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
            :content="$t('viewer.visualizeTreeTooltip')"
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          >
            <i class="iconfont icon-about"></i>
          </el-tooltip>
        </span>
      </div>
      <tree-visual
        v-if="visualizeTreeDialogVisible && selectedTreeData"
        id="tree-view"
        :data="selectedTreeData"
        :default-expand-level="defaultExpandLevel"
        style="height: calc(100vh - 190px)"
        :tooltip-formatter="tooltipFormatter"
      />
    </my-dialog>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { mapGetters } from 'vuex'
import debounce from 'lodash/debounce'
import type { ElTree } from 'element-plus'
import { displayTopicLevelLabel, findFullTopicPath, getAllIDs, isPayloadEmpty } from '@/utils/topicTree'
import { escapeHtml } from '@/utils/highlightSearch'
import MyDialog from '@/components/MyDialog.vue'
import TreeVisual from '@/components/charts/TreeVisual.vue'

const MAX_EXPAND_ALL_NODES = 1000

export default defineComponent({
  name: 'TreeView',
  components: {
    MyDialog,
    TreeVisual,
  },
  props: {
    data: {
      type: Array as PropType<TopicTreeNode[]>,
      default: () => [],
    },
  },
  emits: ['node-click', 'clear-tree', 'sync-connection'],
  data() {
    return {
      expandedKeys: [] as string[],
      filterText: '',
      visualizeTreeDialogVisible: false,
      selectedTreeRoot: null as string | null,
      defaultExpandLevel: 4,
      defaultProps: {
        children: 'children',
        label: 'label',
      },
      debounceFilter: null as ReturnType<typeof debounce> | null,
    }
  },
  computed: {
    ...mapGetters(['currentTheme']),
    selectedTreeData(): EChartsTreeNode | null {
      if (!this.selectedTreeRoot) {
        return null
      }
      const selectedTree = this.data.find((tree) => tree.id === this.selectedTreeRoot)
      return selectedTree ? this.convertToEChartsFormat(selectedTree) : null
    },
    treeRef(): InstanceType<typeof ElTree> {
      return this.$refs.tree as InstanceType<typeof ElTree>
    },
  },
  watch: {
    filterText(val: string) {
      // Debounced: every keystroke used to walk the whole tree synchronously.
      this.debounceFilter?.(val)
    },
    data() {
      this.$nextTick(() => {
        // Keep the filter text when data changes
        if (this.filterText) {
          this.treeRef.filter(this.filterText)
        }
      })
    },
  },
  created() {
    this.debounceFilter = debounce(this.applyFilter, 250)
  },
  beforeUnmount() {
    this.debounceFilter?.cancel()
  },
  methods: {
    transformTreeAncestors(treeAncestors: { name: string }[]) {
      if (treeAncestors.length <= 2) {
        return treeAncestors[1]?.name ?? ''
      }
      const path = treeAncestors
        .slice(2)
        .map((ancestor) => ancestor.name)
        .join('/')
      return path === '' ? '/' : path
    },
    displayLabel(nodeData: TopicTreeNode): string {
      return displayTopicLevelLabel(nodeData.label)
    },
    tooltipFormatter(params: Record<string, any>): string {
      const labelTitle = this.$t('viewer.nodeLabel')
      if (!params.data) {
        return `<div>${labelTitle}: ${escapeHtml(String(params.name))}</div>`
      }

      const { data, treeAncestors } = params
      const row = (label: string, value: unknown) =>
        `<div>${label}: <span class="tooltip-topic-value">${escapeHtml(String(value))}</span></div>`
      const tooltipParts = []

      if (treeAncestors) {
        tooltipParts.push(row(String(this.$t('connections.fullTopic')), this.transformTreeAncestors(treeAncestors)))
      }

      tooltipParts.push(
        row(String(labelTitle), data.label),
        row(String(this.$t('connections.messageCount')), data.messageCount),
        row(String(this.$t('connections.subTopics')), data.subTopicCount),
      )

      if (data.message) {
        const maxLength = 50
        const payload = data.message.payload
        const truncatedPayload = payload.length > maxLength ? `${payload.slice(0, maxLength)}...` : payload
        tooltipParts.push(
          row(String(this.$t('viewer.latestPayload')), truncatedPayload),
          row(String(this.$t('connections.receivedTime')), data.message.createAt),
        )
      }

      return tooltipParts.join('')
    },
    applyFilter(val: string) {
      this.$nextTick(() => {
        this.treeRef.filter(val)
      })
    },
    /** Keep huge payloads out of the DOM: the tag visually ellipsizes anyway. */
    truncatePayload(payload: string): string {
      const maxLength = 120
      return payload.length > maxLength ? `${payload.slice(0, maxLength)}…` : payload
    },
    // el-tree does not watch children of unrendered nodes; its typings omit updateChildren.
    syncChildren(parentId: string) {
      const node = this.treeRef.getNode(parentId) as unknown as { updateChildren(): void } | null
      node?.updateChildren()
      if (this.filterText) {
        this.treeRef.filter(this.filterText)
      }
    },
    syncManyChildren(parentIds: Iterable<string>) {
      for (const parentId of parentIds) {
        const node = this.treeRef.getNode(parentId) as unknown as { updateChildren(): void } | null
        node?.updateChildren()
      }
      if (this.filterText) {
        this.treeRef.filter(this.filterText)
      }
    },
    filterNode(value: string, data: TopicTreeNode, node?: { data?: TopicTreeNode; parent?: any }) {
      if (!value) return true
      const keyword = value.toLowerCase()
      if (
        data.label.toLowerCase().includes(keyword) ||
        this.displayLabel(data).toLowerCase().includes(keyword) ||
        Boolean(data.message?.topic && data.message.topic.toLowerCase().includes(keyword))
      ) {
        return true
      }
      let fullPath: string | null = null
      if (node) {
        const parts: string[] = []
        let cur: { data?: TopicTreeNode; parent?: any } | undefined = node
        while (cur && cur.data && !cur.data.connectionInfo) {
          parts.push(cur.data.label)
          cur = cur.parent
        }
        fullPath = parts.reverse().join('/')
      } else {
        fullPath = findFullTopicPath(this.data, data.id)
      }
      return Boolean(fullPath && fullPath.toLowerCase().includes(keyword))
    },
    handleNodeClick(data: TopicTreeNode) {
      this.$emit('node-click', data)
    },
    handleNodeExpand(data: TopicTreeNode) {
      if (!this.expandedKeys.includes(data.id)) {
        this.expandedKeys.push(data.id)
      }
    },
    handleNodeCollapse(data: TopicTreeNode) {
      const collapsed = new Set(getAllIDs([data]))
      this.expandedKeys = this.expandedKeys.filter((id) => !collapsed.has(id))
    },
    expandAll() {
      const ids = getAllIDs(this.data)
      if (ids.length <= MAX_EXPAND_ALL_NODES) {
        this.expandedKeys = ids
        return
      }
      this.$confirm(
        this.$tc('viewer.expandAllLargeTreeConfirm', ids.length, { count: ids.length }),
        this.$tc('common.warning'),
        {
          confirmButtonText: this.$tc('common.confirm'),
          cancelButtonText: this.$tc('common.cancel'),
          type: 'warning',
        },
      )
        .then(() => {
          this.expandedKeys = ids
        })
        .catch(() => undefined)
    },
    collapseAll() {
      const collapseNode = (node: TopicTreeNode) => {
        if (node.children && node.children.length > 0) {
          node.children.forEach(collapseNode)
        }
        const treeNode = this.treeRef.getNode(node.id)
        if (treeNode) {
          treeNode.expanded = false
        }
      }
      this.data.forEach(collapseNode)
      this.expandedKeys = []
    },
    checkPayloadEmpty(payload: string | Buffer | null | undefined): boolean {
      return isPayloadEmpty(payload)
    },
    isTextOverflow(data: TopicTreeNode, node: any): boolean {
      const label = data.connectionInfo ? data.label : displayTopicLevelLabel(node.label)
      const fullText = data.connectionInfo && data.connectionInfo.name ? `${data.connectionInfo.name}@${label}` : label
      return fullText.length > 50
    },
    handleCommand(command: string) {
      switch (command) {
        case 'clearTree':
          this.clearTree()
          break
        case 'visualizeTree':
          this.selectedTreeRoot = this.data.length > 0 ? this.data[0].id : null
          this.visualizeTreeDialogVisible = true
          break
        case 'syncConnection':
          this.syncConnection()
          break
      }
    },
    convertToEChartsFormat(node: TopicTreeNode): EChartsTreeNode {
      // For topic levels, pass raw label into `name` so path joining stays lossless;
      // empty levels are displayed as '/' via label formatting below.
      const label = node.connectionInfo ? node.label : displayTopicLevelLabel(node.label)
      const result: EChartsTreeNode = {
        name: node.connectionInfo ? label : node.label,
        id: node.id,
        label,
        messageCount: node.messageCount || 0,
        subTopicCount: node.subTopicCount || 0,
        message: node.message,
      }

      if (node.children && node.children.length > 0) {
        result.children = node.children.map((child) => this.convertToEChartsFormat(child))
      }

      return result
    },
    clearTree() {
      this.$emit('clear-tree')
    },
    syncConnection() {
      this.$emit('sync-connection')
    },
    handleVisualizeTreeDialogClose() {
      this.selectedTreeRoot = null
    },
    handleVisualizeTreeDialogOpen() {
      const expandLevel = localStorage.getItem('tree-view-expand-level')
      this.defaultExpandLevel = expandLevel ? parseInt(expandLevel) : 4
    },
    handleExpandLevelChange(val: number) {
      localStorage.setItem('tree-view-expand-level', val.toString())
    },
  },
})
</script>

<style lang="scss">
.tree-view {
  .tree-view-header {
    .tree-view-header-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      .tree-operations {
        margin-left: 10px;
        .more-btn {
          .iconfont {
            font-size: 12px;
            position: relative;
            top: 2px;
          }
        }
      }
      .el-button,
      .el-button.is-disabled {
        border: 1px solid var(--color-border-default);
        background: transparent;
        color: var(--color-text-default);
        &:not(.is-disabled) {
          &:hover {
            border: 1px solid var(--color-main-green);
            color: var(--color-main-green);
          }
        }
      }
      .el-button.is-disabled {
        color: var(--color-text-light);
      }
      .el-button.clear-btn:not(.is-disabled):hover {
        border: 1px solid var(--color-minor-red);
        color: var(--color-minor-red);
      }
    }
  }

  .el-tree-node__content {
    border-radius: 8px;
    height: 32px;
    line-height: 32px;
    padding-left: 0px !important;
  }
  .el-tree-node__content:hover,
  .el-tree-node:focus > .el-tree-node__content {
    background-color: var(--color-bg-item);
  }
  .el-tree-node__content > .el-tree-node__expand-icon {
    padding: 6px;
  }
  .custom-tree-node {
    display: flex;
    justify-content: space-between;
    width: 100%;
    margin-right: 6px;
    min-width: 0;
    .tree-node-meta {
      color: var(--color-text-light);
      flex-shrink: 0;
      margin-left: 8px;
    }
    .tree-node-row {
      display: flex;
      align-items: center;
      min-width: 0;
      flex: 1;
      overflow: hidden;
      .tree-node-label {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
        flex: 1;
      }
      .value-tag {
        max-width: 200px;
        width: auto;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        flex-shrink: 0;
        margin-left: 8px;
      }
    }
  }
  // Disable Element Plus per-node collapse animations so bulk expand/collapse stays fast.
  .el-tree-node__children {
    padding-left: 12px;
    width: 100%;
    transition: none !important;
    animation: none !important;
  }
  .el-collapse-transition-enter-active,
  .el-collapse-transition-leave-active {
    transition: none !important;
    animation: none !important;
  }
  .el-tree__empty-text {
    color: var(--color-text-light);
  }
}
</style>

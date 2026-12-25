<template>
  <div class="connection-package-tree">
    <div class="tree-toolbar">
      <el-input
        v-model="searchKeyword"
        size="small"
        clearable
        prefix-icon="el-icon-search"
        class="tree-search"
        :placeholder="$t('connections.pkgSearchPlaceholder')"
      />
      <div class="tree-actions">
        <el-button link size="small" @click="selectAll">{{ $t('connections.pkgSelectAll') }}</el-button>
        <el-button link size="small" @click="clearSelection">{{ $t('connections.pkgClearSelection') }}</el-button>
        <el-button link size="small" @click="selectGroupsOnly">
          {{ $t('connections.pkgSelectGroupsOnly') }}
        </el-button>
      </div>
    </div>
    <div class="tree-summary">
      {{
        $t('connections.pkgSelectedSummary', {
          connections: selectedConnectionCount,
          groups: selectedCollectionCount,
        })
      }}
    </div>
    <div class="tree-container">
      <el-tree
        ref="tree"
        :data="treeData"
        node-key="id"
        show-checkbox
        check-strictly
        :default-expand-all="defaultExpandAll"
        :props="treeProps"
        :filter-node-method="filterNode"
        @check="handleCheck"
      >
        <template #default="{ data }">
          <span class="pkg-tree-node">
            <el-icon v-if="data.isCollection" class="el-icon-folder pkg-node-icon"><el-icon-folder /></el-icon>
            <i v-else class="iconfont icon-connections pkg-node-icon"></i>
            <span class="pkg-node-name" :title="data.name">{{ data.name }}</span>
            <span v-if="!data.isCollection" class="pkg-node-meta">{{ data.host }}:{{ data.port }}</span>
          </span>
        </template>
      </el-tree>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'

interface FlatIndex {
  parentById: Map<string, string | null>
  collectionIds: string[]
  connectionIds: string[]
}

interface TreeRef {
  filter: (value: string) => void
  setCheckedKeys: (keys: string[]) => void
}

const buildIndex = (nodes: ConnectionModelTree[]): FlatIndex => {
  const parentById = new Map<string, string | null>()
  const collectionIds: string[] = []
  const connectionIds: string[] = []

  const visit = (items: ConnectionModelTree[], parentId: string | null) => {
    for (const item of items) {
      if (!item || !item.id) continue
      parentById.set(item.id, parentId)
      if (item.isCollection) {
        collectionIds.push(item.id)
        if (Array.isArray(item.children)) {
          visit(item.children, item.id)
        }
      } else {
        connectionIds.push(item.id)
      }
    }
  }
  visit(nodes, null)
  return { parentById, collectionIds, connectionIds }
}

const collectAncestors = (id: string, parentById: Map<string, string | null>): string[] => {
  const ancestors: string[] = []
  const visited = new Set<string>()
  let cursor = parentById.get(id) ?? null
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    ancestors.push(cursor)
    cursor = parentById.get(cursor) ?? null
  }
  return ancestors
}

export default defineComponent({
  name: 'ConnectionPackageTree',
  props: {
    treeData: {
      type: Array as PropType<ConnectionModelTree[]>,
      default: () => [],
    },
    checkedKeys: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    defaultExpandAll: {
      type: Boolean,
      default: true,
    },
  },
  emits: ['change'],
  data() {
    return {
      searchKeyword: '',
      internalCheckedKeys: [] as string[],
      filterTimer: null as ReturnType<typeof setTimeout> | null,
      treeProps: {
        label: 'name',
        children: 'children',
      },
    }
  },
  computed: {
    index(): FlatIndex {
      return buildIndex(this.treeData)
    },
    selectedConnectionCount(): number {
      const connSet = new Set(this.index.connectionIds)
      return this.internalCheckedKeys.filter((id) => connSet.has(id)).length
    },
    selectedCollectionCount(): number {
      const colSet = new Set(this.index.collectionIds)
      return this.internalCheckedKeys.filter((id) => colSet.has(id)).length
    },
  },
  watch: {
    searchKeyword(val: string) {
      if (this.filterTimer !== null) {
        clearTimeout(this.filterTimer)
      }
      this.filterTimer = setTimeout(() => {
        const tree = this.$refs.tree as TreeRef | undefined
        tree?.filter(val)
      }, 120)
    },
    checkedKeys: {
      immediate: true,
      handler(keys: string[]) {
        const next = this.withAncestors(keys ?? [])
        this.internalCheckedKeys = next
        this.$nextTick(() => {
          const tree = this.$refs.tree as TreeRef | undefined
          tree?.setCheckedKeys(next)
        })
      },
    },
    treeData() {
      this.$nextTick(() => {
        const tree = this.$refs.tree as TreeRef | undefined
        tree?.setCheckedKeys(this.internalCheckedKeys)
        if (this.searchKeyword) {
          tree?.filter(this.searchKeyword)
        }
      })
    },
  },
  beforeUnmount() {
    if (this.filterTimer !== null) {
      clearTimeout(this.filterTimer)
      this.filterTimer = null
    }
  },
  methods: {
    filterNode(value: string, data: ConnectionModelTree): boolean {
      if (!value) return true
      const query = value.trim().toLowerCase()
      if (!query) return true
      const nameMatch = (data.name ?? '').toLowerCase().includes(query)
      if (nameMatch) return true
      if (!data.isCollection) {
        const endpoint = `${data.host ?? ''}:${data.port ?? ''}`.toLowerCase()
        return endpoint.includes(query)
      }
      return false
    },
    withAncestors(keys: string[]): string[] {
      const connSet = new Set(this.index.connectionIds)
      const result = new Set<string>(keys)
      for (const key of keys) {
        if (connSet.has(key)) {
          for (const ancestorId of collectAncestors(key, this.index.parentById)) {
            result.add(ancestorId)
          }
        }
      }
      return Array.from(result)
    },
    handleCheck(data: ConnectionModelTree, checkedInfo: { checkedKeys: string[] }) {
      let nextKeys = checkedInfo.checkedKeys.slice()
      // Checking a connection pulls in its ancestor groups; checking a group stays strictly on that group.
      if (data && !data.isCollection && data.id && nextKeys.includes(data.id)) {
        nextKeys = this.withAncestors(nextKeys)
        const tree = this.$refs.tree as TreeRef | undefined
        tree?.setCheckedKeys(nextKeys)
      }
      this.internalCheckedKeys = nextKeys
      this.emitChange()
    },
    emitChange() {
      this.$emit('change', {
        checkedKeys: this.getCheckedKeys(),
        connectionIds: this.getCheckedConnectionIds(),
        collectionIds: this.getCheckedCollectionIds(),
      })
    },
    getCheckedKeys(): string[] {
      return this.internalCheckedKeys.slice()
    },
    getCheckedConnectionIds(): string[] {
      const connSet = new Set(this.index.connectionIds)
      return this.internalCheckedKeys.filter((id) => connSet.has(id))
    },
    getCheckedCollectionIds(): string[] {
      const colSet = new Set(this.index.collectionIds)
      return this.internalCheckedKeys.filter((id) => colSet.has(id))
    },
    setCheckedKeys(keys: string[]) {
      const next = this.withAncestors(keys)
      this.internalCheckedKeys = next
      const tree = this.$refs.tree as TreeRef | undefined
      tree?.setCheckedKeys(next)
      this.emitChange()
    },
    selectAll() {
      const all = [...this.index.collectionIds, ...this.index.connectionIds]
      this.setCheckedKeys(all)
    },
    clearSelection() {
      this.internalCheckedKeys = []
      const tree = this.$refs.tree as TreeRef | undefined
      tree?.setCheckedKeys([])
      this.emitChange()
    },
    selectGroupsOnly() {
      this.setCheckedKeys(this.index.collectionIds.slice())
    },
  },
})
</script>

<style lang="scss" scoped>
.connection-package-tree {
  .tree-toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 6px;
    .tree-search {
      flex: 1;
    }
    .tree-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
  }
  .tree-summary {
    font-size: 12px;
    color: var(--color-text-light);
    margin-bottom: 8px;
  }
  .tree-container {
    max-height: 240px;
    overflow-y: auto;
    border: 1px solid var(--color-border-default);
    border-radius: 6px;
    padding: 6px 4px;
    background-color: var(--color-bg-normal);
    :deep(.el-tree) {
      background-color: transparent;
      color: var(--color-text-default);
    }
    :deep(.el-tree-node__content:hover) {
      background-color: var(--color-bg-item);
    }
  }
  .pkg-tree-node {
    display: flex;
    align-items: center;
    min-width: 0;
    flex: 1;
    gap: 6px;
    padding-right: 8px;
    .pkg-node-icon {
      flex-shrink: 0;
      color: var(--color-text-light);
    }
    .pkg-node-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pkg-node-meta {
      margin-left: auto;
      font-size: 12px;
      color: var(--color-text-light);
      flex-shrink: 0;
    }
  }
}
</style>

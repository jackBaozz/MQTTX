<template>
  <div class="connection-package-tree">
    <div class="tree-toolbar">
      <el-input
        v-model="searchKeyword"
        size="mini"
        clearable
        prefix-icon="el-icon-search"
        class="tree-search"
        :placeholder="$t('connections.pkgSearchPlaceholder')"
      />
      <div class="tree-actions">
        <el-button type="text" size="mini" @click="selectAll">{{ $t('connections.pkgSelectAll') }}</el-button>
        <el-button type="text" size="mini" @click="clearSelection">{{ $t('connections.pkgClearSelection') }}</el-button>
        <el-button type="text" size="mini" @click="selectGroupsOnly">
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
        <span slot-scope="{ data }" class="pkg-tree-node">
          <i v-if="data.isCollection" class="el-icon-folder pkg-node-icon"></i>
          <i v-else class="iconfont icon-connections pkg-node-icon"></i>
          <span class="pkg-node-name" :title="data.name">{{ data.name }}</span>
          <span v-if="!data.isCollection" class="pkg-node-meta">{{ data.host }}:{{ data.port }}</span>
        </span>
      </el-tree>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { ElTree } from 'element-ui/types/tree'

interface FlatIndex {
  parentById: Map<string, string | null>
  collectionIds: string[]
  connectionIds: string[]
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

@Component
export default class ConnectionPackageTree extends Vue {
  @Prop({ default: () => [] }) public treeData!: ConnectionModelTree[]
  @Prop({ default: () => [] }) public checkedKeys!: string[]
  @Prop({ default: true }) public defaultExpandAll!: boolean

  private searchKeyword = ''
  private internalCheckedKeys: string[] = []
  private filterTimer: ReturnType<typeof setTimeout> | null = null
  private treeProps = {
    label: 'name',
    children: 'children',
  }

  private get index(): FlatIndex {
    return buildIndex(this.treeData)
  }

  private get selectedConnectionCount(): number {
    const connSet = new Set(this.index.connectionIds)
    return this.internalCheckedKeys.filter((id) => connSet.has(id)).length
  }

  private get selectedCollectionCount(): number {
    const colSet = new Set(this.index.collectionIds)
    return this.internalCheckedKeys.filter((id) => colSet.has(id)).length
  }

  @Watch('searchKeyword')
  private onSearchKeywordChanged(val: string) {
    if (this.filterTimer !== null) {
      clearTimeout(this.filterTimer)
    }
    this.filterTimer = setTimeout(() => {
      const tree = this.$refs.tree as ElTree<string, ConnectionModelTree> | undefined
      tree?.filter(val)
    }, 120)
  }

  @Watch('checkedKeys', { immediate: true })
  private onCheckedKeysPropChanged(keys: string[]) {
    const next = this.withAncestors(keys ?? [])
    this.internalCheckedKeys = next
    this.$nextTick(() => {
      const tree = this.$refs.tree as ElTree<string, ConnectionModelTree> | undefined
      tree?.setCheckedKeys(next)
    })
  }

  @Watch('treeData')
  private onTreeDataChanged() {
    this.$nextTick(() => {
      const tree = this.$refs.tree as ElTree<string, ConnectionModelTree> | undefined
      tree?.setCheckedKeys(this.internalCheckedKeys)
      if (this.searchKeyword) {
        tree?.filter(this.searchKeyword)
      }
    })
  }

  private filterNode(value: string, data: ConnectionModelTree): boolean {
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
  }

  private withAncestors(keys: string[]): string[] {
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
  }

  private handleCheck(data: ConnectionModelTree, checkedInfo: { checkedKeys: string[] }) {
    let nextKeys = checkedInfo.checkedKeys.slice()
    // Checking a connection pulls in its ancestor groups; checking a group stays strictly on that group.
    if (data && !data.isCollection && data.id && nextKeys.includes(data.id)) {
      nextKeys = this.withAncestors(nextKeys)
      const tree = this.$refs.tree as ElTree<string, ConnectionModelTree> | undefined
      tree?.setCheckedKeys(nextKeys)
    }
    this.internalCheckedKeys = nextKeys
    this.emitChange()
  }

  private emitChange() {
    this.$emit('change', {
      checkedKeys: this.getCheckedKeys(),
      connectionIds: this.getCheckedConnectionIds(),
      collectionIds: this.getCheckedCollectionIds(),
    })
  }

  public getCheckedKeys(): string[] {
    return this.internalCheckedKeys.slice()
  }

  public getCheckedConnectionIds(): string[] {
    const connSet = new Set(this.index.connectionIds)
    return this.internalCheckedKeys.filter((id) => connSet.has(id))
  }

  public getCheckedCollectionIds(): string[] {
    const colSet = new Set(this.index.collectionIds)
    return this.internalCheckedKeys.filter((id) => colSet.has(id))
  }

  public setCheckedKeys(keys: string[]) {
    const next = this.withAncestors(keys)
    this.internalCheckedKeys = next
    const tree = this.$refs.tree as ElTree<string, ConnectionModelTree> | undefined
    tree?.setCheckedKeys(next)
    this.emitChange()
  }

  public selectAll() {
    const all = [...this.index.collectionIds, ...this.index.connectionIds]
    this.setCheckedKeys(all)
  }

  public clearSelection() {
    this.internalCheckedKeys = []
    const tree = this.$refs.tree as ElTree<string, ConnectionModelTree> | undefined
    tree?.setCheckedKeys([])
    this.emitChange()
  }

  public selectGroupsOnly() {
    this.setCheckedKeys(this.index.collectionIds.slice())
  }

  private beforeDestroy() {
    if (this.filterTimer !== null) {
      clearTimeout(this.filterTimer)
      this.filterTimer = null
    }
  }
}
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
    ::v-deep .el-tree {
      background-color: transparent;
      color: var(--color-text-default);
    }
    ::v-deep .el-tree-node__content:hover {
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

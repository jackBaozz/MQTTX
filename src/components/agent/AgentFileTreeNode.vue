<template>
  <li class="ft-item">
    <button
      v-if="node.type === 'folder'"
      type="button"
      class="ft-row ft-folder"
      :style="{ paddingLeft: `${depth * 14 + 8}px` }"
      :aria-expanded="String(isExpanded)"
      @click="$emit('toggle-folder', node.path)"
    >
      <el-icon class="ft-chev" :class="isExpanded ? 'el-icon-arrow-down' : 'el-icon-arrow-right'" aria-hidden="true">
        <component :is="isExpanded ? 'el-icon-arrow-down' : 'el-icon-arrow-right'" />
      </el-icon>
      <el-icon class="ft-ico" :class="isExpanded ? 'el-icon-folder-opened' : 'el-icon-folder'" aria-hidden="true">
        <component :is="isExpanded ? 'el-icon-folder-opened' : 'el-icon-folder'" />
      </el-icon>
      <span class="ft-name" :title="node.path">{{ node.name }}</span>
    </button>
    <button
      v-else
      type="button"
      class="ft-row ft-file"
      :class="{ selected: selectedPath === node.path }"
      :style="{ paddingLeft: `${depth * 14 + 22}px` }"
      @click="$emit('select-file', node.path)"
    >
      <el-icon class="ft-ico el-icon-document" aria-hidden="true"><el-icon-document /></el-icon>
      <span class="ft-name" :title="node.path">{{ node.name }}</span>
      <span v-if="typeof node.size === 'number'" class="ft-size">{{ formatSize(node.size) }}</span>
    </button>
    <ul v-if="node.type === 'folder' && isExpanded && node.children && node.children.length" class="ft-children">
      <agent-file-tree-node
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :expanded-folders="expandedFolders"
        :selected-path="selectedPath"
        @toggle-folder="$emit('toggle-folder', $event)"
        @select-file="$emit('select-file', $event)"
      />
    </ul>
  </li>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import type { FileTreeNode } from '@/utils/ai/agent/fileTree'
import { formatBytes } from '@/utils/formatter'

export default defineComponent({
  name: 'AgentFileTreeNode',
  props: {
    node: {
      type: Object as PropType<FileTreeNode>,
      required: true,
    },
    depth: {
      type: Number,
      default: 0,
    },
    expandedFolders: {
      type: Object as PropType<Record<string, boolean>>,
      required: true,
    },
    selectedPath: {
      type: String as PropType<string | null>,
      default: null,
    },
  },
  emits: ['toggle-folder', 'select-file'],
  computed: {
    isExpanded(): boolean {
      return Boolean(this.expandedFolders[this.node.path])
    },
  },
  methods: {
    formatSize(size: number): string {
      return formatBytes(size)
    },
  },
})
</script>

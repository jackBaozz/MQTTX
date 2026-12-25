<template>
  <div :class="depth === 0 ? 'tree-view-wrapper' : undefined">
    <div class="tree-view-item">
      <!-- Object / Array collapsible node -->
      <div v-if="isExpandable" class="tree-view-item-node">
        <span
          class="tree-view-item-key tree-view-item-key-with-chevron"
          :class="{ opened: open }"
          @click="toggleOpen"
          >{{ displayKey }}</span
        >
        <span v-show="!open" class="tree-view-item-hint" @click="toggleOpen">{{ hintText }}</span>
        <template v-if="!options.limitRenderDepth || open">
          <div v-show="open" class="tree-view-item-children">
            <JsonTreeView
              v-for="(entry, index) in childEntries"
              :key="entry.key"
              :data="entry.value"
              :options="options"
              :item-key="entry.key"
              :depth="depth + 1"
              :is-last="index === childEntries.length - 1"
            />
          </div>
        </template>
      </div>
      <!-- Primitive leaf node (always rendered via safe text interpolation, never v-html) -->
      <div v-else class="tree-view-item-leaf">
        <span v-if="displayKey" class="tree-view-item-key">{{ displayKey }}</span>
        <a
          v-if="isLinkValue"
          :href="String(data)"
          target="_blank"
          rel="noopener noreferrer"
          class="tree-view-item-value tree-view-item-value-string"
          >{{ formattedValue }}</a
        >
        <span v-else class="tree-view-item-value" :class="valueClass">{{ formattedValue }}</span>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'

export interface TreeViewOptions {
  maxDepth?: number
  rootObjectKey?: string
  modifiable?: boolean
  link?: boolean
  limitRenderDepth?: boolean
}

interface TreeEntry {
  key: string | number
  value: unknown
}

export default defineComponent({
  name: 'JsonTreeView',
  props: {
    data: {
      type: null as unknown as PropType<any>,
      default: undefined,
    },
    options: {
      type: Object as PropType<TreeViewOptions>,
      default: () => ({
        maxDepth: 4,
        rootObjectKey: 'root',
        modifiable: false,
        link: false,
        limitRenderDepth: false,
      }),
    },
    itemKey: {
      type: [String, Number] as PropType<string | number | undefined>,
      default: undefined,
    },
    depth: {
      type: Number,
      default: 0,
    },
    isLast: {
      type: Boolean,
      default: true,
    },
  },
  data() {
    const maxDepth = this.options?.maxDepth ?? 4
    return {
      open: this.depth < maxDepth,
    }
  },
  computed: {
    isArray(): boolean {
      return Array.isArray(this.data)
    },
    isObject(): boolean {
      return this.data !== null && typeof this.data === 'object' && !Array.isArray(this.data)
    },
    isExpandable(): boolean {
      return this.isArray || this.isObject
    },
    childEntries(): TreeEntry[] {
      if (this.isArray) {
        return (this.data as unknown[]).map((value, index) => ({ key: index, value }))
      }
      if (this.isObject) {
        return Object.keys(this.data as Record<string, unknown>).map((key) => ({
          key,
          value: (this.data as Record<string, unknown>)[key],
        }))
      }
      return []
    },
    displayKey(): string {
      if (this.depth === 0) {
        const rootKey = this.options?.rootObjectKey
        return rootKey ? `${rootKey}:` : ''
      }
      if (typeof this.itemKey === 'number') {
        return `${this.itemKey}:`
      }
      if (typeof this.itemKey === 'string') {
        return `"${this.itemKey}":`
      }
      return ''
    },
    hintText(): string {
      const count = this.childEntries.length
      if (this.isArray) {
        return `[${count} ${count === 1 ? 'item' : 'items'}]`
      }
      return `{${count} ${count === 1 ? 'item' : 'items'}}`
    },
    valueClass(): string {
      if (this.data === null || this.data === undefined) {
        return 'tree-view-item-value-null'
      }
      const valueType = typeof this.data
      if (valueType === 'string') return 'tree-view-item-value-string'
      if (valueType === 'number') return 'tree-view-item-value-number'
      if (valueType === 'boolean') return 'tree-view-item-value-boolean'
      return 'tree-view-item-value-null'
    },
    formattedValue(): string {
      if (this.data === null) return 'null'
      if (this.data === undefined) return 'undefined'
      if (typeof this.data === 'string') return `"${this.data}"`
      return String(this.data)
    },
    isLinkValue(): boolean {
      return Boolean(this.options?.link && typeof this.data === 'string' && /^https?:\/\//i.test(this.data))
    },
  },
  methods: {
    toggleOpen(): void {
      this.open = !this.open
    },
  },
})
</script>

<style lang="scss" scoped>
.tree-view-wrapper {
  overflow: auto;
}

.tree-view-item {
  font-family: monaco, monospace;
  font-size: 14px;
  line-height: 1.6;
  margin-left: 18px;
}

.tree-view-wrapper > .tree-view-item {
  margin-left: 0;
}

.tree-view-item-node {
  cursor: pointer;
  position: relative;
  white-space: nowrap;
}

.tree-view-item-leaf {
  white-space: nowrap;
}

.tree-view-item-key {
  font-weight: bold;
  margin-right: 4px;
}

.tree-view-item-key-with-chevron {
  padding-left: 14px;
  position: relative;
  display: inline-block;
  cursor: pointer;

  &::before {
    color: var(--color-text-light, #444);
    content: '\25b6';
    font-size: 10px;
    left: 1px;
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    transition: transform 0.1s ease;
  }

  &.opened::before {
    transform: translateY(-50%) rotate(90deg);
  }
}

.tree-view-item-hint {
  color: var(--color-text-light, #ccc);
  margin-left: 4px;
  cursor: pointer;
}

.tree-view-item-value {
  white-space: pre-wrap;
  word-break: break-word;
}
</style>

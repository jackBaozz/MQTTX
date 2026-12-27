<template>
  <el-dialog
    v-model="dialogVisible"
    :title="$t('monitor.manageTopicsTitle')"
    width="640px"
    class="monitor-dialog topic-manager-dialog"
    append-to-body
  >
    <div class="topic-manager-body">
      <div class="topic-add-bar">
        <el-input
          v-model="draftTopic"
          size="small"
          clearable
          class="custom-topic-input"
          :placeholder="$t('monitor.customTopicInputPlaceholder')"
          @input="addError = ''"
          @keyup.enter="handleAddTopic"
        />
        <el-button type="primary" size="small" icon="el-icon-plus" class="add-custom-topic-btn" @click="handleAddTopic">
          {{ $t('monitor.addTopic') }}
        </el-button>
      </div>

      <div v-if="addError" class="inline-error">{{ addError }}</div>

      <div class="topic-add-meta">
        <el-checkbox v-if="selectionEnabled" v-model="autoSelectOnAdd">{{
          $t('monitor.autoSelectNewTopic')
        }}</el-checkbox>
        <div class="format-hint">{{ $t('monitor.subscribeTopicTip') }}</div>
      </div>

      <div class="custom-topic-list">
        <div v-if="localCustomTopics.length === 0" class="topic-list-empty">
          {{ $t('monitor.noCustomTopics') }}
        </div>
        <div v-for="(topic, idx) in localCustomTopics" :key="topic" class="custom-topic-item">
          <div class="topic-item-row">
            <el-checkbox
              v-if="selectionEnabled"
              :model-value="localSelectedTopics.includes(topic)"
              @update:model-value="toggleSelect(topic, Boolean($event))"
            />
            <template v-if="editingIndex === idx">
              <el-input
                v-model="editDraft"
                size="small"
                class="edit-topic-input"
                @input="editError = ''"
                @keyup.enter="confirmEdit(idx)"
                @keyup.esc="cancelEdit"
              />
              <el-button link type="primary" size="small" icon="el-icon-check" @click="confirmEdit(idx)">
                {{ $t('common.confirm') }}
              </el-button>
              <el-button link size="small" icon="el-icon-close" @click="cancelEdit">
                {{ $t('common.cancel') }}
              </el-button>
            </template>
            <template v-else>
              <span class="topic-text" :title="topic">{{ topic }}</span>
              <el-tag
                v-if="selectionEnabled && localSelectedTopics.includes(topic)"
                size="small"
                type="success"
                effect="plain"
                class="selected-tag"
              >
                {{ $t('monitor.selectedForMonitor') }}
              </el-tag>
              <el-button link size="small" icon="el-icon-edit" class="edit-topic-btn" @click="startEdit(idx, topic)">
                {{ $t('common.edit') }}
              </el-button>
              <el-button
                link
                size="small"
                icon="el-icon-delete"
                class="delete-topic-btn danger-btn"
                @click="handleDelete(topic)"
              >
                {{ $t('common.delete') }}
              </el-button>
            </template>
          </div>
          <div v-if="editingIndex === idx && editError" class="inline-error inline-error--row">{{ editError }}</div>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button type="primary" size="small" @click="dialogVisible = false">{{ $t('common.confirm') }}</el-button>
    </template>
  </el-dialog>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { normalizeConsumerTopicFilter } from '@/utils/monitorProtocol'

export default defineComponent({
  name: 'MonitorTopicManagerDialog',
  props: {
    visible: {
      type: Boolean,
      default: false,
    },
    customTopics: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    selectedTopics: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    preservedTopics: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    selectionEnabled: {
      type: Boolean,
      default: true,
    },
  },
  emits: ['update:visible', 'change'],
  data() {
    return {
      localCustomTopics: [] as string[],
      localSelectedTopics: [] as string[],
      draftTopic: '',
      addError: '',
      autoSelectOnAdd: true,
      editingIndex: -1,
      editDraft: '',
      editError: '',
    }
  },
  computed: {
    dialogVisible: {
      get(): boolean {
        return this.visible
      },
      set(val: boolean) {
        this.$emit('update:visible', val)
      },
    },
  },
  watch: {
    visible(isOpen: boolean) {
      if (isOpen) {
        this.syncFromProps()
        this.draftTopic = ''
        this.addError = ''
        this.cancelEdit()
      }
    },
    customTopics: {
      deep: true,
      handler(next: string[]) {
        this.localCustomTopics = [...(next || [])]
      },
    },
    selectedTopics: {
      deep: true,
      handler(next: string[]) {
        this.localSelectedTopics = [...(next || [])]
      },
    },
  },
  methods: {
    syncFromProps() {
      this.localCustomTopics = [...(this.customTopics || [])]
      this.localSelectedTopics = [...(this.selectedTopics || [])]
    },
    emitChange() {
      this.$emit('change', {
        customTopics: [...this.localCustomTopics],
        selectedTopics: [...this.localSelectedTopics],
      })
    },
    handleAddTopic() {
      const parts = this.draftTopic
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      if (parts.length === 0) {
        this.addError = this.$t('monitor.enterTopicRequired') as string
        return
      }
      const normalizedBatch: string[] = []
      const seenBatch = new Set<string>()
      for (const part of parts) {
        let normalized: string
        try {
          normalized = normalizeConsumerTopicFilter(part)
        } catch (err) {
          this.addError = err instanceof Error ? err.message : String(err)
          return
        }
        if (this.localCustomTopics.includes(normalized)) {
          this.addError = `${this.$t('monitor.topicAlreadyExists')}: ${normalized}`
          return
        }
        if (!seenBatch.has(normalized)) {
          seenBatch.add(normalized)
          normalizedBatch.push(normalized)
        }
      }
      this.localCustomTopics = [...this.localCustomTopics, ...normalizedBatch]
      if (this.autoSelectOnAdd && this.selectionEnabled) {
        const nextSelected = [...this.localSelectedTopics]
        for (const topic of normalizedBatch) {
          if (!nextSelected.includes(topic)) {
            nextSelected.push(topic)
          }
        }
        this.localSelectedTopics = nextSelected
      }
      this.draftTopic = ''
      this.addError = ''
      this.emitChange()
    },
    toggleSelect(topic: string, checked: boolean) {
      if (checked) {
        if (!this.localSelectedTopics.includes(topic)) {
          this.localSelectedTopics = [...this.localSelectedTopics, topic]
          this.emitChange()
        }
      } else if (this.localSelectedTopics.includes(topic)) {
        this.localSelectedTopics = this.localSelectedTopics.filter((t) => t !== topic)
        this.emitChange()
      }
    },
    startEdit(idx: number, topic: string) {
      this.editingIndex = idx
      this.editDraft = topic
      this.editError = ''
    },
    cancelEdit() {
      this.editingIndex = -1
      this.editDraft = ''
      this.editError = ''
    },
    confirmEdit(idx: number) {
      const oldTopic = this.localCustomTopics[idx]
      if (oldTopic === undefined) return
      const trimmed = this.editDraft.trim()
      if (!trimmed) {
        this.editError = this.$t('monitor.enterTopicRequired') as string
        return
      }
      let normalized: string
      try {
        normalized = normalizeConsumerTopicFilter(trimmed)
      } catch (err) {
        this.editError = err instanceof Error ? err.message : String(err)
        return
      }
      if (normalized !== oldTopic && this.localCustomTopics.includes(normalized)) {
        this.editError = `${this.$t('monitor.topicAlreadyExists')}: ${normalized}`
        return
      }
      const nextCustom = [...this.localCustomTopics]
      nextCustom[idx] = normalized
      this.localCustomTopics = nextCustom
      if (this.localSelectedTopics.includes(oldTopic)) {
        const nextSelected: string[] = []
        const seen = new Set<string>()
        for (const item of this.localSelectedTopics) {
          const val = item === oldTopic ? normalized : item
          if (!seen.has(val)) {
            seen.add(val)
            nextSelected.push(val)
          }
        }
        this.localSelectedTopics = nextSelected
      }
      this.cancelEdit()
      this.emitChange()
    },
    async handleDelete(topic: string) {
      try {
        await this.$confirm(
          String(this.$t('monitor.deleteTopicConfirm', { topic })),
          String(this.$t('common.warning')),
          {
            type: 'warning',
            confirmButtonText: String(this.$t('common.delete')),
            cancelButtonText: String(this.$t('common.cancel')),
          },
        )
      } catch {
        return
      }
      const deleteIdx = this.localCustomTopics.indexOf(topic)
      this.localCustomTopics = this.localCustomTopics.filter((t) => t !== topic)
      if (!this.preservedTopics.includes(topic)) {
        this.localSelectedTopics = this.localSelectedTopics.filter((t) => t !== topic)
      }
      if (this.editingIndex === deleteIdx || this.editingIndex >= this.localCustomTopics.length) {
        this.cancelEdit()
      } else if (deleteIdx !== -1 && deleteIdx < this.editingIndex) {
        this.editingIndex -= 1
      }
      this.emitChange()
    },
  },
})
</script>

<style lang="scss" scoped>
.topic-manager-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.topic-add-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  .custom-topic-input {
    flex: 1;
    min-width: 0;
  }
  .add-custom-topic-btn {
    flex-shrink: 0;
  }
}

.inline-error {
  font-size: 12px;
  color: var(--color-minor-red);
  line-height: 1.4;
  &--row {
    margin-top: 6px;
    padding-left: 24px;
  }
}

.topic-add-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  .format-hint {
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--color-text-light);
  }
}

.custom-topic-list {
  max-height: 224px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-gutter: stable;
  &::-webkit-scrollbar {
    width: 8px;
    display: block;
  }
  &::-webkit-scrollbar-track {
    background: var(--color-bg-primary);
    border-radius: 4px;
  }
  &::-webkit-scrollbar-thumb {
    background: var(--color-bg-scrollbar, rgba(144, 147, 153, 0.4));
    border-radius: 4px;
  }
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  background: var(--color-bg-primary);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.topic-list-empty {
  padding: 24px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--color-text-light);
}

.custom-topic-item {
  padding: 8px 10px;
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  background: var(--color-bg-normal);
  .topic-item-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .topic-text {
    flex: 1;
    min-width: 0;
    font-family: monospace;
    font-size: 12.5px;
    color: var(--color-text-title);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .edit-topic-input {
    flex: 1;
    min-width: 0;
  }
  .selected-tag {
    flex-shrink: 0;
  }
}
</style>

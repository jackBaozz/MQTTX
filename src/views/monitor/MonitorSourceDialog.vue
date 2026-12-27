<template>
  <my-dialog
    v-model:visible="showDialog"
    :title="isEdit ? $t('monitor.editSource') : $t('monitor.newSource')"
    width="640px"
    class="monitor-dialog"
    append-to-body
    :confirm-loading="saving"
    :btn-disabled="confirmDisabled"
    @confirm="handleSave"
    @close="handleClose"
  >
    <el-form label-position="left" label-width="110px" size="small" class="source-form">
      <el-form-item :label="$t('monitor.connection')" required>
        <MonitorConnectionSelect
          v-model="form.connectionId"
          width="100%"
          show-test-all
          show-status-hint
          @change="handleConnectionChange"
        />
      </el-form-item>
      <el-form-item :label="$t('monitor.sourceTopicsLabel')" required>
        <div class="topics-field">
          <el-select
            v-model="subscribeTopicsModel"
            multiple
            filterable
            allow-create
            default-first-option
            :reserve-keyword="false"
            size="small"
            class="topic-select"
            :placeholder="$t('monitor.subscribeTopicPlaceholder')"
            popper-class="monitor-topic-popper"
          >
            <el-option-group v-if="customTopicOptions.length > 0" :label="$t('monitor.customTopicsGroup')">
              <el-option v-for="topic in customTopicOptions" :key="topic" :label="topic" :value="topic" />
            </el-option-group>
            <el-option-group v-if="producerTopicOptions.length > 0" :label="$t('monitor.producerTopicsGroup')">
              <el-option v-for="opt in producerTopicOptions" :key="opt.value" :label="opt.value" :value="opt.value">
                <div class="topic-option-item">
                  <span class="topic-option-value">{{ opt.value }}</span>
                  <span class="topic-option-meta">{{ opt.meta }}</span>
                </div>
              </el-option>
            </el-option-group>
            <el-option-group :label="$t('monitor.wildcardPresetsGroup')">
              <el-option v-for="preset in wildcardPresetOptions" :key="preset" :label="preset" :value="preset" />
            </el-option-group>
          </el-select>
          <div class="topics-actions">
            <el-button
              size="small"
              icon="el-icon-magic-stick"
              :disabled="!form.connectionId"
              @click="useProducerTopics"
            >
              {{ $t('monitor.syncFromProducers') }}
            </el-button>
            <el-button size="small" icon="el-icon-setting" @click="topicManagerVisible = true">
              {{ $t('monitor.manageTopics') }}
            </el-button>
          </div>
        </div>
      </el-form-item>
      <el-form-item :label="$t('monitor.decryptKey')" :required="form.decryptEnabled">
        <div class="decrypt-inline-row">
          <el-input
            v-model="form.decryptKey"
            type="password"
            show-password
            :disabled="!form.decryptEnabled"
            :placeholder="$t('monitor.encryptionKeyPlaceholder')"
            class="decrypt-key-input"
            @keyup.enter="handleSave"
          />
          <div class="decrypt-switch-wrap">
            <el-switch v-model="form.decryptEnabled" size="small" />
            <span class="decrypt-switch-label">{{ $t('monitor.enableDecrypt') }}</span>
          </div>
        </div>
      </el-form-item>
      <div v-if="formError" class="source-form-error">{{ formError }}</div>
    </el-form>
    <MonitorTopicManagerDialog
      v-model:visible="topicManagerVisible"
      :custom-topics="form.customTopics || []"
      :selected-topics="form.subscribeTopics || []"
      :preserved-topics="preservedTopicOptions"
      @change="handleTopicManagerChange"
    />
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { ipcRenderer } from 'electron'
import { v4 as uuidv4 } from 'uuid'
import MyDialog from '@/components/MyDialog.vue'
import {
  ConsumerSourceConfig,
  DEFAULT_MONITOR_SUBSCRIBE_TOPIC,
  ProducerTaskConfig,
  buildMetricTopic,
  normalizeCustomTopicList,
  normalizeConsumerSource,
  parseMonitorTopic,
} from '@/utils/monitorProtocol'
import { validateMonitorPassphrase } from '@/utils/monitorCrypto'
import MonitorConnectionSelect from './MonitorConnectionSelect.vue'
import MonitorTopicManagerDialog from './MonitorTopicManagerDialog.vue'

interface SourceDraft {
  id: string
  connectionId: string
  subscribeTopics: string[]
  customTopics: string[]
  decryptEnabled: boolean
  decryptKey: string
  enabled: boolean
  label?: string
}

export default defineComponent({
  name: 'MonitorSourceDialog',
  components: {
    MyDialog,
    MonitorConnectionSelect,
    MonitorTopicManagerDialog,
  },
  props: {
    visible: {
      type: Boolean,
      default: false,
    },
    source: {
      type: Object as PropType<ConsumerSourceConfig | null>,
      default: null,
    },
    producers: {
      type: Array as PropType<ProducerTaskConfig[]>,
      default: () => [],
    },
    connectionMap: {
      type: Object as PropType<Record<string, ConnectionModel>>,
      default: () => ({}),
    },
    globalCustomTopics: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
  },
  emits: ['update:visible', 'saved'],
  data() {
    return {
      showDialog: this.visible,
      saving: false,
      initializing: false,
      lastConnectionId: '',
      topicManagerVisible: false,
      formError: '',
      form: {
        id: '',
        connectionId: '',
        subscribeTopics: [] as string[],
        customTopics: [] as string[],
        decryptEnabled: false,
        decryptKey: '',
        enabled: true,
      } as SourceDraft,
    }
  },
  computed: {
    isEdit(): boolean {
      return Boolean(this.source)
    },
    subscribeTopicsModel: {
      get(): string[] {
        return this.form.subscribeTopics
      },
      set(vals: string[]) {
        this.form.subscribeTopics = Array.from(new Set((vals || []).map((s) => String(s).trim()).filter(Boolean)))
      },
    },
    customTopicOptions(): string[] {
      return Array.from(new Set((this.form.customTopics || []).map((s) => String(s).trim()).filter(Boolean)))
    },
    wildcardPresetOptions(): string[] {
      return [DEFAULT_MONITOR_SUBSCRIBE_TOPIC, 'telemetry/nodes/#']
    },
    preservedTopicOptions(): string[] {
      return Array.from(new Set([...this.wildcardPresetOptions, ...this.producerTopicOptions.map((o) => o.value)]))
    },
    producerTopicOptions(): Array<{ value: string; meta: string }> {
      const scoped = this.form.connectionId
        ? this.producers.filter((p) => p.connectionId === this.form.connectionId)
        : this.producers
      const seen = new Set<string>()
      const options: Array<{ value: string; meta: string }> = []
      for (const producer of scoped) {
        let topic = ''
        try {
          topic = buildMetricTopic(producer.topicPrefix, producer.nodeId)
        } catch {
          continue
        }
        if (seen.has(topic)) continue
        seen.add(topic)
        const conn = this.connectionMap[producer.connectionId]
        const connLabel = conn ? `${conn.name}@${conn.host}` : ''
        options.push({ value: topic, meta: connLabel ? `${producer.name} · ${connLabel}` : producer.name })
      }
      return options
    },
    confirmDisabled(): boolean {
      return (
        !this.form.connectionId ||
        this.form.subscribeTopics.length === 0 ||
        (this.form.decryptEnabled && Boolean(validateMonitorPassphrase(this.form.decryptKey))) ||
        this.saving
      )
    },
  },
  watch: {
    visible(isOpen: boolean) {
      this.showDialog = isOpen
      if (isOpen) this.resetForm()
    },
    showDialog(val: boolean) {
      this.$emit('update:visible', val)
    },
  },
  methods: {
    resetForm() {
      this.initializing = true
      this.formError = ''
      const globalCustomTopics = Array.isArray(this.globalCustomTopics) ? this.globalCustomTopics : []
      if (this.source) {
        this.form = {
          id: this.source.id,
          connectionId: this.source.connectionId || '',
          subscribeTopics: [...(this.source.subscribeTopics || [])],
          customTopics: Array.from(new Set([...globalCustomTopics, ...(this.source.customTopics || [])])),
          decryptEnabled: Boolean(this.source.decryptEnabled),
          decryptKey: this.source.decryptKey || '',
          enabled: this.source.enabled !== false,
          label: this.source.label,
        }
      } else {
        const firstProducer = this.producers.find((p) => p.connectionId) || null
        let initialTopics: string[] = []
        if (firstProducer) {
          try {
            initialTopics = [buildMetricTopic(firstProducer.topicPrefix, firstProducer.nodeId)]
          } catch {
            initialTopics = []
          }
        }
        this.form = {
          id: `src-${uuidv4().replace(/-/g, '').slice(0, 10)}`,
          connectionId: firstProducer ? firstProducer.connectionId : '',
          subscribeTopics: initialTopics,
          customTopics: [...globalCustomTopics],
          decryptEnabled: Boolean(firstProducer?.encryptionEnabled),
          decryptKey: firstProducer?.encryptionKey || '',
          enabled: true,
        }
      }
      this.lastConnectionId = this.form.connectionId
      this.$nextTick(() => {
        this.initializing = false
      })
    },
    handleConnectionChange(connId: string) {
      if (this.initializing || !connId || connId === this.lastConnectionId) return
      this.lastConnectionId = connId
      const matched = this.producers.filter((p) => p.connectionId === connId)
      const hasCurrentMatch =
        this.form.subscribeTopics.length > 0 &&
        matched.some((p) => {
          try {
            return Boolean(parseMonitorTopic(buildMetricTopic(p.topicPrefix, p.nodeId), this.form.subscribeTopics))
          } catch {
            return false
          }
        })
      if (matched.length > 0 && (this.form.subscribeTopics.length === 0 || !hasCurrentMatch)) {
        this.useProducerTopics()
      }
    },
    useProducerTopics() {
      const matched = this.form.connectionId
        ? this.producers.filter((p) => p.connectionId === this.form.connectionId)
        : this.producers
      if (!matched.length) {
        this.$message.warning(this.$t('monitor.noProducersForConnection') as string)
        return
      }
      const topics: string[] = []
      const keys: string[] = []
      for (const p of matched) {
        try {
          const t = buildMetricTopic(p.topicPrefix, p.nodeId)
          if (!topics.includes(t)) topics.push(t)
        } catch {
          // skip
        }
        if (p.encryptionEnabled && p.encryptionKey) {
          const k = p.encryptionKey.trim()
          if (k && !/\s/.test(k) && !keys.includes(k)) keys.push(k)
        }
      }
      this.form.subscribeTopics = Array.from(new Set([...this.form.subscribeTopics, ...topics]))
      if (keys.length) {
        this.form.decryptEnabled = true
        if (!this.form.decryptKey) this.form.decryptKey = keys[0]
      }
    },
    handleTopicManagerChange(payload: { customTopics: string[]; selectedTopics: string[] }) {
      try {
        this.form.customTopics = normalizeCustomTopicList(payload.customTopics)
        this.form.subscribeTopics = normalizeCustomTopicList(payload.selectedTopics)
        this.formError = ''
      } catch (err) {
        this.formError = err instanceof Error ? err.message : String(err)
      }
    },
    async handleSave() {
      if (this.confirmDisabled) return
      this.saving = true
      this.formError = ''
      try {
        const normalizedTopics = normalizeCustomTopicList(this.form.subscribeTopics)
        if (normalizedTopics.length === 0) throw new Error(String(this.$t('monitor.selectTopicFirst')))
        if (this.form.decryptEnabled) {
          const keyErr = validateMonitorPassphrase(this.form.decryptKey)
          if (keyErr) {
            throw new Error(
              /\s/.test(this.form.decryptKey)
                ? String(this.$t('monitor.encryptionKeyInvalid'))
                : String(this.$t('monitor.decryptKeyRequired')),
            )
          }
        }
        const payload: ConsumerSourceConfig = normalizeConsumerSource({
          id: this.form.id || `src-${uuidv4().replace(/-/g, '').slice(0, 10)}`,
          connectionId: this.form.connectionId,
          subscribeTopics: normalizedTopics,
          customTopics: this.form.customTopics,
          decryptEnabled: this.form.decryptEnabled,
          decryptKey: this.form.decryptKey,
          enabled: this.form.enabled,
          label: this.form.label,
        })
        await ipcRenderer.invoke('monitor:upsertConsumerSource', JSON.parse(JSON.stringify(payload)))
        this.$emit('saved')
        this.showDialog = false
      } catch (err) {
        this.formError = err instanceof Error ? err.message : String(err)
      } finally {
        this.saving = false
      }
    },
    handleClose() {
      this.showDialog = false
    },
  },
})
</script>

<style lang="scss" scoped>
.source-form {
  padding-top: 12px;
}
.topics-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  .topic-select {
    width: 100%;
  }
  .topics-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    .el-button + .el-button {
      margin-left: 0;
    }
  }
}
.decrypt-inline-row {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  .decrypt-key-input {
    flex: 1;
    min-width: 0;
  }
  .decrypt-switch-wrap {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    .decrypt-switch-label {
      font-size: 13px;
      color: var(--color-text-default);
      white-space: nowrap;
    }
  }
}
.topic-option-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  .topic-option-meta {
    font-size: 11px;
    color: var(--color-text-light);
  }
}
.source-form-error {
  color: var(--color-minor-red);
  font-size: 12px;
  padding-left: 110px;
  margin-top: 4px;
}
</style>

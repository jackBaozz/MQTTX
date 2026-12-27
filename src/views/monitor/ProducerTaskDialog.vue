<template>
  <my-dialog
    v-model:visible="showDialog"
    :title="task ? $t('monitor.editTask') : $t('monitor.newTask')"
    width="620px"
    :confirm-loading="saving"
    :btn-disabled="confirmDisabled"
    class="monitor-dialog"
    append-to-body
    @confirm="handleSave"
    @close="handleClose"
  >
    <el-form label-position="left" label-width="120px" size="small" class="producer-task-form">
      <el-form-item :label="$t('monitor.taskName')">
        <el-input v-model.trim="form.name" />
      </el-form-item>
      <el-form-item :label="$t('monitor.connection')">
        <MonitorConnectionSelect
          ref="connSelect"
          v-model="form.connectionId"
          width="100%"
          show-test-all
          show-status-hint
          :trusted-connection-id="trustedConnectionId"
          @verified-change="onConnectionVerifiedChange"
        />
      </el-form-item>
      <el-form-item :label="$t('monitor.nodeId')">
        <el-input v-model.trim="form.nodeId" :placeholder="$t('monitor.nodeIdPlaceholder')" />
      </el-form-item>
      <el-form-item :label="$t('monitor.topicPrefix')">
        <el-input v-model.trim="form.topicPrefix" />
        <div class="topic-prefix-hint">{{ $t('monitor.topicPrefixTip') }}</div>
      </el-form-item>
      <el-form-item :label="$t('monitor.publishTopic')">
        <div class="topic-preview-box">
          <div class="topic-preview-row">
            <span class="topic-preview-tag">{{ $t('monitor.logKindMetrics') }}</span>
            <span class="topic-preview-value" :title="previewMetricTopic">{{ previewMetricTopic }}</span>
            <el-icon
              class="el-icon-document-copy topic-copy-icon"
              :title="$t('monitor.clickToCopy')"
              @click="handleCopyText(previewMetricTopic)"
            >
              <el-icon-document-copy />
            </el-icon>
          </div>
          <div class="topic-preview-row">
            <span class="topic-preview-tag">{{ $t('monitor.logKindStatus') }}</span>
            <span class="topic-preview-value" :title="previewStatusTopic">{{ previewStatusTopic }}</span>
            <el-icon
              class="el-icon-document-copy topic-copy-icon"
              :title="$t('monitor.clickToCopy')"
              @click="handleCopyText(previewStatusTopic)"
            >
              <el-icon-document-copy />
            </el-icon>
          </div>
        </div>
      </el-form-item>
      <el-form-item :label="$t('monitor.intervalSec')" class="interval-inline-item">
        <div class="interval-inline-row">
          <el-input-number
            v-model="form.intervalSec"
            :min="minIntervalSec"
            :max="maxIntervalSec"
            :step="1"
            :precision="0"
            step-strictly
            :value-on-clear="minIntervalSec"
            class="interval-input-number"
            @keydown="handleIntervalKeydown"
            @change="normalizeIntervalSec"
            @blur="normalizeIntervalSec"
          />
          <div class="inline-encrypt-field">
            <span class="inline-field-label">{{ $t('monitor.encryptionEnabled') }}</span>
            <el-switch v-model="form.encryptionEnabled" />
          </div>
          <el-button
            size="small"
            icon="el-icon-refresh"
            class="test-collect-btn"
            :loading="testing"
            :disabled="Boolean(encryptionKeyError)"
            @click="handleTestCollect"
          >
            {{ $t('monitor.testCollect') }}
          </el-button>
        </div>
      </el-form-item>
      <el-form-item v-if="form.encryptionEnabled" :label="$t('monitor.encryptionKey')" required>
        <div class="key-input-row">
          <el-input
            v-model="form.encryptionKey"
            type="password"
            show-password
            :placeholder="$t('monitor.encryptionKeyPlaceholder')"
          />
          <el-button size="small" icon="el-icon-refresh" @click="handleGenerateKey">
            {{ $t('monitor.generateKey') }}
          </el-button>
          <el-button size="small" icon="el-icon-document-copy" :disabled="!form.encryptionKey" @click="handleCopyKey">
            {{ $t('monitor.copyPayload') }}
          </el-button>
        </div>
        <div v-if="encryptionKeyError" class="field-error">{{ encryptionKeyError }}</div>
      </el-form-item>
    </el-form>

    <div v-if="testStatus || (testPreviewWireJson && form.encryptionEnabled)" class="test-collect-bar">
      <div class="test-collect-left">
        <span v-if="testStatus" :class="['test-status', { 'is-error': testError }]">{{ testStatus }}</span>
      </div>
      <el-radio-group
        v-if="testPreviewWireJson && form.encryptionEnabled"
        v-model="previewTab"
        size="small"
        class="preview-tab-group"
      >
        <el-radio-button value="encrypted">{{ $t('monitor.previewEncryptedTab') }}</el-radio-button>
        <el-radio-button value="plaintext">{{ $t('monitor.previewPlaintextTab') }}</el-radio-button>
      </el-radio-group>
    </div>
    <pre v-if="activePreviewJson" class="payload-preview">{{ activePreviewJson }}</pre>
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import os from 'os'
import { clipboard, ipcRenderer } from 'electron'
import { v4 as uuidv4 } from 'uuid'
import MyDialog from '@/components/MyDialog.vue'
import { generateRandomMonitorKey, validateMonitorPassphrase } from '@/utils/monitorCrypto'
import {
  DEFAULT_INTERVAL_SEC,
  DEFAULT_MONITOR_TOPIC_PREFIX,
  MAX_INTERVAL_SEC,
  MIN_INTERVAL_SEC,
  MonitorRunStatus,
  ProducerTaskConfig,
  isValidNodeId,
  normalizeTopicPrefix,
  sanitizeNodeId,
} from '@/utils/monitorProtocol'
import MonitorConnectionSelect from './MonitorConnectionSelect.vue'

function createDefaultTaskForm(
  translate: (key: string, values?: Record<string, unknown>) => string,
): ProducerTaskConfig {
  const defaultNodeId = sanitizeNodeId(os.hostname()) || 'local-node'
  return {
    id: uuidv4(),
    name: translate('monitor.defaultTaskName', { host: defaultNodeId }),
    source: 'local',
    connectionId: '',
    topicPrefix: DEFAULT_MONITOR_TOPIC_PREFIX,
    nodeId: defaultNodeId,
    intervalSec: DEFAULT_INTERVAL_SEC,
    encryptionEnabled: false,
    encryptionKey: '',
    metrics: { cpu: true, memory: true, disks: true, network: true, gpus: true },
  }
}

export default defineComponent({
  name: 'ProducerTaskDialog',
  components: {
    MyDialog,
    MonitorConnectionSelect,
  },
  props: {
    visible: {
      type: Boolean,
      default: false,
    },
    task: {
      type: Object as PropType<ProducerTaskConfig | null>,
      default: null,
    },
    taskStatus: {
      type: String as PropType<MonitorRunStatus>,
      default: 'stopped',
    },
  },
  emits: ['update:visible', 'saved'],
  data() {
    return {
      showDialog: this.visible,
      minIntervalSec: MIN_INTERVAL_SEC,
      maxIntervalSec: MAX_INTERVAL_SEC,
      form: createDefaultTaskForm((key, values) => String(this.$t(key, values || {}))),
      saving: false,
      testing: false,
      testStatus: '',
      testError: false,
      testPreviewPlainJson: '',
      testPreviewWireJson: '',
      previewTab: 'plaintext' as 'plaintext' | 'encrypted',
      connectionVerified: false,
    }
  },
  computed: {
    trustedConnectionId(): string {
      return this.task && this.taskStatus === 'running' ? this.task.connectionId : ''
    },
    normalizedPreviewPrefix(): string {
      try {
        return normalizeTopicPrefix(this.form.topicPrefix)
      } catch {
        return (this.form.topicPrefix || '').trim() || DEFAULT_MONITOR_TOPIC_PREFIX
      }
    },
    previewNodeSegment(): string {
      return (this.form.nodeId || '').trim() || '<nodeId>'
    },
    previewMetricTopic(): string {
      return `${this.normalizedPreviewPrefix}/${this.previewNodeSegment}/metrics`
    },
    previewStatusTopic(): string {
      return `${this.normalizedPreviewPrefix}/${this.previewNodeSegment}/status`
    },
    encryptionKeyError(): string {
      if (!this.form.encryptionEnabled) return ''
      return validateMonitorPassphrase(this.form.encryptionKey)
        ? (this.$t('monitor.encryptionKeyInvalid') as string)
        : ''
    },
    confirmDisabled(): boolean {
      return Boolean(this.encryptionKeyError)
    },
    activePreviewJson(): string {
      if (this.form.encryptionEnabled && this.previewTab === 'encrypted' && this.testPreviewWireJson) {
        return this.testPreviewWireJson
      }
      return this.testPreviewPlainJson
    },
  },
  watch: {
    visible(val: boolean) {
      this.onVisibleChanged(val)
    },
  },
  methods: {
    createDefaultForm(): ProducerTaskConfig {
      return createDefaultTaskForm((key, values) => String(this.$t(key, values || {})))
    },
    handleGenerateKey() {
      this.form.encryptionKey = generateRandomMonitorKey()
    },
    async handleCopyText(text: string) {
      if (!text) return
      try {
        clipboard.writeText(text)
        this.$message.success(this.$t('common.copySuccess') as string)
      } catch {
        try {
          await navigator.clipboard.writeText(text)
          this.$message.success(this.$t('common.copySuccess') as string)
        } catch {
          this.$message.error(this.$t('common.copyFailed') as string)
        }
      }
    },
    async handleCopyKey() {
      await this.handleCopyText(this.form.encryptionKey || '')
    },
    onConnectionVerifiedChange(verified: boolean) {
      this.connectionVerified = verified
    },
    handleIntervalKeydown(e: KeyboardEvent) {
      if (['.', ',', 'e', 'E', '+', '-'].includes(e.key)) {
        e.preventDefault()
      }
    },
    normalizeIntervalSec(raw?: unknown) {
      const candidate = typeof raw === 'number' || typeof raw === 'string' ? raw : this.form.intervalSec
      const text = String(candidate ?? '').trim()
      const parsed = typeof candidate === 'number' ? candidate : Number(text)
      if (!text || !Number.isFinite(parsed)) {
        this.form.intervalSec = MIN_INTERVAL_SEC
        return
      }
      this.form.intervalSec = Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(parsed)))
    },
    onVisibleChanged(val: boolean) {
      this.showDialog = val
      if (val) {
        this.testStatus = ''
        this.testError = false
        this.testPreviewPlainJson = ''
        this.testPreviewWireJson = ''
        this.previewTab = 'plaintext'
        this.connectionVerified = false
        if (this.task) {
          this.form = {
            ...this.task,
            source: 'local',
            encryptionEnabled: this.task.encryptionEnabled === true,
            encryptionKey: this.task.encryptionKey ?? '',
            metrics: { cpu: true, memory: true, disks: true, network: true, gpus: true },
          }
        } else {
          this.form = this.createDefaultForm()
        }
        this.normalizeIntervalSec()
        this.$nextTick(() => {
          const sel = this.$refs.connSelect as { refresh?: () => Promise<void> } | undefined
          if (sel && sel.refresh) {
            sel.refresh()
          }
        })
      }
    },
    async handleTestCollect() {
      this.normalizeIntervalSec()
      if (this.form.encryptionEnabled && validateMonitorPassphrase(this.form.encryptionKey)) {
        this.$message.warning(this.$t('monitor.encryptionKeyInvalid') as string)
        return
      }
      this.testing = true
      this.testStatus = ''
      this.testError = false
      this.testPreviewPlainJson = ''
      this.testPreviewWireJson = ''
      try {
        const nodeId = sanitizeNodeId(this.form.nodeId) || 'test-node'
        const result: { payload: unknown; wirePayload: string; durationMs: number } = await ipcRenderer.invoke(
          'monitor:testCollector',
          {
            source: 'local',
            nodeId,
            intervalSec: this.form.intervalSec,
            encryptionEnabled: this.form.encryptionEnabled,
            encryptionKey: this.form.encryptionKey,
          },
        )
        this.testStatus = this.$t('monitor.testCollectOk', { ms: result.durationMs }) as string
        this.testPreviewPlainJson = JSON.stringify(result.payload, null, 2)
        if (this.form.encryptionEnabled && result.wirePayload) {
          try {
            this.testPreviewWireJson = JSON.stringify(JSON.parse(result.wirePayload), null, 2)
          } catch {
            this.testPreviewWireJson = result.wirePayload
          }
          this.previewTab = 'encrypted'
        } else {
          this.testPreviewWireJson = ''
          this.previewTab = 'plaintext'
        }
      } catch (err) {
        this.testError = true
        this.testStatus = err instanceof Error ? err.message : String(err)
      } finally {
        this.testing = false
      }
    },
    async handleSave() {
      if (!this.form.connectionId) {
        this.$message.warning(this.$t('monitor.selectConnectionFirst') as string)
        return
      }
      if (!this.connectionVerified) {
        this.$message.warning(this.$t('monitor.verifyConnectionRequired') as string)
        return
      }
      if (!isValidNodeId(this.form.nodeId)) {
        this.$message.warning(this.$t('monitor.invalidNodeId') as string)
        return
      }
      try {
        this.form.topicPrefix = normalizeTopicPrefix(this.form.topicPrefix)
      } catch (err) {
        this.$message.warning(err instanceof Error ? err.message : String(err))
        return
      }
      if (this.form.encryptionEnabled && validateMonitorPassphrase(this.form.encryptionKey)) {
        this.$message.warning(this.$t('monitor.encryptionKeyInvalid') as string)
        return
      }
      this.normalizeIntervalSec()
      if (
        !Number.isInteger(this.form.intervalSec) ||
        this.form.intervalSec < MIN_INTERVAL_SEC ||
        this.form.intervalSec > MAX_INTERVAL_SEC
      ) {
        this.$message.warning(
          this.$t('monitor.intervalRangeInvalid', { min: MIN_INTERVAL_SEC, max: MAX_INTERVAL_SEC }) as string,
        )
        return
      }

      this.form.source = 'local'
      this.form.metrics = { cpu: true, memory: true, disks: true, network: true, gpus: true }

      this.saving = true
      try {
        const saved: ProducerTaskConfig = await ipcRenderer.invoke(
          'monitor:saveProducerTask',
          JSON.parse(JSON.stringify(this.form)),
        )
        this.$message.success(this.$t('common.saveSuccess') as string)
        this.$emit('saved', saved)
        this.handleClose()
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      } finally {
        this.saving = false
      }
    },
    handleClose() {
      this.showDialog = false
      this.$emit('update:visible', false)
    },
  },
})
</script>

<style lang="scss" scoped>
.producer-task-form {
  padding-top: 16px;
}
.topic-prefix-hint {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--color-text-light);
}
.topic-preview-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 4px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-primary);
  .topic-preview-row {
    display: flex;
    align-items: center;
    gap: 8px;
    line-height: 1.4;
    min-width: 0;
  }
  .topic-preview-tag {
    flex-shrink: 0;
    padding: 0 6px;
    border-radius: 3px;
    font-size: 11px;
    color: var(--color-text-light);
    background: var(--color-bg-tags);
    border: 1px solid var(--color-border-default);
  }
  .topic-preview-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    color: var(--color-text-default);
  }
  .topic-copy-icon {
    flex-shrink: 0;
    cursor: pointer;
    font-size: 13px;
    color: var(--color-text-light);
    &:hover {
      color: var(--color-main-green);
    }
  }
}
.interval-inline-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
  .interval-input-number {
    width: 112px;
    flex-shrink: 0;
    :deep(.el-input .el-input__inner) {
      text-align: center;
    }
  }
  .inline-encrypt-field {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .inline-field-label {
    font-size: 13px;
    color: var(--color-text-default);
    white-space: nowrap;
  }
  .test-collect-btn {
    flex-shrink: 0;
    margin-left: 0;
  }
}
.key-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
  .el-input {
    flex: 1;
    min-width: 140px;
  }
  .el-button + .el-button {
    margin-left: 0;
  }
}
.field-error {
  font-size: 12px;
  color: var(--color-minor-red);
  line-height: 1.4;
  margin-top: 4px;
}
.test-collect-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-top: 6px;
  .test-collect-left {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .test-status {
    font-size: 12px;
    color: var(--color-main-green);
    &.is-error {
      color: var(--color-minor-red);
    }
  }
  .preview-tab-group {
    margin-left: auto;
    flex-shrink: 0;
    :deep(.el-radio-button) {
      margin-right: 0;
    }
    :deep(.el-radio-button__inner) {
      width: auto;
      min-width: 92px;
      padding: 7px 12px;
      white-space: nowrap;
    }
  }
}
.payload-preview {
  margin-top: 10px;
  max-height: 220px;
  overflow: auto;
  padding: 10px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-primary);
  color: var(--color-text-default);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>

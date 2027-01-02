<template>
  <div class="msg-publish message" v-click-outside="handleClickOutSide">
    <div class="publish-top">
      <transition name="el-zoom-in-bottom">
        <div v-if="showMetaCard">
          <el-card class="meta-card">
            <el-form ref="form" label-width="185px" label-position="left" :model="MQTT5PropsForm" :rules="rules">
              <el-row class="form-row" :gutter="20">
                <el-col :span="24">
                  <KeyValueEditor
                    :title="$t('connections.userProperties')"
                    v-model="MQTT5PropsForm.userProperties"
                    maxHeight="140px"
                  />
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.contentType')" prop="contentType">
                    <el-input size="small" v-model="MQTT5PropsForm.contentType"></el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.payloadFormatIndicator')" prop="payloadFormatIndicator">
                    <el-switch
                      size="small"
                      :model-value="Boolean(MQTT5PropsForm.payloadFormatIndicator)"
                      @update:model-value="MQTT5PropsForm.payloadFormatIndicator = Boolean($event)"
                      :disabled="msgRecord.batch"
                      :title="msgRecord.batch ? $t('connections.batchProcessingDisabled') : ''"
                      style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
                    ></el-switch>
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item
                    :label="`${$t('connections.messageExpiryInterval')}(${$t('common.unitS')})`"
                    prop="messageExpiryInterval"
                  >
                    <el-input
                      v-model.number="MQTT5PropsForm.messageExpiryInterval"
                      size="small"
                      :min="0"
                      type="number"
                    />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.topicAlias')" prop="topicAlias">
                    <el-input v-model.number="MQTT5PropsForm.topicAlias" size="small" :min="1" type="number" />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.responseTopic')" prop="responseTopic">
                    <el-input size="small" v-model="MQTT5PropsForm.responseTopic" type="text" />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.correlationData')" prop="correlationData">
                    <el-input size="small" v-model="MQTT5PropsForm.correlationData" type="text" />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.subscriptionIdentifier')" prop="subscriptionIdentifier">
                    <el-input size="small" type="number" v-model.number="MQTT5PropsForm.subscriptionIdentifier">
                    </el-input>
                  </el-form-item>
                </el-col>
              </el-row>
            </el-form>
            <div class="dropdown-btn">
              <el-button size="small" class="dropdown-btn-reset" link @click="showMetaCard = false">{{
                $t('common.cancel')
              }}</el-button>
              <el-button size="small" class="dropdown-btn-submit" link :loading="saveMetaLoading" @click="saveMeta">{{
                $t('common.save')
              }}</el-button>
            </div>
          </el-card>
        </div>
      </transition>
    </div>
    <div class="publish-header">
      <div class="publish-metadata">
        <el-select
          class="payload-select"
          size="small"
          :model-value="msgRecord.payloadType"
          :title="msgRecord.batch ? $t('connections.batchFormatHint') : ''"
          @change="handleTypeChange"
        >
          <el-option-group :label="$t('connections.publishPayloadEncodedBy')">
            <el-option v-for="(type, index) in availablePayloadOptions" :key="index" :label="type" :value="type">
            </el-option>
          </el-option-group>
        </el-select>
        <el-select
          class="qos-select"
          size="small"
          v-model="msgRecord.qos"
          :title="msgRecord.batch ? $t('connections.batchUnsupportedQos') : ''"
        >
          <el-option v-for="qos in batchQosOptions" :key="qos" :label="`QoS ${qos}`" :value="qos">
            <span style="float: left">{{ qos }}</span>
            <span style="float: right; color: #8492a6; margin-left: 12px">{{ $t(`connections.qos${qos}`) }}</span>
          </el-option>
        </el-select>
        <el-checkbox
          class="retain-checkbox"
          v-model="msgRecord.retain"
          :disabled="batchRetainDisabled"
          :title="batchRetainDisabled ? $t('connections.batchRetainDisabled') : ''"
          label="Retain"
          border
          size="small"
        >
          <el-tooltip
            placement="top"
            :show-after="500"
            :tabindex="-1"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :content="batchRetainDisabled ? $t('connections.batchRetainDisabled') : 'Retain'"
          >
            <el-icon class="toolbar-icon el-icon-collection-tag" aria-hidden="true">
              <el-icon-collection-tag />
            </el-icon>
          </el-tooltip>
          <span class="toolbar-label">Retain</span>
        </el-checkbox>
        <el-checkbox
          v-if="batchPublishEnabled"
          class="batch-checkbox"
          v-model="batchChecked"
          :disabled="isMqtt31"
          :title="isMqtt31 ? $t('connections.batchMqttVersion') : ''"
          label="Batch"
          border
          size="small"
          @change="handleBatchToggle"
        >
          <el-tooltip
            placement="top"
            :show-after="500"
            :tabindex="-1"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :content="isMqtt31 ? $t('connections.batchMqttVersion') : 'Batch'"
          >
            <el-icon class="toolbar-icon el-icon-document-copy" aria-hidden="true">
              <el-icon-document-copy />
            </el-icon>
          </el-tooltip>
          <span class="toolbar-label">Batch</span>
        </el-checkbox>
        <el-tooltip
          placement="top"
          :disabled="mqtt5PropsEnable"
          :show-after="500"
          :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          :content="$t('connections.metaTips')"
        >
          <el-badge :is-dot="hasMqtt5Prop && mqtt5PropsEnable" class="item">
            <el-button
              plain
              :disabled="!mqtt5PropsEnable"
              :class="['el-button--outline', 'dropdown-btn', showMetaCard ? 'dropdown-btn-active' : '']"
              @click="changeVisable"
              label="Meta"
              size="small"
            >
              <el-tooltip
                placement="top"
                :show-after="500"
                :tabindex="-1"
                :disabled="!mqtt5PropsEnable"
                :effect="currentTheme !== 'light' ? 'light' : 'dark'"
                content="Meta"
              >
                <el-icon class="toolbar-icon el-icon-set-up" aria-hidden="true">
                  <el-icon-set-up />
                </el-icon>
              </el-tooltip>
              <span class="toolbar-label">Meta</span>
            </el-button>
          </el-badge>
        </el-tooltip>
        <el-dropdown class="actions-dropdown" placement="top" trigger="click" @command="handleActionCommand">
          <el-button class="el-button--outline dropdown-btn actions-btn" plain size="small" icon="el-icon-arrow-up">
          </el-button>
          <template #dropdown>
            <el-dropdown-menu class="connection-oper-item">
              <el-dropdown-item
                command="clearRetainedMessage"
                :disabled="!clientConnected || batchClearRetainedDisabled"
                :title="batchClearRetainedDisabled ? $t('connections.batchClearRetainedDisabled') : ''"
              >
                <i class="iconfont icon-delete"></i>{{ $t('connections.clearRetainedMessage') }}
              </el-dropdown-item>
              <el-dropdown-item command="timedMessage" :disabled="!clientConnected || sendTimeId !== null">
                <i class="iconfont icon-timed-message"></i>{{ $t('connections.timedMessage') }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <div class="history-button-group">
          <el-tooltip
            :content="$t('connections.previousPayload')"
            placement="top"
            :show-after="500"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          >
            <el-button
              :disabled="historyIndex === 0 || payloadsHistory.length === 0"
              size="small"
              icon="el-icon-arrow-left"
              class="history-btn history-btn-left"
              @click="decrease"
            ></el-button>
          </el-tooltip>
          <el-tooltip
            :content="$t('connections.payloadHistory')"
            placement="top"
            :show-after="500"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          >
            <el-button size="small" class="history-btn history-btn-center" @click="back">
              <span>{{ historyIndex + 1 }}/{{ payloadsHistory.length }}</span>
            </el-button>
          </el-tooltip>
          <el-tooltip
            :content="$t('connections.nextPayload')"
            placement="top"
            :show-after="500"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          >
            <el-button
              :disabled="historyIndex === payloadsHistory.length - 1 || historyIndex === -1"
              size="small"
              icon="el-icon-arrow-right"
              class="history-btn history-btn-right"
              @click="increase"
            ></el-button>
          </el-tooltip>
        </div>
      </div>
      <div :class="['topic-input-container', topicRequired || batchTopicInvalid ? 'required' : '']">
        <el-input
          class="publish-topic-input"
          placeholder="Topic"
          v-model="msgRecord.topic"
          @focus="handleInputFocus"
          @blur="handleInputBlur"
        >
        </el-input>
        <el-select
          class="header-select"
          popper-class="header-select--popper"
          v-model="headerValue"
          placeholder=""
          size="small"
          @change="handleHeaderChange"
        >
          <el-option
            class="header-option"
            v-for="item in headersHistory"
            :key="item.id"
            :label="item.topic"
            :value="item"
          >
            <div class="header-option-content">
              <span class="header-option-topic" :title="item.topic">{{ item.topic }}</span>
              <span class="header-option-meta">QoS:{{ item.qos }}</span>
              <span class="header-option-meta">retain:{{ item.retain ? '1' : '0' }}</span>
              <span v-if="item.batch" class="header-option-meta">Batch</span>
              <el-icon
                class="el-icon-close header-option-delete"
                :title="$t('common.delete')"
                @click.stop.prevent="handleDeleteHistoryHeader(item)"
              >
                <el-icon-close />
              </el-icon>
            </div>
          </el-option>
        </el-select>
      </div>
    </div>
    <div class="publish-body" :style="{ height: `${editorHeight}px` }">
      <div class="editor-container">
        <div class="publish-footer">
          <Editor
            v-if="connectionId"
            ref="payloadEditor"
            id="payload"
            :lang="payloadLang"
            v-model="msgRecord.payload"
            :useShadows="true"
            @enter-event="send()"
            @format="formatJsonValue"
          />
        </div>
        <a
          href="javascript:;"
          :class="['send-btn', { 'is-disabled': msgRecord.batch && batchState.error }]"
          :aria-disabled="Boolean(msgRecord.batch && batchState.error)"
          @click="send()"
        >
          <i class="iconfont icon-send"></i>
        </a>
      </div>
      <div v-if="msgRecord.batch" class="batch-status" :class="{ invalid: batchState.error }" :title="batchError">
        <template v-if="!batchInput.error">
          {{
            $tc('connections.batchStatus', batchState.count, {
              count: batchState.count,
              bytes: batchState.bytes,
              max: batchLimits.maxBytes,
            })
          }}<span v-if="batchState.error"> · </span>
        </template>
        <span v-if="batchState.error">{{ batchError }}</span>
      </div>
    </div>
    <div v-if="disabled" class="disabled-mask" @click.stop></div>
  </div>
</template>

<script lang="ts">
import { defineComponent, defineAsyncComponent } from 'vue'
import { ipcRenderer } from 'electron'
import { mapGetters } from 'vuex'
import ClickOutside from '@/directives/clickOutside'
import type Editor from '@/components/Editor.vue'
import KeyValueEditor from '@/components/KeyValueEditor.vue'
import convertPayload from '@/utils/convertPayload'
import { batchPayloadTypeOptions, payloadTypeOptions, payloadTypeToEditorLang } from '@/utils/payloadEncoder'
import cloneDeep from 'lodash/cloneDeep'
import debounce from 'lodash/debounce'
import isEqual from 'lodash/isEqual'
import last from 'lodash/last'
import validFormatJson from '@/utils/validFormatJson'
import useServices from '@/database/useServices'
import { emptyToNull } from '@/utils/handleString'
import { prepareBatchPublish, formatBatchPublishError, inspectBatchLines } from '@/utils/batchPayload'
import { setPublishMQTT5Properties } from '@/utils/mqtt5Properties'
import { takeHistoryDraft } from '@/utils/historyDraft'
import { getMsgHeader } from '@/utils/historyRecordUtils'
import { mqttVersionDict } from '@/utils/constant'
import { hasMarker } from '@/utils/batchPublishing'

const getDefaultMsgRecord = (): PushMessageModel => ({
  topic: '',
  qos: 0,
  retain: false,
  batch: false,
  payload: JSON.stringify({ msg: 'hello' }, null, 2),
  payloadType: 'JSON',
})
const getMsgPayload = ({ payload, payloadType }: HistoryMessagePayloadModel) => ({
  payload,
  payloadType: payloadType as PayloadType,
})

type EditorRef = InstanceType<typeof Editor> | undefined

export default defineComponent({
  name: 'MsgPublish',
  components: {
    Editor: defineAsyncComponent(() => import('@/components/Editor.vue')),
    KeyValueEditor,
  },
  directives: {
    ClickOutside,
  },
  props: {
    editorHeight: {
      type: Number,
      required: true,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    mqtt5PropsEnable: {
      type: Boolean,
      default: false,
    },
    mqttVersion: {
      type: String,
      default: '5.0',
    },
    batchProcessingActive: {
      type: Boolean,
      default: false,
    },
    maximumPacketSize: {
      type: Number,
      default: undefined,
    },
    clientConnected: {
      type: Boolean,
      default: false,
    },
    sendTimeId: {
      type: Number,
      default: null,
    },
  },
  emits: ['batchChange', 'handleSend', 'handleSendTimedMessage'],
  data() {
    const initialMsgRecord = getDefaultMsgRecord()
    return {
      // A writable value lets Element Plus reset the native checkbox after cancel.
      batchChecked: false,
      MQTT5PropsForm: {} as PushPropertiesModel,
      MQTT5PropsSend: {} as PushPropertiesModel,
      showMetaCard: false,
      saveMetaLoading: false,
      topicRequired: false,
      hasMqtt5Prop: false,
      headersHistory: [] as HistoryMessageHeaderModel[],
      payloadsHistory: [] as HistoryMessagePayloadModel[],
      // -1 means the editor shows the connection's saved publish area rather than a history entry.
      historyIndex: -1,
      msgRecord: initialMsgRecord,
      connectionId: '',
      // The last message read from or written to the database, used to skip unchanged saves.
      savedMsgRecord: { ...initialMsgRecord } as PushMessageModel,
      saveMsgRecordLater: null as unknown as ReturnType<typeof debounce>,
      headerValue: getMsgHeader(initialMsgRecord) as HistoryMessageHeaderModel,
      payloadOptions: payloadTypeOptions as PayloadType[],
    }
  },
  computed: {
    ...mapGetters(['currentTheme', 'batchPublishEnabled', 'batchMaxItems', 'batchMaxBytes']),
    availablePayloadOptions() {
      return this.msgRecord.batch
        ? this.payloadOptions.filter((type) => batchPayloadTypeOptions.includes(type))
        : this.payloadOptions
    },
    batchLimits() {
      return { maxItems: this.batchMaxItems, maxBytes: this.batchMaxBytes }
    },
    batchInput() {
      return inspectBatchLines(this.msgRecord.payload, this.msgRecord.payloadType)
    },
    batchState() {
      return prepareBatchPublish(
        this.msgRecord,
        this.msgRecord.payloadType,
        mqttVersionDict[this.mqttVersion] ?? 4,
        this.mqtt5PropsEnable ? setPublishMQTT5Properties(this.MQTT5PropsSend) : undefined,
        this.batchLimits,
        this.maximumPacketSize,
        this.batchInput,
      )
    },
    batchError() {
      if (!this.msgRecord.batch) return ''
      return formatBatchPublishError(this.batchState, this.batchLimits, this.maximumPacketSize, (key, values) =>
        String(this.$t(key, values ?? {})),
      )
    },
    batchQosOptions(): QoS[] {
      return this.msgRecord.batch ? [0, 1] : [0, 1, 2]
    },
    batchTopicInvalid(): boolean {
      return Boolean(
        this.msgRecord.batch && ['BATCH_LOGICAL_TOPIC', 'INVALID_BATCH_TOPIC'].includes(this.batchState.error || ''),
      )
    },
    isMqtt31(): boolean {
      return this.mqttVersion === '3.1'
    },
    batchRetainDisabled(): boolean {
      return Boolean(this.msgRecord.batch && this.mqttVersion === '3.1.1')
    },
    batchClearRetainedDisabled(): boolean {
      return Boolean(this.msgRecord.batch && this.mqttVersion !== '5.0')
    },
    rules() {
      return {}
    },
    payloadLang() {
      return payloadTypeToEditorLang(this.msgRecord.payloadType)
    },
  },
  watch: {
    batchPublishEnabled() {
      this.handleBatchChange()
    },
    'msgRecord.batch'() {
      this.handleBatchChange()
    },
    mqttVersion() {
      this.handleBatchChange()
    },
    batchProcessingActive(active: boolean) {
      if (active && this.msgRecord.batch) this.$message.info(this.$t('connections.batchProcessingDisabled') as string)
    },
    editorHeight() {
      this.handleHeightChanged()
    },
    batchError() {
      this.handleHeightChanged()
    },
    msgRecord: {
      deep: true,
      handler() {
        this.saveMsgRecordLater?.()
      },
    },
    disabled: {
      immediate: true,
      handler(val: boolean) {
        if (val) {
          ipcRenderer.removeAllListeners('sendPayload')
        }
      },
    },
    /**
     * Notice:
     *
     * When we switch between the `creation page` and `connection page`, the Monaco editor is not initialized or destroyed.
     * Instead, we use `v-show` to hide the `MsgPublish` component.
     * Therefore, we need to manually create and destroy the editor by listening to the route.
     *
     * Relevant PRs:
     * - https://github.com/emqx/MQTTX/pull/518
     * - https://github.com/emqx/MQTTX/pull/446
     */
    '$route.params.id': {
      immediate: true,
      async handler(to: string, from: string) {
        const routePath = this.$route?.path
        if (routePath && !routePath.startsWith('/recent_connections') && this.$route?.name !== 'newWindow') {
          this.saveMsgRecord()
          return
        }
        const editorRef = this.$refs.payloadEditor as EditorRef
        if (to && to !== '0' && to === this.connectionId) {
          editorRef?.initEditor?.()
          this.applyPendingHistoryDraft()
          return
        }
        this.saveMsgRecord()
        this.connectionId = to && to !== '0' ? to : ''
        this.loadData()
        if (to && to !== '0') {
          // Idempotently initialize the editor when returning to a valid connection
          // (including after visiting the creation page and another top-level route).
          editorRef?.initEditor?.()
        } else if (from && from !== '0' && to === '0') {
          // Destroy the editor when the route jumps to the creation page
          editorRef?.destroyEditor()
        }
        this.loadProperties()
      },
    },
    mqtt5PropsEnable(val: boolean) {
      if (val) {
        this.loadProperties()
      }
    },
  },
  created() {
    this.saveMsgRecordLater = debounce(this.saveMsgRecord, 500)
  },
  mounted() {
    window.addEventListener('beforeunload', this.saveMsgRecord)
  },
  activated() {
    ;(this.$refs.payloadEditor as EditorRef)?.initEditor?.()
    this.applyPendingHistoryDraft()
    this.$nextTick(() => this.handleLayout())
  },
  deactivated() {
    this.saveMsgRecord()
    ipcRenderer.removeAllListeners('sendPayload')
  },
  beforeUnmount() {
    this.saveMsgRecord()
    window.removeEventListener('beforeunload', this.saveMsgRecord)
    ipcRenderer.removeAllListeners('sendPayload')
  },
  methods: {
    async handleBatchToggle(batch: boolean | string | number) {
      if (!batch) {
        this.msgRecord.batch = false
        return
      }
      const changes: string[] = []
      const settings: Partial<PushMessageModel> = {}
      if (payloadTypeToEditorLang(this.msgRecord.payloadType) === 'json') {
        changes.push(this.$t('connections.batchFormatChange', { format: this.msgRecord.payloadType }) as string)
        settings.payloadType = 'Plaintext'
      }
      if (this.msgRecord.qos === 2) {
        changes.push('QoS 2 → 1')
        settings.qos = 1
      }
      if (this.mqttVersion === '3.1.1' && this.msgRecord.retain) {
        changes.push(this.$t('connections.batchRetainChange') as string)
        settings.retain = false
      }
      const clearPfi =
        this.MQTT5PropsForm.payloadFormatIndicator === true || this.MQTT5PropsSend.payloadFormatIndicator === true
      if (clearPfi) changes.push(this.$t('connections.batchPfiChange') as string)
      if (this.batchProcessingActive) changes.push(this.$t('connections.batchProcessingChange') as string)
      if (changes.length) {
        try {
          await this.$confirm(
            this.$t('connections.batchSettingsConfirm', {
              changes: changes.join(this.$t('connections.batchSettingsSeparator') as string),
            }) as string,
            this.$tc('common.warning'),
            {
              type: 'warning',
              confirmButtonText: this.$t('connections.batchSettingsApply') as string,
              cancelButtonText: this.$t('common.cancel') as string,
            },
          )
        } catch {
          this.batchChecked = false
          return
        }
      }
      Object.assign(this.msgRecord, settings)
      if (clearPfi) {
        this.MQTT5PropsForm.payloadFormatIndicator = false
        this.MQTT5PropsSend.payloadFormatIndicator = false
      }
      this.msgRecord.batch = true
    },
    handleBatchChange() {
      if (!this.batchPublishEnabled && this.msgRecord.batch) this.msgRecord.batch = false
      this.batchChecked = Boolean(this.msgRecord.batch)
      this.$nextTick(this.handleLayout)
      if (this.isMqtt31 && this.msgRecord.batch) {
        this.msgRecord.batch = false
        this.$message.warning(this.$t('connections.batchDisabledMqtt31') as string)
      }
      this.$emit('batchChange', Boolean(this.msgRecord.batch))
    },
    isValidProp(value: any) {
      return value !== null && value !== undefined && value !== false
    },
    getHasMqtt5PropState() {
      return Object.values(this.MQTT5PropsForm).some(this.isValidProp)
    },
    async saveMeta() {
      this.saveMetaLoading = true
      await this.updatePushProp()
      this.saveMetaLoading = false
      this.showMetaCard = false
      this.hasMqtt5Prop = this.getHasMqtt5PropState()
    },
    changeVisable() {
      this.showMetaCard = !this.showMetaCard
    },
    handleHeightChanged() {
      this.$nextTick(this.handleLayout)
    },
    // Restored messages and history entries keep their text; only a user format change converts it.
    async handleTypeChange(type: PayloadType) {
      const { payload, payloadType } = this.msgRecord
      if (this.msgRecord.batch) {
        this.msgRecord.payloadType = type
        return
      }
      try {
        this.msgRecord.payload = payload && (await convertPayload(payload, type, payloadType))
        this.msgRecord.payloadType = type
      } catch (error) {
        this.$message.error((error as Error).toString())
      }
    },
    selectHistory(index: number) {
      const item = this.payloadsHistory[index]
      if (item) {
        this.historyIndex = index
        Object.assign(this.msgRecord, getMsgPayload(item))
      }
    },
    saveMsgRecord() {
      this.saveMsgRecordLater?.cancel()
      // Skipping unchanged messages also keeps another window's newer edit for the same connection.
      if (this.connectionId && !isEqual(this.msgRecord, this.savedMsgRecord)) {
        this.savedMsgRecord = { ...this.msgRecord }
        const { connectionService } = useServices()
        connectionService.updatePushMessage(this.connectionId, this.savedMsgRecord)
      }
    },
    handleHeaderChange(val: HistoryMessageHeaderModel) {
      if (val) {
        Object.assign(this.msgRecord, getMsgHeader(val))
      }
    },
    async handleDeleteHistoryHeader(item: HistoryMessageHeaderModel) {
      if (!item.id) {
        return
      }
      const { historyMessageHeaderService } = useServices()
      await historyMessageHeaderService.delete(item.id)
      if (this.headerValue && this.headerValue.id === item.id) {
        this.headerValue = getMsgHeader(this.msgRecord)
      }
      await this.loadHistoryData()
    },
    /**
     * Manually create and destroy the editor for the parent component.
     * Note: This function destroys the editor instance.
     */
    editorDestory() {
      const editorRef = this.$refs.payloadEditor as EditorRef
      editorRef?.destroyEditor()
    },
    editorInit() {
      const editorRef = this.$refs.payloadEditor as EditorRef
      editorRef?.initEditor()
    },
    async updatePushProp() {
      this.MQTT5PropsForm = emptyToNull(this.MQTT5PropsForm)
      this.MQTT5PropsSend = cloneDeep(this.MQTT5PropsForm)
      const propRecords = Object.entries(this.MQTT5PropsForm).filter(
        ([_, v]) => v !== null && v !== undefined && v !== 0,
      )
      const props = Object.fromEntries(propRecords)
      const { connectionService } = useServices()
      return await connectionService.addPushProp(props, this.$route.params.id as string)
    },
    async send(snapshot?: PushMessageModel & { properties?: PushPropertiesModel }) {
      const target = snapshot ?? {
        ...this.msgRecord,
        properties: this.mqtt5PropsEnable ? this.MQTT5PropsSend : undefined,
      }
      if (target.batch && this.batchState.error) return
      const { payloadType, properties, ...record } = target
      const message: PublishDraft = {
        ...record,
        out: true,
        batch: Boolean(record.batch),
        properties: cloneDeep(properties),
      }
      if (!this.clientConnected) {
        this.$notify({
          title: this.$tc('connections.notConnect'),
          message: '',
          type: 'error',
          duration: 1500,
          offset: 30,
        })
        return
      }
      if (!message.topic && !message.properties?.topicAlias) {
        this.topicRequired = true
        this.$notify({
          title: this.$tc('connections.topicRequired'),
          message: '',
          type: 'warning',
          duration: 1500,
          offset: 30,
        })
        return
      }
      if (message.topic.includes('+') || message.topic.includes('#')) {
        this.$notify({
          title: this.$tc('connections.topicCannotContain'),
          message: '',
          type: 'warning',
          duration: 1500,
          offset: 30,
        })
        return
      }
      // The sent payload becomes the latest history entry.
      this.$emit(
        'handleSend',
        message,
        payloadType,
        () => this.loadHistoryData(true),
        undefined,
        message.batch ? this.batchInput : undefined,
      )
    },
    handleInputFocus() {
      if (this.topicRequired) {
        this.topicRequired = false
      }
      ipcRenderer.on('sendPayload', () => {
        this.send()
      })
    },
    handleInputBlur() {
      if (this.topicRequired) {
        this.topicRequired = false
      }
      ipcRenderer.removeAllListeners('sendPayload')
    },
    handleLayout() {
      const editorRef = this.$refs.payloadEditor as EditorRef
      editorRef?.editorLayout()
    },
    applyPendingHistoryDraft(): boolean {
      if (!this.connectionId) return false
      const replay = takeHistoryDraft(this.connectionId)
      if (!replay) return false
      this.msgRecord = replay
      this.savedMsgRecord = { ...this.msgRecord }
      this.historyIndex = -1
      this.headerValue = getMsgHeader(this.msgRecord)
      return true
    },
    /**
     * A connection opens with its saved publish area, or otherwise with its latest sent message.
     */
    async loadData() {
      const connectionId = this.connectionId
      const replay = takeHistoryDraft(connectionId)
      const { connectionService } = useServices()
      const [saved] = await Promise.all([
        connectionId ? connectionService.getPushMessage(connectionId) : undefined,
        this.loadHistoryData(),
      ])
      if (connectionId !== this.connectionId) return
      const header = last(this.headersHistory)
      const payload = last(this.payloadsHistory)
      this.msgRecord =
        replay ??
        (saved
          ? { ...saved, batch: Boolean(saved.batch) }
          : {
              ...getDefaultMsgRecord(),
              ...(header && getMsgHeader(header)),
              ...(payload && getMsgPayload(payload)),
            })
      this.savedMsgRecord = { ...this.msgRecord }
      this.historyIndex = replay || saved || !payload ? -1 : this.payloadsHistory.length - 1
      this.headerValue = getMsgHeader(this.msgRecord)
    },
    async loadHistoryData(selectLatest?: boolean) {
      const connectionId = this.connectionId
      if (!connectionId) {
        this.headersHistory = []
        this.payloadsHistory = []
        return
      }
      const { historyMessageHeaderService, historyMessagePayloadService } = useServices()
      const [headersHistory, payloadsHistory] = await Promise.all([
        historyMessageHeaderService.getAll(connectionId),
        historyMessagePayloadService.getAll(connectionId),
      ])
      if (connectionId !== this.connectionId) return
      this.headersHistory = headersHistory ?? []
      this.payloadsHistory = payloadsHistory ?? []
      if (selectLatest) {
        this.historyIndex = this.payloadsHistory.length - 1
      }
    },
    async loadProperties() {
      this.MQTT5PropsForm = {}
      this.MQTT5PropsSend = {}
      this.hasMqtt5Prop = false
      if (this.mqtt5PropsEnable) {
        const { connectionService } = useServices()
        const pushProps = await connectionService.getPushProp(this.$route.params.id as string)
        if (pushProps) {
          this.MQTT5PropsForm = pushProps
          this.MQTT5PropsSend = cloneDeep(this.MQTT5PropsForm)
          this.hasMqtt5Prop = this.getHasMqtt5PropState()
          this.handleBatchChange()
        }
      }
    },
    formatJsonValue() {
      if (this.msgRecord.batch) {
        this.$message.info(this.$t('connections.batchBeautifySkipped') as string)
        return
      }
      try {
        const jsonValue: string | undefined = validFormatJson(this.msgRecord.payload)
        if (jsonValue) {
          this.msgRecord.payload = jsonValue
        }
      } catch (error) {
        this.$message.error((error as Error).toString())
      }
    },
    decrease() {
      this.selectHistory(this.historyIndex === -1 ? this.payloadsHistory.length - 1 : this.historyIndex - 1)
    },
    back() {
      this.selectHistory(this.payloadsHistory.length - 1)
    },
    increase() {
      this.selectHistory(this.historyIndex + 1)
    },
    handleClickOutSide() {
      this.showMetaCard = false
    },
    handleActionCommand(command: string) {
      if (command === 'clearRetainedMessage') {
        this.onClearRetainedMsgPublish()
      } else if (command === 'timedMessage') {
        this.$emit('handleSendTimedMessage')
      }
    },
    onClearRetainedMsgPublish() {
      if (this.batchClearRetainedDisabled) return
      const clearsBatch = this.msgRecord.batch || hasMarker(this.MQTT5PropsSend.userProperties)
      this.$confirm(
        `${this.$tc(
          clearsBatch ? 'connections.batchClearRetainedConfirm' : 'connections.clearRetainedMessageConfirm',
        )} "${this.msgRecord.topic}"`,
        this.$tc('common.warning'),
        {
          type: 'warning',
        },
      )
        .then(() => {
          this.msgRecord.payload = ''
          this.msgRecord.retain = true
          const properties = this.mqtt5PropsEnable ? cloneDeep(this.MQTT5PropsSend) : undefined
          if (properties?.userProperties) {
            delete properties.userProperties['batch-format']
            delete properties.userProperties['batch-size']
          }
          this.send({ ...this.msgRecord, batch: false, properties })
        })
        .catch(() => {
          // The user canceled the action
        })
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/variable.scss';
@import '@/assets/scss/mixins.scss';

.msg-publish {
  position: relative;
  background: var(--color-bg-normal);
  // No height transition: during a resize drag the height changes every frame, and
  // a transition makes it lag behind the pointer while re-laying out Monaco.
  border-top: 1px solid var(--color-border-default);
  box-shadow: #00000010 0px -1px 4px;
  z-index: 10;
  .publish-top {
    position: absolute;
    transform: translate(0, -100%);
    width: 100%;
    .el-card.meta-card {
      padding: 10px;
      padding-bottom: 0px;
      margin: 4px;
      user-select: none;
      .dropdown-btn {
        margin-top: 10px;
        text-align: right;
        .dropdown-btn-reset {
          color: var(--color-text-default);
          &:hover {
            color: var(--color-main-green);
          }
        }
        .dropdown-btn-submit {
          margin-right: 8px;
        }
      }
      .el-card__body {
        padding: 4px 4px 6px 4px;
        .form-row {
          display: flex;
          flex-wrap: wrap;
          position: relative;
          .el-form-item {
            margin-bottom: 0;
            .el-form-item__label {
              padding-bottom: 0;
            }
          }
        }
      }
    }
  }
  .topic-input-container {
    position: relative;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    &.required {
      .el-input.publish-topic-input {
        .el-input__wrapper {
          border: 1px solid var(--color-minor-red) !important;
          border-right: none !important;
        }
      }
      .el-select.header-select {
        .el-select__wrapper {
          border: 1px solid var(--color-minor-red) !important;
          border-left: none !important;
        }
      }
    }
  }
  .publish-topic-input.el-input {
    flex: 1 1 0;
    min-width: 0;
    width: auto;
    display: flex;
    @include topic-input__inner;
    .el-input__wrapper {
      padding: 0 16px;
    }
  }
  .header-select.el-select {
    flex: 0 0 32px;
    width: 32px;
    display: block;
    @include topic-input__inner;
    .el-select__wrapper {
      padding: 0 8px 0 0;
      gap: 0;
      justify-content: flex-end;
    }
    .el-select__selection {
      display: none;
    }
  }
  .publish-body {
    display: flex;
    flex-direction: column;
    min-height: 0;
    .editor-container {
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
  }
  .editor-container {
    padding: 0 6px;
    display: flex;
    justify-content: space-around;
    .publish-footer {
      height: 100%;
      width: 100%;
      flex: 1 1 auto;
    }
    .send-btn {
      position: fixed;
      right: 16px;
      bottom: 10px;
      background: var(--color-bg-btn-gradient);
      border-radius: 50%;
      text-align: center;
      box-shadow:
        #00000011 0px 1px 3px,
        #0000002e 0px 1px 2px;
      width: 28px;
      height: 28px;
      line-height: 29px;
      .icon-send {
        font-size: 16px;
        color: var(--color-action-foreground);
      }
      &:active {
        box-shadow: none;
      }
      &.is-disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
    }
  }
  .publish-metadata {
    container-type: inline-size;
    container-name: publish-toolbar;
    background: var(--color-bg-normal);
    padding: 0 13px;
    margin-top: 6px;
    margin-bottom: 2px;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: space-between;
    .el-input__inner {
      padding: 4px 10px;
    }
    .publish-label {
      color: var(--color-text-default);
      margin-right: 0px;
    }
    .payload-select {
      width: 88px;
      flex-shrink: 0;
      margin-right: 4px;
    }
    .qos-select {
      width: 76px;
      flex-shrink: 0;
      margin-right: 4px;
    }
    .retain-checkbox,
    .batch-checkbox {
      margin-right: 4px;
      .el-checkbox__input {
        line-height: 1px;
      }
      .el-checkbox__label {
        padding-left: 8px;
      }
    }
    .el-checkbox.is-bordered + .el-checkbox.is-bordered {
      margin-left: 0;
    }
    .dropdown-btn {
      margin-right: 4px;
      border-radius: 4px;
      &.el-button.is-disabled {
        background-color: transparent;
        border: 1px solid var(--color-border-default);
        color: var(--color-text-historybtn_disabled);
      }
      &:not(.is-disabled) {
        border-color: var(--color-border-default);
        color: var(--color-text-default);
      }
      &.dropdown-btn-active {
        color: var(--color-main-green);
        border-color: var(--color-main-green);
      }
    }
    .el-badge.item {
      .el-badge__content.is-dot {
        top: -1px;
        right: 2px;
        transform: none;
      }
    }
    .el-checkbox__inner {
      border-radius: 100%;
    }
    .actions-dropdown {
      display: inline;
      margin-right: 4px;
    }
    .history-button-group {
      margin-left: auto;
      @include history-button-group;
    }
    .toolbar-icon {
      display: none;
    }
    @container publish-toolbar (max-width: 527px) {
      .el-badge.item,
      .actions-dropdown {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        height: 28px;
        line-height: 1;
      }
      .el-checkbox.retain-checkbox,
      .el-checkbox.batch-checkbox,
      .el-badge.item .dropdown-btn,
      .actions-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        box-sizing: border-box;
        width: 28px;
        height: 28px;
        border-width: 1px;
        padding: 0;
        line-height: 1;
      }
      .el-checkbox .el-checkbox__input {
        display: none;
      }
      .el-checkbox .el-checkbox__label,
      .dropdown-btn > span {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        padding: 0;
        margin: 0;
        line-height: 1;
      }
      .actions-btn {
        margin-right: 0;
      }
      .el-checkbox.is-checked:not(.is-disabled) .toolbar-icon {
        color: var(--color-main-green);
      }
      .el-checkbox.is-disabled .toolbar-icon {
        color: var(--color-text-historybtn_disabled);
      }
      .toolbar-icon,
      .actions-btn > .el-icon,
      .actions-btn > i {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        font-size: 14px;
        line-height: 1;
      }
      .toolbar-label {
        // Keep the control's accessible name while only its icon is visible.
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: 0;
        overflow: hidden;
        clip-path: inset(50%);
      }
    }
  }
  .batch-status {
    flex-shrink: 0;
    height: 24px;
    line-height: 24px;
    padding: 0 48px 0 16px;
    color: var(--color-text-tips);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    &.invalid {
      height: auto;
      max-height: 50%;
      box-sizing: border-box;
      padding-top: 3px;
      padding-bottom: 3px;
      line-height: 18px;
      overflow: auto;
      white-space: normal;
      overflow-wrap: anywhere;
      color: var(--color-minor-red);
    }
  }
  .disabled-mask {
    position: absolute;
    width: 100%;
    height: 100%;
    background-color: var(--color-bg-primary);
    opacity: 0.5;
    cursor: not-allowed;
    z-index: 9;
    top: 0;
  }
}
.el-select-dropdown.el-popper.header-select--popper {
  max-width: 360px;
  .el-select-dropdown__empty {
    width: 80px;
  }
  .header-option-content {
    display: flex;
    align-items: center;
  }
  .header-option-topic {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    unicode-bidi: plaintext;
    text-align: left;
  }
  .header-option-meta {
    flex-shrink: 0;
    margin-left: 8px;
    color: #8492a6;
    font-size: 12px;
  }
  .header-option-delete {
    flex-shrink: 0;
    margin-left: 8px;
    margin-right: -10px;
    color: #8492a6;
    font-size: 14px;
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s ease;
    &:hover {
      color: var(--color-minor-red);
    }
  }
  .el-select-dropdown__item:hover .header-option-delete {
    opacity: 1;
    pointer-events: auto;
  }
}
</style>

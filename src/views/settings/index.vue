<template>
  <div class="settings-view rightbar">
    <h1 class="titlebar">{{ $t('settings.settings') }}</h1>
    <div class="settings-general settings-grid">
      <div class="settings-title">{{ $t('settings.general') }}</div>

      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.language') }}</label>
        </el-col>
        <el-col :span="4">
          <el-select
            class="settings-options"
            :model-value="langPreference"
            size="small"
            @change="handleSelectChange('lang', $event)"
          >
            <el-option v-for="(lang, index) in langOptions" :key="index" :label="lang.label" :value="lang.value">
            </el-option>
          </el-select>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.automatically') }}</label>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="autoCheck"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleAutoCheckSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.autoResub') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.autoResubDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="autoResub"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleAutoResubSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.multiTopics') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.multiTopicsDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="multiTopics"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleMultiTopicsSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.maxReconnectTimes') }}</label>
        </el-col>
        <el-col :span="4">
          <el-input-number size="small" :model-value="maxReconnectTimes" :min="1" @change="handleInputChanged">
          </el-input-number>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item settings-item-wide" justify="space-between" align="middle">
        <el-col :span="14">
          <label>{{ $t('settings.maxPayloadDisplaySize') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :show-after="500">
            <template #content>
              <div v-html="$t('settings.maxPayloadDisplaySizeDesc')"></div>
            </template>
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="10" class="settings-slider-col">
          <PayloadSizeControl
            :value="payloadDisplaySizeValue"
            :min="minPayloadDisplaySize"
            :max="maxPayloadDisplaySizeLimit"
            :step="payloadDisplaySizeStep"
            :presets="payloadDisplaySizePresets"
            @change="handleMaxPayloadDisplaySizeChange"
          />
        </el-col>
      </el-row>

      <el-divider></el-divider>
    </div>

    <div class="settings-appearance settings-grid">
      <div class="settings-title">{{ $t('settings.appearance') }}</div>

      <el-divider></el-divider>

      <!-- Syncing with the OS disables the theme picker, so the two share one card across two columns. -->
      <div class="settings-item-group">
        <el-row class="settings-item" justify="space-between">
          <el-col :span="20">
            <label>{{ $t('settings.syncOsTheme') }}</label>
            <el-tooltip
              placement="top"
              :effect="currentTheme !== 'light' ? 'light' : 'dark'"
              :show-after="500"
              :content="$t('settings.syncOsThemeDesc')"
            >
              <a href="javascript:;" class="icon-oper">
                <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
              </a>
            </el-tooltip>
          </el-col>
          <el-col :span="4">
            <el-switch
              :model-value="syncOsTheme"
              style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
              @change="handleSyncOsThemeSwitchChange"
            >
            </el-switch>
          </el-col>
        </el-row>
        <el-row class="settings-item" justify="space-between" align="middle">
          <el-col :span="20">
            <label>{{ $t('settings.theme') }}</label>
          </el-col>
          <el-col :span="4">
            <el-select
              class="settings-options"
              :model-value="currentTheme"
              size="small"
              :disabled="syncOsTheme"
              @change="handleSelectChange('theme', $event)"
            >
              <el-option
                v-for="(theme, index) in themeOptions"
                :key="index"
                :label="$t(`settings.${theme.value}`)"
                :value="theme.value"
              >
              </el-option>
            </el-select>
          </el-col>
        </el-row>
      </div>

      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.jsonHighlight') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :show-after="500">
            <template #content>
              <div v-html="$t('settings.jsonHighlightDesc')"></div>
            </template>
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="jsonHighlight"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleJsonHighlightSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>
    </div>

    <div class="settings-advanced settings-grid">
      <div class="settings-title">{{ $t('settings.advanced') }}</div>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('log.logLevel') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :show-after="500">
            <template #content>
              <div v-html="$t('log.logLevelDesc')"></div>
            </template>
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-select class="settings-options" :model-value="logLevel" size="small" @change="handleLevelChange">
            <el-option label="DEBUG" value="debug"></el-option>
            <el-option label="INFO" value="info"></el-option>
            <el-option label="WARN" value="warn"></el-option>
            <el-option label="ERROR" value="error"></el-option>
          </el-select>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.dataRecoveryWithMessages') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button class="settings-btn" type="primary" size="small" icon="el-icon-upload2" @click="handleImportData">
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.dataBackupWithMessages') }}</label>
        </el-col>

        <el-col :span="4">
          <el-button class="settings-btn" type="primary" size="small" icon="el-icon-printer" @click="handleExportData">
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.importConnectionConfig') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="primary"
            size="small"
            icon="el-icon-upload2"
            @click="handleImportConnectionPackage"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.exportConnectionConfig') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="primary"
            size="small"
            icon="el-icon-printer"
            @click="handleExportConnectionPackage"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.historyCleanup') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="danger"
            size="small"
            icon="el-icon-delete"
            @click="handleCleanupHistoryData"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.ignoreQoS0Message') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.ignoreQoS0MessageDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="ignoreQoS0Message"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleIgnoreQoS0MessageSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchPublishEnabled') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.batchPublishEnabledDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="batchPublishEnabled"
            style="--el-switch-on-color: #13ce66; --el-switch-off-color: #a2a9b0"
            @change="handleBatchPublishEnabledChange"
          />
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchStorageMode') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.batchStorageModeDesc', { items: batchSummaryItems, bytes: batchSummaryBytes })"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-select
            class="settings-options"
            size="small"
            :model-value="batchStorageMode"
            @change="handleBatchStorageModeChange"
          >
            <el-option value="full" :label="$t('settings.batchFull')" />
            <el-option value="summary" :label="$t('settings.batchSummaryOnly')" />
          </el-select>
        </el-col>
      </el-row>
      <el-divider></el-divider>
      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchMaxItems') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.batchMaxItemsDesc', { min: minBatchMaxItems, max: maxBatchMaxItems })"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <div @change.capture="handleBatchLimitInput($event, 'items')">
            <el-input-number
              size="small"
              :model-value="batchMaxItems"
              :min="minBatchMaxItems"
              :max="maxBatchMaxItems"
              @change="handleBatchLimitChange($event, 'items')"
            />
          </div>
        </el-col>
      </el-row>
      <el-divider></el-divider>
      <el-row class="settings-item" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchMaxBytes') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="
              $t('settings.batchMaxBytesDesc', {
                min: minBatchMaxBytes,
                max: maxBatchMaxBytes,
                default: defaultBatchMaxBytes,
              })
            "
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <div @change.capture="handleBatchLimitInput($event, 'bytes')">
            <el-input-number
              size="small"
              :model-value="batchMaxBytes"
              :min="minBatchMaxBytes"
              :max="maxBatchMaxBytes"
              @change="handleBatchLimitChange($event, 'bytes')"
            />
          </div>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.topicWhitespaceDetection') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.topicWhitespaceDetectionDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="topicWhitespaceDetection"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleTopicWhitespaceDetectionChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.decompressGzip') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.decompressGzipDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="decompressGzip"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleDecompressGzipChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.enableHardwareAcceleration') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.enableHardwareAccelerationDesc')"
          >
            <span class="icon-oper" role="button" tabindex="0">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </span>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :model-value="enableHardwareAcceleration"
            style="--el-switch-on-color: var(--color-action-green); --el-switch-off-color: #a2a9b0"
            @change="handleEnableHardwareAccelerationChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.lowGraphicsMode') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :show-after="500"
            :content="$t('settings.lowGraphicsModeDesc')"
          >
            <span class="icon-oper" role="button" tabindex="0">
              <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
            </span>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-select
            class="settings-options"
            :model-value="lowGraphicsPreference"
            size="small"
            @change="handleLowGraphicsPreferenceChange"
          >
            <el-option :label="$t('settings.lowGraphicsAuto')" value="auto"></el-option>
            <el-option :label="$t('settings.lowGraphicsOn')" value="on"></el-option>
            <el-option :label="$t('settings.lowGraphicsOff')" value="off"></el-option>
          </el-select>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <ImportData v-model:visible="showImportData" />
      <ExportData v-model:visible="showExportData" />
      <ConnectionTransferDialog v-model:visible="showTransferDialog" :mode="transferDialogMode" />
      <ClearUpHistoryData v-model:visible="showHistoryData" />
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapActions, mapGetters } from 'vuex'
import type { LowGraphicsPreference } from '@/utils/lowGraphics'
import { app as remoteApp } from '@electron/remote'
import ImportData from '@/components/ImportData.vue'
import ExportData from '@/components/ExportData.vue'
import ConnectionTransferDialog, { TransferDialogMode } from '@/components/ConnectionTransferDialog.vue'
import ClearUpHistoryData from '@/components/ClearUpHistoryData.vue'
import {
  MIN_BATCH_MAX_ITEMS,
  MAX_BATCH_MAX_ITEMS,
  MIN_BATCH_MAX_BYTES,
  MAX_BATCH_MAX_BYTES,
  DEFAULT_BATCH_MAX_BYTES,
  normalizeBatchMaxItems,
  normalizeBatchMaxBytes,
  MAX_MAX_PAYLOAD_DISPLAY_SIZE,
  MIN_MAX_PAYLOAD_DISPLAY_SIZE,
  normalizeMaxPayloadDisplaySize,
} from '@/utils/data'
import { BATCH_SUMMARY_ITEMS, BATCH_SUMMARY_BYTES } from '@/utils/batchPayload'
import { formatBytes } from '@/utils/formatter'

import { applyLangChange, applyThemeChange, themeFromOs } from '@/utils/settingsEffects'
import { normalizeLanguagePreference, resolveEffectiveLanguage, type LanguagePreference } from '@/utils/settings'
import PayloadSizeControl from '@/components/PayloadSizeControl.vue'

export default defineComponent({
  name: 'Settings',
  components: {
    ImportData,
    ExportData,
    ConnectionTransferDialog,
    ClearUpHistoryData,
    PayloadSizeControl,
  },
  data() {
    return {
      themeOptions: [
        { label: 'Light', value: 'light' },
        { label: 'Dark', value: 'dark' },
        { label: 'Night', value: 'night' },
      ] as Options[],
      showImportData: false,
      showExportData: false,
      showTransferDialog: false,
      transferDialogMode: 'export' as TransferDialogMode,
      showHistoryData: false,
      minBatchMaxItems: MIN_BATCH_MAX_ITEMS,
      maxBatchMaxItems: MAX_BATCH_MAX_ITEMS,
      minBatchMaxBytes: MIN_BATCH_MAX_BYTES,
      maxBatchMaxBytes: MAX_BATCH_MAX_BYTES,
      defaultBatchMaxBytes: DEFAULT_BATCH_MAX_BYTES,
      batchSummaryItems: BATCH_SUMMARY_ITEMS,
      batchSummaryBytes: BATCH_SUMMARY_BYTES,
      minPayloadDisplaySize: MIN_MAX_PAYLOAD_DISPLAY_SIZE,
      maxPayloadDisplaySizeLimit: MAX_MAX_PAYLOAD_DISPLAY_SIZE,
      payloadDisplaySizeStep: MIN_MAX_PAYLOAD_DISPLAY_SIZE,
      payloadDisplaySizeValue: MIN_MAX_PAYLOAD_DISPLAY_SIZE,
      payloadDisplaySizePresets: [
        MIN_MAX_PAYLOAD_DISPLAY_SIZE,
        24 * 1024,
        32 * 1024,
        64 * 1024,
        128 * 1024,
        256 * 1024,
        512 * 1024,
        1024 * 1024,
        MAX_MAX_PAYLOAD_DISPLAY_SIZE,
      ],
    }
  },
  computed: {
    ...mapGetters([
      'currentTheme',
      'currentLang',
      'langPreference',
      'systemLang',
      'autoCheck',
      'autoResub',
      'syncOsTheme',
      'maxReconnectTimes',
      'multiTopics',
      'jsonHighlight',
      'logLevel',
      'ignoreQoS0Message',
      'topicWhitespaceDetection',
      'decompressGzip',
      'maxPayloadDisplaySize',
      'enableHardwareAcceleration',
      'lowGraphicsPreference',
      'batchPublishEnabled',
      'batchStorageMode',
      'batchMaxItems',
      'batchMaxBytes',
    ]),
    langOptions(): Options[] {
      return [
        { label: this.$t('settings.followSystem') as string, value: 'system' },
        { label: '简体中文', value: 'zh' },
        { label: 'English', value: 'en' },
        { label: '日本語', value: 'ja' },
        { label: 'Türkçe', value: 'tr' },
        { label: 'Magyar', value: 'hu' },
        { label: '한국어', value: 'ko' },
      ]
    },
  },
  created() {
    this.payloadDisplaySizeValue = this.maxPayloadDisplaySize as number
  },
  methods: {
    ...mapActions({
      actionTheme: 'TOGGLE_THEME',
      actionLang: 'TOGGLE_LANG',
      actionSetLangPreference: 'SET_LANG_PREFERENCE',
      actionAutoCheck: 'TOGGLE_AUTO_CHECK',
      actionAutoResub: 'TOGGLE_AUTO_RESUB',
      actionSyncOsTheme: 'TOGGLE_SYNC_OS_THEME',
      actionMaxReconnectTimes: 'SET_MAX_RECONNECT_TIMES',
      actionToggleMultiTopics: 'TOGGLE_MULTI_TOPICS',
      actionToggleJsonHighlight: 'TOGGLE_JSON_HIGHLIGHT',
      actionSetLogLevel: 'SET_LOG_LEVEL',
      actionToggleIgnoreQoS0Message: 'TOGGLE_IGNORE_QOS0_MESSAGE',
      actionToggleTopicWhitespaceDetection: 'TOGGLE_TOPIC_WHITESPACE_DETECTION',
      actionToggleDecompressGzip: 'TOGGLE_DECOMPRESS_GZIP',
      actionSetMaxPayloadDisplaySize: 'SET_MAX_PAYLOAD_DISPLAY_SIZE',
      actionToggleEnableHardwareAcceleration: 'TOGGLE_ENABLE_HARDWARE_ACCELERATION',
      actionSetLowGraphicsPreference: 'SET_LOW_GRAPHICS_PREFERENCE',
      actionBatchPublishEnabled: 'SET_BATCH_PUBLISH_ENABLED',
      actionBatchStorageMode: 'SET_BATCH_STORAGE_MODE',
      actionBatchMaxItems: 'SET_BATCH_MAX_ITEMS',
      actionBatchMaxBytes: 'SET_BATCH_MAX_BYTES',
    }),
    handleMaxPayloadDisplaySizeChange(value: number) {
      const normalizedValue = normalizeMaxPayloadDisplaySize(value)
      if (normalizedValue !== value) {
        const message = this.$t('settings.maxPayloadDisplaySizeRange', {
          min: formatBytes(MIN_MAX_PAYLOAD_DISPLAY_SIZE),
          max: formatBytes(MAX_MAX_PAYLOAD_DISPLAY_SIZE),
        }) as string
        this.$message.warning(message)
      }
      this.payloadDisplaySizeValue = normalizedValue
      this.actionSetMaxPayloadDisplaySize({ maxPayloadDisplaySize: normalizedValue })
    },
    handleSelectChange(type: 'lang' | 'theme', value: string | number | boolean): void {
      if (type === 'theme') {
        this.actionTheme({ currentTheme: value as string })
        applyThemeChange(value as string)
      } else if (type === 'lang') {
        const preference = normalizeLanguagePreference(value) as LanguagePreference
        const effectiveLang = resolveEffectiveLanguage(preference, this.systemLang as Language)
        this.actionSetLangPreference({ langPreference: preference })
        applyLangChange(effectiveLang, preference)
      }
    },
    handleAutoCheckSwitchChange(value: boolean) {
      this.actionAutoCheck({ autoCheck: value })
    },
    handleAutoResubSwitchChange(value: boolean) {
      this.actionAutoResub({ autoResub: value })
    },
    handleSyncOsThemeSwitchChange(value: boolean) {
      if (value) {
        this.handleSelectChange('theme', themeFromOs())
      }
      this.actionSyncOsTheme({ syncOsTheme: value })
    },
    handleMultiTopicsSwitchChange(value: boolean) {
      this.actionToggleMultiTopics({ multiTopics: value })
    },
    handleTopicWhitespaceDetectionChange(value: boolean) {
      this.actionToggleTopicWhitespaceDetection({ topicWhitespaceDetection: value })
    },
    handleDecompressGzipChange(value: boolean) {
      this.actionToggleDecompressGzip({ decompressGzip: value })
    },
    handleEnableHardwareAccelerationChange(value: boolean) {
      this.actionToggleEnableHardwareAcceleration({ enableHardwareAcceleration: value })
      this.promptAppRestart()
    },
    // Applies immediately (Home.vue mirrors the getter onto <html>), so no restart prompt.
    handleLowGraphicsPreferenceChange(value: LowGraphicsPreference) {
      this.actionSetLowGraphicsPreference({ preference: value })
    },
    handleInputChanged(value: number) {
      this.actionMaxReconnectTimes({ maxReconnectTimes: value })
    },
    handleJsonHighlightSwitchChange(value: boolean) {
      this.actionToggleJsonHighlight({ jsonHighlight: value })
    },
    handleImportData() {
      this.showImportData = true
    },
    handleExportData() {
      this.showExportData = true
    },
    handleImportConnectionPackage() {
      this.transferDialogMode = 'import'
      this.showTransferDialog = true
    },
    handleExportConnectionPackage() {
      this.transferDialogMode = 'export'
      this.showTransferDialog = true
    },
    handleCleanupHistoryData() {
      this.showHistoryData = true
    },
    handleBatchPublishEnabledChange(value: boolean) {
      this.actionBatchPublishEnabled({ batchPublishEnabled: value })
    },
    async handleBatchStorageModeChange(value: App['batchStorageMode']) {
      if (value === 'summary' && this.batchStorageMode !== 'summary') {
        try {
          await this.$confirm(
            this.$t('settings.batchSummaryConfirm', {
              items: BATCH_SUMMARY_ITEMS,
              bytes: BATCH_SUMMARY_BYTES,
            }) as string,
            this.$tc('common.warning'),
            { type: 'warning' },
          )
        } catch {
          return
        }
      }
      this.actionBatchStorageMode({ batchStorageMode: value })
    },
    handleBatchLimitInput(event: Event, kind: 'items' | 'bytes') {
      const input = event.target as HTMLInputElement
      if (!input.value.trim()) return
      const value = Number(input.value)
      const min = kind === 'items' ? MIN_BATCH_MAX_ITEMS : MIN_BATCH_MAX_BYTES
      const max = kind === 'items' ? MAX_BATCH_MAX_ITEMS : MAX_BATCH_MAX_BYTES
      if (Number.isNaN(value)) {
        this.$message.warning(this.$t('settings.batchSettingInvalid') as string)
      } else if (value < min || value > max) {
        this.$message.warning(
          this.$t('settings.batchLimitAdjusted', { value: Math.min(max, Math.max(min, value)) }) as string,
        )
      }
    },
    handleBatchLimitChange(value: number | undefined, kind: 'items' | 'bytes') {
      const normalize = kind === 'items' ? normalizeBatchMaxItems : normalizeBatchMaxBytes
      if (normalize(value as number) !== value) {
        this.$message.warning(this.$t('settings.batchSettingInvalid') as string)
        return
      }
      if (kind === 'items') {
        this.actionBatchMaxItems({ batchMaxItems: value })
      } else {
        this.actionBatchMaxBytes({ batchMaxBytes: value })
      }
    },
    handleLevelChange(val: LogLevel) {
      this.actionSetLogLevel({
        logLevel: val,
      })
    },
    handleIgnoreQoS0MessageSwitchChange(value: boolean) {
      this.actionToggleIgnoreQoS0Message({ ignoreQoS0Message: value })
    },
    promptAppRestart() {
      this.$confirm(this.$t('settings.restartRequiredDesc') as string, {
        title: this.$t('settings.restartRequired') as string,
        showClose: false,
        closeOnClickModal: false,
        confirmButtonText: this.$t('settings.restartNow') as string,
        cancelButtonText: this.$t('settings.restartLater') as string,
        type: 'warning',
      })
        .then(() => {
          remoteApp.relaunch()
          remoteApp.exit()
        })
        .catch(() => undefined)
    },
  },
})
</script>

<style lang="scss" scoped>
@import '@/assets/scss/variable.scss';

.settings-view.rightbar {
  position: relative;
  height: auto !important;
  min-height: 100%;
  box-sizing: border-box;
  padding: 0 16px 56px;
  -moz-user-select: none;
  -khtml-user-select: none;
  user-select: none;

  .settings-general {
    margin-top: 30px;
  }

  .settings-general,
  .settings-appearance {
    margin-bottom: 48px;
  }

  .settings-advanced {
    margin-bottom: 0;
  }

  // The MCP section renders its own rows inside this view, so they need :deep().
  :deep(.el-divider--horizontal) {
    margin: 15px 0;
  }

  .settings-title {
    color: var(--color-text-light);
    margin-bottom: -5px;
  }

  // One card per setting, three cards per row; a card keeps its label and its control together.
  .settings-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;

    // The rows are cards now, so the per-row separators go away and the title draws its own line.
    > .el-divider {
      display: none;
    }

    > .settings-title {
      grid-column: 1 / -1;
      margin-bottom: 0;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--color-border-default);
    }

    > .settings-item {
      min-width: 0;
      margin: 0;
      padding: 12px 14px;
      border: 1px solid var(--color-border-default);
      border-radius: 8px;
      background-color: var(--color-bg-normal);

      // Label above its control; the wide row below keeps the side-by-side slider layout.
      &:not(.settings-item-wide) {
        flex-direction: column;
        flex-wrap: nowrap;
        align-items: stretch;
        justify-content: flex-start;
        gap: 8px;

        > :deep(.el-col) {
          flex: 0 0 auto;
          width: 100%;
          max-width: 100%;
          text-align: left;
        }
      }
    }

    > .settings-item-wide {
      grid-column: 1 / -1;
    }

    // Related settings share one card across two columns (syncing with the OS disables the theme picker).
    > .settings-item-group {
      grid-column: span 2;
      display: flex;
      align-items: stretch;
      min-width: 0;
      padding: 12px 14px;
      border: 1px solid var(--color-border-default);
      border-radius: 8px;
      background-color: var(--color-bg-normal);

      > .settings-item {
        flex: 1 1 0;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: none;
        border-radius: 0;
        background: transparent;
        flex-direction: column;
        flex-wrap: nowrap;
        align-items: stretch;
        justify-content: flex-start;
        gap: 8px;

        &:first-child {
          padding-right: 14px;
          border-right: 1px solid var(--color-border-default);
        }

        &:last-child {
          padding-left: 14px;
        }

        > :deep(.el-col) {
          flex: 0 0 auto;
          width: 100%;
          max-width: 100%;
          text-align: left;
        }
      }
    }

    > .settings-item-field {
      // The model picker is absolutely positioned against this column, so it stays above its own input.
      :deep(.el-col:last-child) {
        position: relative;
      }
      :deep(.el-autocomplete),
      :deep(.el-input) {
        width: 100%;
      }
    }
  }

  .settings-item {
    label {
      color: var(--color-text-title);
    }
  }

  :deep(.el-col-4),
  :deep(.el-col-6) {
    text-align: right;
  }

  .settings-slider-col {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .settings-options {
    :deep(.el-select__wrapper),
    :deep(.el-input__wrapper) {
      border: none;
      box-shadow: none;
      background: transparent;
      font-size: $font-size--body;
      color: var(--color-text-default);
    }

    :deep(.el-select__wrapper) {
      padding-left: 0;
    }

    :deep(.el-select__selected-item),
    :deep(.el-input__inner) {
      border: none;
      background: transparent;
      font-size: $font-size--body;
      color: var(--color-text-default);
    }

    &.el-select {
      width: 140px;
    }

    &.el-select :deep(.el-select__caret),
    &.el-select :deep(.el-input .el-select__caret) {
      color: var(--color-text-default);
    }
  }

  :deep(.el-input-number__increase),
  :deep(.el-input-number__decrease) {
    background: transparent;
  }
  :deep(.el-input-number__decrease) {
    border-right: 1px solid var(--color-border-default);
  }
  :deep(.el-input-number__increase) {
    border-left: 1px solid var(--color-border-default);
  }
  .el-input-number--small :deep(.el-input__inner) {
    text-align: center;
  }

  // Element's control icons are <i> / .el-icon too.
  :deep(i),
  :deep(.el-icon) {
    font-size: 16px;
  }
  .settings-btn {
    width: 90px;
  }
  :deep(.icon-oper) {
    position: relative;
    top: 1px;
    left: 5px;
    color: var(--color-text-default);
    cursor: help;
  }
}
</style>

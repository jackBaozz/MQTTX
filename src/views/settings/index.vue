<template>
  <div class="settings-view rightbar">
    <h1 class="titlebar">{{ $t('settings.settings') }}</h1>
    <div class="settings-general settings-grid">
      <div class="settings-title">{{ $t('settings.general') }}</div>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.language') }}</label>
        </el-col>
        <el-col :span="4">
          <el-select
            class="settings-options"
            :value="currentLang"
            size="mini"
            @change="handleSelectChange('lang', $event)"
          >
            <el-option v-for="(lang, index) in langOptions" :key="index" :label="lang.label" :value="lang.value">
            </el-option>
          </el-select>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.automatically') }}</label>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="autoCheck"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleAutoCheckSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.autoResub') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.autoResubDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="autoResub"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleAutoResubSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.multiTopics') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.multiTopicsDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="multiTopics"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleMultiTopicsSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.maxReconnectTimes') }}</label>
        </el-col>
        <el-col :span="4">
          <el-input-number size="mini" :value="maxReconnectTimes" :min="1" @change="handleInputChanged">
          </el-input-number>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item settings-item-wide" type="flex" justify="space-between" align="middle">
        <el-col :span="14">
          <label>{{ $t('settings.maxPayloadDisplaySize') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('settings.maxPayloadDisplaySizeDesc')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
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
        <el-row class="settings-item" type="flex" justify="space-between">
          <el-col :span="20">
            <label>{{ $t('settings.syncOsTheme') }}</label>
            <el-tooltip
              placement="top"
              :effect="currentTheme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('settings.syncOsThemeDesc')"
            >
              <a href="javascript:;" class="icon-oper">
                <i class="el-icon-warning-outline"></i>
              </a>
            </el-tooltip>
          </el-col>
          <el-col :span="4">
            <el-switch
              :value="syncOsTheme"
              active-color="var(--color-action-green)"
              inactive-color="#A2A9B0"
              @change="handleSyncOsThemeSwitchChange"
            >
            </el-switch>
          </el-col>
        </el-row>
        <el-row class="settings-item" type="flex" justify="space-between" align="middle">
          <el-col :span="20">
            <label>{{ $t('settings.theme') }}</label>
          </el-col>
          <el-col :span="4">
            <el-select
              class="settings-options"
              :value="currentTheme"
              size="mini"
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

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.jsonHighlight') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('settings.jsonHighlightDesc')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="jsonHighlight"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleJsonHighlightSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>
    </div>

    <div class="settings-advanced settings-grid">
      <div class="settings-title">{{ $t('settings.extends') }}</div>
      <el-divider></el-divider>
      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>MQTTX CLI</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('settings.installCLITips')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="primary"
            size="mini"
            icon="el-icon-download"
            :loading="installing"
            @click="handleInstallCLI"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>
      <el-dialog
        width="50%"
        :title="$t('settings.downloadingCLI')"
        :close-on-click-modal="false"
        :visible.sync="progressVisible"
        :show-close="false"
        append-to-body
      >
        <el-progress :percentage="progressValue" color="var(--color-main-green)"></el-progress>
      </el-dialog>
    </div>

    <div class="settings-advanced settings-grid">
      <div class="settings-title">{{ $t('settings.advanced') }}</div>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('log.logLevel') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('log.logLevelDesc')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-select class="settings-options" :value="logLevel" size="mini" @change="handleLevelChange">
            <el-option label="DEBUG" value="debug"></el-option>
            <el-option label="INFO" value="info"></el-option>
            <el-option label="WARN" value="warn"></el-option>
            <el-option label="ERROR" value="error"></el-option>
          </el-select>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.dataRecoveryWithMessages') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button class="settings-btn" type="primary" size="mini" icon="el-icon-upload2" @click="handleImportData">
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.dataBackupWithMessages') }}</label>
        </el-col>

        <el-col :span="4">
          <el-button class="settings-btn" type="primary" size="mini" icon="el-icon-printer" @click="handleExportData">
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.importConnectionConfig') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="primary"
            size="mini"
            icon="el-icon-upload2"
            @click="handleImportConnectionPackage"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.exportConnectionConfig') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="primary"
            size="mini"
            icon="el-icon-printer"
            @click="handleExportConnectionPackage"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.historyCleanup') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="danger"
            size="mini"
            icon="el-icon-delete"
            @click="handleCleanupHistoryData"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.ignoreQoS0Message') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.ignoreQoS0MessageDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="ignoreQoS0Message"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleIgnoreQoS0MessageSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchPublishEnabled') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.batchPublishEnabledDesc')"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="batchPublishEnabled"
            active-color="#13ce66"
            inactive-color="#A2A9B0"
            @change="handleBatchPublishEnabledChange"
          />
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchStorageMode') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.batchStorageModeDesc', { items: batchSummaryItems, bytes: batchSummaryBytes })"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4"
          ><el-select
            class="settings-options"
            size="mini"
            :value="batchStorageMode"
            @change="handleBatchStorageModeChange"
            ><el-option value="full" :label="$t('settings.batchFull')" /><el-option
              value="summary"
              :label="$t('settings.batchSummaryOnly')" /></el-select
        ></el-col>
      </el-row>
      <el-divider></el-divider>
      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchMaxItems') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.batchMaxItemsDesc', { min: minBatchMaxItems, max: maxBatchMaxItems })"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4"
          ><el-input-number
            size="mini"
            :value="batchMaxItems"
            :min="minBatchMaxItems"
            :max="maxBatchMaxItems"
            @change="handleBatchLimitChange($event, 'items')"
            @change.native.capture="handleBatchLimitInput($event, 'items')"
        /></el-col>
      </el-row>
      <el-divider></el-divider>
      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchMaxBytes') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="
              $t('settings.batchMaxBytesDesc', {
                min: minBatchMaxBytes,
                max: maxBatchMaxBytes,
                default: defaultBatchMaxBytes,
              })
            "
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4"
          ><el-input-number
            size="mini"
            :value="batchMaxBytes"
            :min="minBatchMaxBytes"
            :max="maxBatchMaxBytes"
            @change="handleBatchLimitChange($event, 'bytes')"
            @change.native.capture="handleBatchLimitInput($event, 'bytes')"
        /></el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.topicWhitespaceDetection') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.topicWhitespaceDetectionDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="topicWhitespaceDetection"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleTopicWhitespaceDetectionChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.decompressGzip') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.decompressGzipDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="decompressGzip"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleDecompressGzipChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.enableHardwareAcceleration') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.enableHardwareAccelerationDesc')"
          >
            <span class="icon-oper" role="button" tabindex="0">
              <i class="el-icon-warning-outline"></i>
            </span>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="enableHardwareAcceleration"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleEnableHardwareAccelerationChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.lowGraphicsMode') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.lowGraphicsModeDesc')"
          >
            <span class="icon-oper" role="button" tabindex="0">
              <i class="el-icon-warning-outline"></i>
            </span>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-select
            class="settings-options"
            :value="lowGraphicsPreference"
            size="mini"
            @change="handleLowGraphicsPreferenceChange"
          >
            <el-option :label="$t('settings.lowGraphicsAuto')" value="auto"></el-option>
            <el-option :label="$t('settings.lowGraphicsOn')" value="on"></el-option>
            <el-option :label="$t('settings.lowGraphicsOff')" value="off"></el-option>
          </el-select>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <ImportData :visible.sync="showImportData" />
      <ExportData :visible.sync="showExportData" />
      <ConnectionTransferDialog :visible.sync="showTransferDialog" :mode="transferDialogMode" />
      <ClearUpHistoryData :visible.sync="showHistoryData" />
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue } from 'vue-property-decorator'
import type { LowGraphicsPreference } from '@/utils/lowGraphics'
import { Getter, Action } from 'vuex-class'
import { ipcRenderer } from 'electron'
import { app as remoteApp } from '@electron/remote'
import ImportData from '@/components/ImportData.vue'
import ExportData from '@/components/ExportData.vue'
import ConnectionTransferDialog, { TransferDialogMode } from '@/components/ConnectionTransferDialog.vue'
import ClearUpHistoryData from '@/components/ClearUpHistoryData.vue'
import throttle from 'lodash/throttle'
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
import PayloadSizeControl from '@/components/PayloadSizeControl.vue'

@Component({
  components: {
    ImportData,
    ExportData,
    ConnectionTransferDialog,
    ClearUpHistoryData,
    PayloadSizeControl,
  },
})
export default class Settings extends Vue {
  @Action('TOGGLE_THEME') private actionTheme!: (payload: { currentTheme: string }) => void
  @Action('TOGGLE_LANG') private actionLang!: (payload: { currentLang: string }) => void
  @Action('TOGGLE_AUTO_CHECK') private actionAutoCheck!: (payload: { autoCheck: boolean }) => void
  @Action('TOGGLE_AUTO_RESUB') private actionAutoResub!: (payload: { autoResub: boolean }) => void
  @Action('TOGGLE_SYNC_OS_THEME') private actionSyncOsTheme!: (payload: { syncOsTheme: boolean }) => void
  @Action('SET_MAX_RECONNECT_TIMES') private actionMaxReconnectTimes!: (payload: { maxReconnectTimes: number }) => void
  @Action('TOGGLE_MULTI_TOPICS') private actionToggleMultiTopics!: (payload: { multiTopics: boolean }) => void
  @Action('TOGGLE_JSON_HIGHLIGHT') private actionToggleJsonHighlight!: (payload: { jsonHighlight: boolean }) => void
  @Action('SET_LOG_LEVEL') private actionSetLogLevel!: (payload: { logLevel: LogLevel }) => void
  @Action('TOGGLE_IGNORE_QOS0_MESSAGE') private actionToggleIgnoreQoS0Message!: (payload: {
    ignoreQoS0Message: boolean
  }) => void
  @Action('TOGGLE_TOPIC_WHITESPACE_DETECTION') private actionToggleTopicWhitespaceDetection!: (payload: {
    topicWhitespaceDetection: boolean
  }) => void
  @Action('TOGGLE_DECOMPRESS_GZIP') private actionToggleDecompressGzip!: (payload: { decompressGzip: boolean }) => void
  @Action('SET_MAX_PAYLOAD_DISPLAY_SIZE') private actionSetMaxPayloadDisplaySize!: (payload: {
    maxPayloadDisplaySize: number
  }) => void
  @Action('TOGGLE_ENABLE_HARDWARE_ACCELERATION') private actionToggleEnableHardwareAcceleration!: (payload: {
    enableHardwareAcceleration: boolean
  }) => void
  @Action('SET_LOW_GRAPHICS_PREFERENCE')
  private actionSetLowGraphicsPreference!: (payload: { preference: LowGraphicsPreference }) => void

  @Action('SET_BATCH_PUBLISH_ENABLED') private actionBatchPublishEnabled!: (payload: {
    batchPublishEnabled: boolean
  }) => void
  @Action('SET_BATCH_STORAGE_MODE') private actionBatchStorageMode!: (payload: {
    batchStorageMode: App['batchStorageMode']
  }) => void
  @Action('SET_BATCH_MAX_ITEMS') private actionBatchMaxItems!: (payload: { batchMaxItems: number }) => void
  @Action('SET_BATCH_MAX_BYTES') private actionBatchMaxBytes!: (payload: { batchMaxBytes: number }) => void

  @Getter('currentTheme') private currentTheme!: Theme
  @Getter('currentLang') private currentLang!: Language
  @Getter('autoCheck') private autoCheck!: boolean
  @Getter('autoResub') private autoResub!: boolean
  @Getter('syncOsTheme') private syncOsTheme!: boolean
  @Getter('maxReconnectTimes') private maxReconnectTimes!: number
  @Getter('multiTopics') private multiTopics!: boolean
  @Getter('jsonHighlight') private jsonHighlight!: boolean
  @Getter('logLevel') private logLevel!: LogLevel
  @Getter('ignoreQoS0Message') private ignoreQoS0Message!: boolean
  @Getter('topicWhitespaceDetection') private topicWhitespaceDetection!: boolean
  @Getter('decompressGzip') private decompressGzip!: boolean
  @Getter('maxPayloadDisplaySize') private maxPayloadDisplaySize!: number
  @Getter('enableHardwareAcceleration') private enableHardwareAcceleration!: boolean
  @Getter('lowGraphicsPreference') private lowGraphicsPreference!: LowGraphicsPreference
  @Getter('batchPublishEnabled') private batchPublishEnabled!: boolean
  @Getter('batchStorageMode') private batchStorageMode!: App['batchStorageMode']
  @Getter('batchMaxItems') private batchMaxItems!: number
  @Getter('batchMaxBytes') private batchMaxBytes!: number

  private langOptions: Options[] = [
    { label: '简体中文', value: 'zh' },
    { label: 'English', value: 'en' },
    { label: '日本語', value: 'ja' },
    { label: 'Türkçe', value: 'tr' },
    { label: 'Magyar', value: 'hu' },
    { label: '한국어', value: 'ko' },
  ]
  private themeOptions: Options[] = [
    { label: 'Light', value: 'light' },
    { label: 'Dark', value: 'dark' },
    { label: 'Night', value: 'night' },
  ]
  private showImportData = false
  private showExportData = false
  private showTransferDialog = false
  private transferDialogMode: TransferDialogMode = 'export'
  private showHistoryData = false
  private minBatchMaxItems = MIN_BATCH_MAX_ITEMS
  private maxBatchMaxItems = MAX_BATCH_MAX_ITEMS
  private minBatchMaxBytes = MIN_BATCH_MAX_BYTES
  private maxBatchMaxBytes = MAX_BATCH_MAX_BYTES
  private defaultBatchMaxBytes = DEFAULT_BATCH_MAX_BYTES
  private batchSummaryItems = BATCH_SUMMARY_ITEMS
  private batchSummaryBytes = BATCH_SUMMARY_BYTES
  private minPayloadDisplaySize = MIN_MAX_PAYLOAD_DISPLAY_SIZE
  private maxPayloadDisplaySizeLimit = MAX_MAX_PAYLOAD_DISPLAY_SIZE
  private payloadDisplaySizeStep = MIN_MAX_PAYLOAD_DISPLAY_SIZE
  private payloadDisplaySizeValue = MIN_MAX_PAYLOAD_DISPLAY_SIZE
  private payloadDisplaySizePresets = [
    MIN_MAX_PAYLOAD_DISPLAY_SIZE,
    24 * 1024,
    32 * 1024,
    64 * 1024,
    128 * 1024,
    256 * 1024,
    512 * 1024,
    1024 * 1024,
    MAX_MAX_PAYLOAD_DISPLAY_SIZE,
  ]

  private handleMaxPayloadDisplaySizeChange(value: number) {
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
  }

  private handleSelectChange(type: 'lang' | 'theme', value: string | number | boolean): void {
    if (type === 'theme') {
      this.actionTheme({ currentTheme: value as string })
      applyThemeChange(value as string)
    } else if (type === 'lang') {
      this.actionLang({ currentLang: value as string })
      applyLangChange(value as string)
    }
  }

  private handleAutoCheckSwitchChange(value: boolean) {
    this.actionAutoCheck({ autoCheck: value })
  }

  private handleAutoResubSwitchChange(value: boolean) {
    this.actionAutoResub({ autoResub: value })
  }

  private handleSyncOsThemeSwitchChange(value: boolean) {
    if (value) {
      this.handleSelectChange('theme', themeFromOs())
    }
    this.actionSyncOsTheme({ syncOsTheme: value })
  }

  private handleMultiTopicsSwitchChange(value: boolean) {
    this.actionToggleMultiTopics({ multiTopics: value })
  }

  private handleTopicWhitespaceDetectionChange(value: boolean) {
    this.actionToggleTopicWhitespaceDetection({ topicWhitespaceDetection: value })
  }

  private handleDecompressGzipChange(value: boolean) {
    this.actionToggleDecompressGzip({ decompressGzip: value })
  }

  private handleEnableHardwareAccelerationChange(value: boolean) {
    this.actionToggleEnableHardwareAcceleration({ enableHardwareAcceleration: value })
    this.promptAppRestart()
  }

  // Applies immediately (Home.vue mirrors the getter onto <html>), so no restart prompt.
  private handleLowGraphicsPreferenceChange(value: LowGraphicsPreference) {
    this.actionSetLowGraphicsPreference({ preference: value })
  }

  private handleInputChanged(value: number) {
    this.actionMaxReconnectTimes({ maxReconnectTimes: value })
  }

  private handleJsonHighlightSwitchChange(value: boolean) {
    this.actionToggleJsonHighlight({ jsonHighlight: value })
  }

  private handleImportData() {
    this.showImportData = true
  }

  private handleExportData() {
    this.showExportData = true
  }

  private handleImportConnectionPackage() {
    this.transferDialogMode = 'import'
    this.showTransferDialog = true
  }

  private handleExportConnectionPackage() {
    this.transferDialogMode = 'export'
    this.showTransferDialog = true
  }

  private handleCleanupHistoryData() {
    this.showHistoryData = true
  }

  private handleBatchPublishEnabledChange(value: boolean) {
    this.actionBatchPublishEnabled({ batchPublishEnabled: value })
  }

  private async handleBatchStorageModeChange(value: App['batchStorageMode']) {
    if (value === 'summary' && this.batchStorageMode !== 'summary') {
      try {
        await this.$confirm(
          this.$t('settings.batchSummaryConfirm', { items: BATCH_SUMMARY_ITEMS, bytes: BATCH_SUMMARY_BYTES }) as string,
          this.$tc('common.warning'),
          { type: 'warning' },
        )
      } catch {
        return
      }
    }
    this.actionBatchStorageMode({ batchStorageMode: value })
  }

  private handleBatchLimitInput(event: Event, kind: 'items' | 'bytes') {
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
  }

  private handleBatchLimitChange(value: number, kind: 'items' | 'bytes') {
    const normalize = kind === 'items' ? normalizeBatchMaxItems : normalizeBatchMaxBytes
    if (normalize(value) !== value) {
      this.$message.warning(this.$t('settings.batchSettingInvalid') as string)
      return
    }
    if (kind === 'items') {
      this.actionBatchMaxItems({ batchMaxItems: value })
    } else {
      this.actionBatchMaxBytes({ batchMaxBytes: value })
    }
  }

  private handleLevelChange(val: LogLevel) {
    this.actionSetLogLevel({
      logLevel: val,
    })
  }

  private handleIgnoreQoS0MessageSwitchChange(value: boolean) {
    this.actionToggleIgnoreQoS0Message({ ignoreQoS0Message: value })
  }

  private promptAppRestart() {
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
  }

  private created() {
    this.payloadDisplaySizeValue = this.maxPayloadDisplaySize
  }

  private progressVisible = false
  private installing = false
  private progressValue = 0

  private handleInstallCLI() {
    const throttledUpdate = throttle((progress, showProgress) => {
      this.progressValue = parseFloat((progress * 100).toFixed(2))
      this.progressVisible = showProgress
    }, 200)
    this.installing = true
    ipcRenderer.send('installCLI')
    ipcRenderer.on('downloadCLI', (event, ...args) => {
      const progress = args[0]
      const showProgress = args[1]
      throttledUpdate(progress, showProgress)
    })
    ipcRenderer.on('installedCLI', () => {
      this.installing = false
    })
  }

  private unbindIpcEvents(): void {
    ipcRenderer.removeAllListeners('downloadCLI')
    ipcRenderer.removeAllListeners('installedCLI')
  }

  private destroyed(): void {
    this.unbindIpcEvents()
  }
}
</script>

<style lang="scss" scoped>
@import '@/assets/scss/variable.scss';

.settings-view {
  position: relative;
  padding: 0 16px;
  -moz-user-select: none;
  -khtml-user-select: none;
  user-select: none;

  .settings-general {
    margin-top: 30px;
  }

  .settings-general,
  .settings-appearance,
  .settings-advanced {
    margin-bottom: 56px;
  }

  ::v-deep .el-divider--horizontal {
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
        align-items: stretch;
        justify-content: flex-start;
        gap: 8px;

        > ::v-deep .el-col {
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

        > ::v-deep .el-col {
          width: 100%;
          max-width: 100%;
          text-align: left;
        }
      }
    }
  }

  .settings-item {
    label {
      color: var(--color-text-title);
    }
  }

  ::v-deep .el-col-4,
  ::v-deep .el-col-6 {
    text-align: right;
  }

  .settings-slider-col {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .settings-options {
    ::v-deep .el-input__inner {
      border: none;
      background: transparent;
      font-size: $font-size--body;
      color: var(--color-text-default);
    }

    &.el-select {
      width: 108px;
    }

    &.el-select ::v-deep .el-input .el-select__caret {
      color: var(--color-text-default);
    }
  }

  ::v-deep .el-input-number__increase,
  ::v-deep .el-input-number__decrease {
    background: transparent;
  }
  ::v-deep .el-input-number__decrease {
    border-right: 1px solid var(--color-border-default);
  }
  ::v-deep .el-input-number__increase {
    border-left: 1px solid var(--color-border-default);
  }
  .el-input-number--mini ::v-deep .el-input__inner {
    text-align: center;
  }

  // Element's control icons are <i> too.
  ::v-deep i {
    font-size: 16px;
  }
  .settings-btn {
    width: 90px;
  }
  ::v-deep .icon-oper {
    position: relative;
    top: 1px;
    left: 5px;
    color: var(--color-text-default);
    cursor: help;
  }
}
</style>

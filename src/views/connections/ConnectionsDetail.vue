<template>
  <div class="connections-detail">
    <div
      ref="connectionTopbar"
      class="connections-topbar right-topbar"
      :style="{
        left: leftValue,
      }"
    >
      <div class="connections-info">
        <div class="topbar">
          <div class="connection-head">
            <el-tooltip
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('connections.showConnections')"
            >
              <a
                v-if="!showConnectionList"
                href="javascript:;"
                class="show-connections-button"
                @click="
                  toggleShowConnectionList({
                    showConnectionList: true,
                  })
                "
              >
                <i class="iconfont icon-show-connections"></i>
              </a>
            </el-tooltip>
            <el-tooltip
              v-if="showConnectionList"
              :disabled="!showTitleTooltip"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :content="titleName"
              :open-delay="500"
              placement="top"
            >
              <h2 ref="title" :class="[{ offline: !clientConnected }, 'title-name']">
                {{ titleName }}
              </h2>
            </el-tooltip>
            <ConnectionSelect v-else size="mini" width="180px" @change="handleConnectionSelect" />
            <a
              href="javascript:;"
              :class="['collapse-btn', showClientInfo ? 'top' : 'bottom']"
              @click="handleCollapse($route.params.id)"
            >
              <i class="iconfont icon-collapse"></i>
            </a>
            <transition name="el-fade-in">
              <el-popover
                v-if="clientConnected"
                :title="$t('connections.messageCount')"
                popper-class="message-popover"
                placement="right"
                trigger="hover"
              >
                <div class="popover-item">
                  <label>{{ $t('connections.received') }}:</label>
                  <span>{{ messagesCount.received }}</span>
                </div>
                <div class="popover-item">
                  <label>{{ $t('connections.published') }}:</label>
                  <span>{{ messagesCount.publish }}</span>
                </div>
                <el-badge slot="reference" :value="messagesCount.count" class="connection-message-count" type="primary">
                </el-badge>
              </el-popover>
            </transition>
            <ResponseInformation :key="curConnectionId" :response-information="responseInformation" />
          </div>
          <div class="connection-tail">
            <transition name="el-fade-in">
              <template v-if="!showClientInfo && clientConnected">
                <el-tooltip
                  v-if="sendTimeId"
                  placement="bottom"
                  :effect="theme !== 'light' ? 'light' : 'dark'"
                  :open-delay="500"
                  :content="$t('connections.clearIntervalBtn')"
                >
                  <a class="stop-interval-btn" href="javascript:;" @click="stopTimedSend">
                    <i class="iconfont icon-stop-timing"></i>
                  </a>
                </el-tooltip>
                <el-tooltip
                  v-else
                  placement="bottom"
                  :effect="theme !== 'light' ? 'light' : 'dark'"
                  :open-delay="500"
                  :content="$t('connections.disconnectedBtn')"
                >
                  <a class="disconnect-btn" href="javascript:;" @click="disconnect">
                    <i v-if="!disconnectLoding" class="el-icon-switch-button"></i>
                    <i v-else class="el-icon-loading"></i>
                  </a>
                </el-tooltip>
              </template>
              <el-tooltip
                v-if="!showClientInfo && !clientConnected"
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="$t('connections.connectBtn')"
              >
                <a class="connect-btn" href="javascript:;" @click="connect">
                  <i v-if="!connectLoading" class="el-icon-caret-right"></i>
                  <i v-else class="el-icon-loading"></i>
                </a>
              </el-tooltip>
            </transition>
            <el-tooltip
              v-if="scriptOption !== null"
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('script.removeScript')"
            >
              <a class="remove-script-btn" href="javascript:;" @click="removeScript">
                <i class="iconfont icon-stop-script"></i>
              </a>
            </el-tooltip>
            <template v-if="!isNewWindow">
              <el-tooltip
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="$t('common.config')"
              >
                <a
                  :class="['edit-btn', { disabled: clientConnected || connectLoading }]"
                  href="javascript:;"
                  @click="handleEdit($route.params.id)"
                >
                  <i class="iconfont icon-edit"></i>
                </a>
              </el-tooltip>
              <el-tooltip
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="$t('connections.clearHistory')"
              >
                <a class="clear-history-btn" href="javascript:;" @click="handleMsgClear">
                  <i class="iconfont icon-clear-history"></i>
                </a>
              </el-tooltip>
              <el-dropdown class="connection-oper" trigger="click" @command="handleCommand">
                <a href="javascript:;" class="row-action-trigger">
                  <i class="iconfont icon-more"></i>
                </a>
                <el-dropdown-menu class="connection-oper-item" slot="dropdown">
                  <el-dropdown-item command="searchContent">
                    <i class="iconfont icon-search"></i>{{ $t('connections.searchContent') }}
                  </el-dropdown-item>
                  <el-dropdown-item
                    command="useScript"
                    :disabled="!clientConnected || batchPublishing"
                    :title="batchPublishing ? $t('connections.batchProcessingDisabled') : ''"
                  >
                    <i class="iconfont icon-use-script"></i>{{ $t('script.useScript') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="newWindow">
                    <i class="iconfont icon-new-window"></i>{{ $t('common.newWindow') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="exportData">
                    <i class="iconfont icon-export-data"></i>{{ $t('connections.exportData') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="exportConnectionPackage">
                    <i class="iconfont icon-export-data"></i>{{ $t('connections.exportConnectionPackage') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="importData">
                    <i class="iconfont icon-import-data"></i>{{ $t('connections.importData') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="syncToTopicTree">
                    <i class="iconfont icon-tree-view"></i>{{ $t('connections.syncToTopicTree') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="trafficMonitor" :disabled="!clientConnected">
                    <i class="iconfont icon-bytes-statistics"></i>{{ $t('viewer.trafficMonitor') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="disconnect" :disabled="!clientConnected">
                    <i class="el-icon-switch-button"></i>{{ $t('connections.disconnect') }}
                  </el-dropdown-item>
                  <el-dropdown-item class="delete-item" command="deleteConnect" divided>
                    <i class="iconfont icon-delete"></i>{{ $t('connections.deleteConnect') }}
                  </el-dropdown-item>
                </el-dropdown-menu>
              </el-dropdown>
            </template>
          </div>
        </div>
        <el-collapse-transition>
          <ConnectionInfo
            v-show="showClientInfo"
            class="connection-info"
            :connection="record"
            :titleName="titleName"
            :client-connected="clientConnected"
            :batch-negotiation="batchNegotiation"
            :maximum-packet-size="brokerMaximumPacketSize"
            :btn-loading="connectLoading"
            @handleConnect="connect"
            @handleDisconnect="disconnect"
            @handleCancel="cancel"
          />
        </el-collapse-transition>
      </div>
      <transition name="el-zoom-in-top">
        <div v-show="searchVisible" class="connections-search">
          <el-input
            id="searchTopic"
            v-model="searchDraft.topic"
            size="small"
            :placeholder="$t('connections.inputTopic')"
            @keyup.enter.native="searchContent"
            @keyup.esc.native="handleSearchClose"
          >
          </el-input>
          <el-input
            v-model="searchDraft.payload"
            size="small"
            :placeholder="$t('connections.inputMsgContent')"
            @keyup.enter.native="searchContent"
            @keyup.esc.native="handleSearchClose"
            class="content-search"
          >
          </el-input>
          <a href="javascript:;" class="search-btn" @click="searchContent">
            <i v-if="!searchLoading" class="iconfont icon-search"></i>
            <i v-else class="el-icon-loading"></i>
          </a>
          <a href="javascript:;" class="close-search" @click="handleSearchClose">
            <i class="el-icon-circle-close"></i>
          </a>
        </div>
      </transition>
    </div>
    <div
      class="connections-detail-main"
      :style="{
        paddingTop: msgTopValue,
        paddingBottom: `${msgBottom}px`,
        marginLeft: detailLeftValue,
      }"
    >
      <div class="connections-body">
        <div ref="filterBar" class="filter-bar" :style="{ top: bodyTopValue, left: detailLeftValue }">
          <div class="message-type">
            <div class="message-type-left">
              <el-select
                class="received-type-select"
                size="mini"
                v-model="receivedMsgType"
                @change="handleReceivedMsgTypeChange"
              >
                <el-option-group :label="$t('connections.receivedPayloadDecodedBy')">
                  <el-option
                    v-for="type in ['Plaintext', 'JSON', 'Base64', 'Hex', 'CBOR', 'MsgPack']"
                    :key="type"
                    :value="type"
                  >
                  </el-option>
                </el-option-group>
              </el-select>
              <el-tooltip
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="$t('connections.autoScrollTip')"
              >
                <div class="auto-scroll-control">
                  <span class="auto-scroll-label" @click="toggleAutoScroll">{{ $t('connections.autoScroll') }}</span>
                  <el-switch
                    v-model="autoScroll"
                    class="auto-scroll-switch"
                    active-color="var(--color-action-green)"
                    inactive-color="#A2A9B0"
                    @change="handleAutoScrollChange"
                  />
                </div>
              </el-tooltip>
            </div>
            <div v-if="activeTopic" class="topic-filter">
              <el-tooltip
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="`${$t('connections.topicFilter')}: ${activeTopic}`"
              >
                <span class="topic-filter-chip">
                  <svg class="topic-filter-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M2 3h12l-4.5 5.5V13l-3 1.5v-6z" />
                  </svg>
                  <span class="topic-filter-dot" :style="{ background: topicFilterColor }"></span>
                  <span class="topic-filter-value ellipsis">{{ activeTopic }}</span>
                  <button
                    type="button"
                    class="clear-topic-filter"
                    :aria-label="$t('connections.clearTopicFilter')"
                    @click="clearTopicFilter"
                  >
                    <i class="el-icon-close"></i>
                  </button>
                </span>
              </el-tooltip>
            </div>
            <MsgTypeTabs v-model="msgType" @change="handleMsgTypeChanged" />
          </div>
        </div>
        <SubscriptionsList
          v-if="$route.params.id"
          ref="subList"
          :connectionId="$route.params.id"
          :record="record"
          :activeTopic="activeTopic"
          :top="bodyTopValue"
          @onClickTopic="handleTopicClick"
          @onSubError="handleSubTopicError"
        />
        <MessageList
          ref="msgList"
          :key="$route.params.id"
          :subscriptions="record.subscriptions"
          :messages="recordMsgs.list"
          :height="messageListHeight"
          :marginTop="messageListMarginTop"
          :searchParams="searchParams"
          @showContextMenu="handleContextMenu"
          @loadMoreMsg="loadMoreMessages"
          @hideNewMsgsTip="hideNewMsgsTip"
        />
        <MsgTip :count="newMsgsCount" @loadNewMsg="loadNewMsg" />
        <contextmenu :visible.sync="showContextmenu" v-bind="contextmenuConfig">
          <a href="javascript:;" class="context-menu__item" @click="handleCopyPayload">
            <i class="iconfont icon-copy"></i>{{ $t('common.copyTarget', { target: 'Payload' }) }}
          </a>
          <a href="javascript:;" class="context-menu__item" @click="handleCopyTopic">
            <i class="iconfont icon-copy"></i>{{ $t('common.copyTarget', { target: 'Topic' }) }}
          </a>
          <a href="javascript:;" class="context-menu__item danger" @click="handleDeleteMessage">
            <i class="iconfont icon-delete"></i>{{ $t('common.delete') }}
          </a>
        </contextmenu>
      </div>

      <div ref="connectionFooter" class="connections-footer" :style="{ marginLeft: detailLeftValue }">
        <ResizeHeight v-model="inputHeight" />
        <MsgPublish
          :mqtt5PropsEnable="record.mqttVersion === '5.0'"
          :mqtt-version="record.mqttVersion"
          :batch-processing-active="batchProcessingActive"
          :maximum-packet-size="brokerMaximumPacketSize"
          @batchChange="batchPublishing = $event"
          ref="msgPublish"
          :editor-height="inputHeight - 75"
          :style="{ height: `${inputHeight}px` }"
          :disabled="sendTimeId !== null"
          :clientConnected="clientConnected"
          :sendTimeId="sendTimeId"
          @handleSend="throttleSendMessage"
          @handleSendTimedMessage="handleCommand('timedMessage')"
        />
      </div>
    </div>
    <ExportData :visible.sync="showExportData" :connection="record" />
    <ImportData :visible.sync="showImportData" />
    <ConnectionTransferDialog
      :visible.sync="showConnectionExportDialog"
      mode="export"
      :preselect-connection-id="record.id"
    />
    <TimedMessage ref="timedMessage" :visible.sync="showTimedMessage" @setTimerSuccess="setTimerSuccess" />
    <UseScript ref="useScript" :visible.sync="showUseScript" @setScript="handleSetScript" />
    <SyncTopicTreeDialog
      :visible.sync="showSyncTopicTreeDialog"
      :auto-sync="true"
      :sync-connection-id="curConnectionId"
      @success="handleSyncTopicTreeSuccess"
    />
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter, Action } from 'vuex-class'
import { ipcRenderer } from 'electron'
import { MqttClient, IConnackPacket, IPublishPacket, IClientPublishOptions, IDisconnectPacket, Packet } from 'mqtt'
import once from 'lodash/once'
import pick from 'lodash/pick'
import throttle from 'lodash/throttle'
import { Subject, Subscription, fromEvent, merge, timer } from 'rxjs'
import { Logger } from 'log4js'
import { bufferTime, bufferWhen, map, filter, takeUntil, share, distinctUntilChanged } from 'rxjs/operators'

import time from '@/utils/time'
import matchMultipleSearch from '@/utils/matchMultipleSearch'
import { matchTopicMethod } from '@/utils/topicMatch'
import { createClient, ignoreQoS0Message } from '@/utils/mqttUtils'
import { onWebSocketRefused } from '@/utils/webSocketErrors'
import { setPublishMQTT5Properties } from '@/utils/mqtt5Properties'
import { bindMessagePipeline, tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'
import {
  ClientLifecycleHost,
  ClientLifecycleMeta,
  ClientLifecycleTarget,
  DISCONNECT_TIMEOUT,
  attachClientLifecycle,
  destroyClientTransport,
  forceCloseClient,
  getClientLifecycle,
  isClientPendingOrReconnecting,
  isCurrentViewClient,
  markClientClosed,
  tearDownClientListeners,
} from '@/utils/connectionLifecycle'
import { decodePayloadByType, encodePayloadByType } from '@/utils/payloadEncoder'
import { createMessageScroll } from '@/utils/messageScroll'
import { decodeBatch, encodeBatchPayload, validateBatchSelection } from '@/utils/batchPublishing'
import {
  batchHexPreview,
  storeBatchItems,
  prepareBatchPublish,
  formatBatchPublishError,
  BatchInput,
  inspectBatchLines,
  BATCH_SUMMARY_ITEMS,
  getBatchNegotiationStatus,
} from '@/utils/batchPayload'
import type { BatchStorageMode } from '@/utils/data'

import MessageList from '@/components/MessageList.vue'
import MsgPublish from '@/components/MsgPublish.vue'
import SubscriptionsList from '@/components/SubscriptionsList.vue'
import { connectionBridge, connectionErrorSummary, ConnectionView } from '@/utils/ai/agent/connectionBridge'
import ResizeHeight from '@/components/ResizeHeight.vue'
import ConnectionInfo from './ConnectionInfo.vue'
import ResponseInformation from './ResponseInformation.vue'
import Contextmenu from '@/components/Contextmenu.vue'
import ExportData from '@/components/ExportData.vue'
import ImportData from '@/components/ImportData.vue'
import ConnectionTransferDialog from '@/components/ConnectionTransferDialog.vue'
import TimedMessage from '@/components/TimedMessage.vue'
import UseScript from '@/components/UseScript.vue'
import MsgTypeTabs from '@/components/MsgTypeTabs.vue'
import MsgTip from '@/components/MsgTip.vue'

import sandbox from '@/utils/sandbox'
import { hasMessagePayloadID, hasMessageHeaderID, compareMessageOrder } from '@/utils/historyRecordUtils'
import useServices from '@/database/useServices'
import { getOrderedMessageId, getSubscriptionId } from '@/utils/idGenerator'
import getContextmenuPosition from '@/utils/getContextmenuPosition'
import { deserializeBufferToProtobuf, printObjectAsString, serializeProtobufToBuffer } from '@/utils/protobuf'
import { LeftValues, BodyTopValues, MsgTopValues, DetailLeftValues } from '@/utils/styles'
import getErrorReason from '@/utils/mqttErrorReason'
import { isLargeData } from '@/utils/data'
import { gunzipIfCompressed } from '@/utils/gzip'
import { serializeAvroToBuffer, deserializeBufferToAvro } from '@/utils/avro'
import { globalEventBus } from '@/utils/globalEventBus'
import { AGENT_DATA_CHANGED, AgentDataChangedPayload } from '@/utils/ai/agent/agentEvents'
import SyncTopicTreeDialog from '@/widgets/SyncTopicTreeDialog.vue'
import ConnectionSelect from '@/components/ConnectionSelect.vue'
import {
  MAX_MESSAGES_COUNT,
  SCROLL_BOTTOM_THRESHOLD,
  SCROLL_HEIGHT_COMPENSATION,
  MESSAGE_RATE_THRESHOLD,
  LOW_GRAPHICS_MESSAGE_RATE_THRESHOLD,
  MESSAGES_BUFFER_TIME,
  mqttVersionDict,
} from '@/utils/constant'

// A client can outlive the connection page and still have a receive batch being saved.
const receiveWrites = new WeakMap<Partial<MqttClient>, { flush: Subject<void>; pending: Set<Promise<void>> }>()

/** Merge window for background unread counters (see renderMessage). */
const UNREAD_FLUSH_INTERVAL = 250

/** Truncate payloads for debug logs: native JSON.stringify plus a 200-char preview. */
const summarizePayload = (payload: string): string => {
  const quoted = JSON.stringify(payload)
  return quoted.length <= 200 ? quoted : `${quoted.slice(0, 200)}…(${payload.length} bytes)`
}

/** Keep handshake diagnostics without logging credentials, authentication data or the will payload. */
const packetForLog = (packet: Packet) =>
  ['connect', 'connack', 'auth', 'disconnect'].includes(packet.cmd)
    ? pick(packet, ['cmd', 'protocolVersion', 'clean', 'keepalive', 'sessionPresent', 'returnCode', 'reasonCode'])
    : packet

type CommandType =
  | 'searchContent'
  | 'disconnect'
  | 'deleteConnect'
  | 'exportData'
  | 'exportConnectionPackage'
  | 'importData'
  | 'timedMessage'
  | 'syncToTopicTree'
  | 'trafficMonitor'
  | 'useScript'
  | 'newWindow'

@Component({
  components: {
    ConnectionInfo,
    ResponseInformation,
    MsgPublish,
    SubscriptionsList,
    ResizeHeight,
    Contextmenu,
    ExportData,
    ImportData,
    ConnectionTransferDialog,
    TimedMessage,
    MessageList,
    UseScript,
    MsgTypeTabs,
    MsgTip,
    SyncTopicTreeDialog,
    ConnectionSelect,
  },
})
export default class ConnectionsDetail extends Vue {
  @Prop({ required: true }) public record!: ConnectionModel

  @Action('CHANGE_ACTIVE_CONNECTION') private changeActiveConnection!: (payload: Client) => void
  @Action('REMOVE_ACTIVE_CONNECTION') private removeActiveConnection!: (payload: { readonly id: string }) => void
  @Action('SHOW_CLIENT_INFO') private changeShowClientInfo!: (payload: ClientInfo) => void
  @Action('UNREAD_MESSAGE_COUNT_INCREMENT') private unreadMessageIncrement!: (payload: UnreadMessage) => void
  @Action('SET_SCRIPT') private setScript!: (payload: { currentScript: ScriptState | null }) => void
  @Action('TOGGLE_SHOW_CONNECTION_LIST') private toggleShowConnectionList!: (payload: {
    showConnectionList: boolean
  }) => void

  @Getter('activeConnection') private activeConnection!: ActiveConnection
  @Getter('maxReconnectTimes') private maxReconnectTimes!: number
  @Getter('currentTheme') private theme!: Theme
  @Getter('showClientInfo') private clientInfoVisibles!: { [id: string]: boolean }
  @Getter('currentScript') private scriptOption!: ScriptState | null
  @Getter('showConnectionList') private showConnectionList!: boolean
  @Getter('maxPayloadDisplaySize') private maxPayloadDisplaySize!: number
  @Getter('lowGraphicsMode') private lowGraphicsMode!: boolean
  @Getter('decompressGzip') private decompressGzip!: boolean
  @Getter('batchPublishEnabled') private batchPublishEnabled!: boolean
  @Getter('batchMaxItems') private batchMaxItems!: number
  @Getter('batchMaxBytes') private batchMaxBytes!: number
  @Getter('batchStorageMode') private batchStorageMode!: BatchStorageMode

  private batchPublishing = false
  private messageErrorToastAt = new Map<string, number>()

  get batchProcessingActive(): boolean {
    return Boolean(
      this.scriptOption &&
        ['all', 'publish'].includes(this.scriptOption.apply) &&
        (this.scriptOption.function || this.scriptOption.schema),
    )
  }

  /**
   * Notice: when we jump order by `other page` -> `creation page` -> `connection page`,
   * MsgPublish/editor twice which is not we expected, it should be init only once.
   * `other page` -> `creation page` the MsgPublish/editor will init, `creation page` -> `connection page` init editor again.
   * So when route jump order by `other page` -> `creation page`, we need to operate editor creation and destroy manually by listening on route.
   * relative PR: https://github.com/emqx/MQTTX/pull/518 https://github.com/emqx/MQTTX/pull/446
   */
  @Watch('$route.path', { immediate: true })
  private handleIdChanged(to: string, from: string) {
    // Stop reconnection attempts if the page changes, as reconnection only works on the current connection page
    this.forceStopToReconnect()
    // When route jump order by `other page` -> `creation page`
    if (!from && to && to === '/recent_connections/0') {
      // Destroy the MsgPublish/editor
      setTimeout(() => {
        const msgPublishRef: MsgPublish = this.$refs.msgPublish as MsgPublish
        msgPublishRef.editorDestory()
      }, 100)
    }
  }

  private showClientInfo = true
  private showExportData = false
  private showImportData = false
  private showConnectionExportDialog = false
  private showTimedMessage = false
  private showUseScript = false
  private showTitleTooltip = false
  private showSyncTopicTreeDialog = false

  private connectLoading = false
  private isPageDestroyed = false
  private connectionView: ConnectionView | null = null
  private disconnectLoding = false
  private disconnectTimer: number | null = null
  /** A graceful disconnect that takes longer than this is treated as a dead link (see disconnect). */
  private disconnectTimeout = DISCONNECT_TIMEOUT
  private searchVisible = false
  private searchLoading = false

  private sendFrequency: number | undefined = undefined
  private sendTimeId: number | null = null
  private sendTimedMessageCount = 0
  private receivedMsgType: PayloadType = this.getReceivedMsgType()
  private msgType: MessageType = 'all'

  private clientReference = Object.freeze({ client: { connected: false, options: {} } as Partial<MqttClient> })

  get client(): Partial<MqttClient> {
    return this.clientReference.client
  }

  set client(client: Partial<MqttClient>) {
    this.clientReference = Object.freeze({ client })
  }

  get clientConnected(): boolean {
    return this.activeConnection[this.curConnectionId]?.connected === true
  }
  private recordMsgs: MessagePaginationModel = {
    total: 0,
    publishedTotal: 0,
    receivedTotal: 0,
    limit: 20,
    page: 1,
    list: [],
  }
  private moreMsgBefore = true
  private moreMsgAfter = true
  private newMsgsCount = 0
  private searchParams = {
    topic: '',
    payload: '',
  }
  // Typing only updates the draft; `searchParams` (consumed by MessageList and
  // the live filter) is replaced as a new object only on submit or clear.
  private searchDraft = {
    topic: '',
    payload: '',
  }

  private reTryConnectTimes = 0
  private inputHeight = 180
  private msgBottom = 166
  private messageListHeight = 284
  private messageListMarginTop = 19

  private activeTopic = ''
  private messageQueryVersion = 0
  private countersConnectionId = ''
  private connectionTopbarHeight = 0
  private topbarResizeObserver: ResizeObserver | null = null
  private showContextmenu = false
  private selectedMessage: MessageModel | null = null
  private contextmenuConfig: ContextmenuModel = {
    top: 0,
    left: 0,
  }

  get titleName() {
    return this.record.name
  }

  get responseInformation(): string {
    const connection = this.activeConnection[this.curConnectionId]
    if (connection?.connected === false || !this.client.connected || this.record.mqttVersion !== '5.0') return ''
    return connection?.responseInformation || ''
  }

  get brokerMaximumPacketSize() {
    const connection = this.activeConnection[this.curConnectionId]
    return connection?.connected !== false && this.client.connected ? connection?.maximumPacketSize : undefined
  }

  get batchNegotiation(): string {
    const connection = this.activeConnection[this.curConnectionId]
    return getBatchNegotiationStatus(this.record.mqttVersion, connection?.batchRequested, connection?.batchSelected)
  }

  get bodyTopValue(): string {
    if (this.connectionTopbarHeight) return `${this.connectionTopbarHeight}px`
    return this.showClientInfo ? BodyTopValues.Open : BodyTopValues.Close
  }

  get msgTopValue(): string {
    if (this.connectionTopbarHeight) return `${this.connectionTopbarHeight + 32}px`
    return this.showClientInfo ? MsgTopValues.Open : MsgTopValues.Close
  }

  // Only the dot carries the subscription color: a fully tinted chip in red/orange reads as an error.
  get topicFilterColor(): string {
    return this.record.subscriptions.find((sub) => sub.topic === this.activeTopic)?.color ?? ''
  }

  get leftValue(): string {
    return this.showConnectionList ? LeftValues.Show : LeftValues.Hide
  }

  get detailLeftValue(): string {
    return this.showConnectionList ? DetailLeftValues.Show : DetailLeftValues.Hide
  }

  get isNewWindow(): boolean {
    return this.$route.name === 'newWindow'
  }

  get messagesCount(): {
    count: number
    received: number
    publish: number
  } {
    const count = this.recordMsgs.total
    const received = this.recordMsgs.receivedTotal
    const publish = this.recordMsgs.publishedTotal
    return {
      count,
      received,
      publish,
    }
  }

  get subListRef(): SubscriptionsList {
    return this.$refs.subList as SubscriptionsList
  }

  get curConnectionId(): string {
    return this.$route.params.id
  }

  @Watch('$route.params.id')
  private resetTopicFilter() {
    this.activeTopic = ''
    this.messageQueryVersion += 1
  }

  @Watch('record.subscriptions')
  private handleSubscriptionsChanged() {
    if (this.activeTopic && !this.record.subscriptions.some((sub) => sub.topic === this.activeTopic && !sub.disabled)) {
      this.clearTopicFilter()
    }
  }

  @Watch('record')
  private async handleRecordChanged() {
    this.getConnectionValue(this.curConnectionId)
    this.loadMessages()
  }

  @Watch('inputHeight')
  private handleInputHeight(val: number) {
    const oldInputHeight = 155
    const oldMsgBottom = 160
    const offset = val - oldInputHeight
    this.msgBottom = oldMsgBottom + offset
    this.$nextTick(() => this.setMessageListHeight())
  }

  @Watch('titleName')
  private async checkTitleOverflow() {
    await this.$nextTick()
    const titleElement = this.$refs.title as HTMLElement
    if (titleElement?.scrollWidth > 200) {
      this.showTitleTooltip = true
    } else {
      this.showTitleTooltip = false
    }
  }

  private checkScriptOption(optionName: 'function' | 'schema', optionMethod: 'received' | 'publish') {
    const applyOption: any = this.scriptOption?.apply
    const optionNameExists = Boolean(this.scriptOption?.[optionName]?.name)

    return this.scriptOption && ['all', optionMethod].includes(applyOption) && optionNameExists
  }

  // Connect
  public async connect(): Promise<boolean | void> {
    if (this.client.connected || this.connectLoading) {
      return false
    }
    this.connectLoading = true
    // new client
    try {
      const { id, name, host, protocol, port, path, clientId, mqttVersion, reconnect } = this.record
      if (this.client && !this.client.connected) {
        forceCloseClient(this.client)
      }
      const existingActive = id ? this.activeConnection?.[id]?.client : undefined
      if (existingActive && existingActive !== this.client && !existingActive.connected) {
        forceCloseClient(existingActive)
      }
      const { curConnectClient } = await createClient(this.record)
      if (this.isPageDestroyed || (id && this.curConnectionId && this.curConnectionId !== id)) {
        forceCloseClient(curConnectClient)
        this.connectLoading = false
        return false
      }
      this.reTryConnectTimes = 0
      this.client = curConnectClient
      if (id) {
        const meta: ClientLifecycleMeta = {
          id,
          name,
          host,
          clientId,
          mqttVersion,
          protocol,
          port,
          path,
          reconnect: Boolean(reconnect),
        }
        attachClientLifecycle(curConnectClient, meta, this as unknown as ClientLifecycleHost)
        this.$log.info(`Assigned ID ${id} to MQTTX client`)
        onWebSocketRefused(curConnectClient, (reason) => this.onWebSocketRefused(reason))
        this.onMessageArrived(curConnectClient as MqttClient, id)
      }

      const protocolLogMap: ProtocolMap = {
        mqtt: 'MQTT/TCP connection',
        mqtts: 'MQTT/SSL connection',
        ws: 'MQTT/WS connection',
        wss: 'MQTT/WSS connection',
      }
      const curOptionsProtocol: Protocol = (curConnectClient as MqttClient).options.protocol as Protocol
      this.$log.info(`Client ${name} connected using ${protocolLogMap[curOptionsProtocol]} at ${host}:${port}`)
    } catch (error) {
      const err = error as Error
      this.connectLoading = false
      this.notifyMsgWithAgent(err.toString(), { prompt: connectionErrorSummary(err) })
    }
  }

  // Delete connection
  public removeConnection(currentConnection?: ConnectionModel) {
    const target = currentConnection ?? this.record
    const confirmDelete: string = this.$t('common.confirmDelete', { name: target.name }) as string
    this.$confirm(confirmDelete, this.$tc('common.warning'), {
      type: 'warning',
    })
      .then(async () => {
        await this.deleteConnection(target)
      })
      .catch((error) => {
        this.$log.error(error.toString())
      })
  }

  // Delete a connection without asking for confirmation, used by the agent
  public async deleteConnection(connection: ConnectionModel): Promise<void> {
    const { id } = connection
    if (!id) return
    const client = this.activeConnection[id]?.client
    const currentClient = this.curConnectionId === id ? this.client : undefined
    const { connectionService, topicNodeService } = useServices()
    const res = await Promise.all([topicNodeService.deleteTopicNodesForConnection(id), connectionService.delete(id)])
    const [, deleted] = res
    if (deleted) {
      // The client is gone from the app, so stop it and tear down its listeners and message pipeline
      const stopClient = (target?: Partial<MqttClient>) => {
        if (!target) return
        if (!forceCloseClient(target)) {
          tearDownMessagePipeline(target)
          tearDownClientListeners(target)
        }
      }
      stopClient(client)
      if (currentClient && currentClient !== client) {
        stopClient(currentClient)
      }
      if (this.curConnectionId === id) {
        this.client = { connected: false, options: {} }
        this.connectLoading = false
        this.reTryConnectTimes = 0
      }
      this.$emit('delete')
      this.$message.success(this.$tc('common.deleteSuccess'))
      if (deleted.id) {
        this.removeActiveConnection({ id: deleted.id })
        this.$log.info(
          `Successfully removed MQTTX connection ${deleted.name}@${deleted.host} with clientID ${deleted.clientId}`,
        )
      }
    }
  }

  // Clean interval
  public stopTimedSend() {
    const timedMessageRef: TimedMessage = this.$refs.timedMessage as TimedMessage
    timedMessageRef['record'] = {
      sendFrequency: undefined,
    }
    this.sendFrequency = undefined
    this.sendTimedMessageCount = 0
    if (this.sendTimeId) {
      clearInterval(this.sendTimeId)
      this.sendTimeId = null
      this.$message.success(this.$tc('connections.stopTimedMessage'))
      this.$log.info(`Timed messages sending stopped for ${this.record.name}@${this.record.host}`)
    }
  }

  // Set messages list height
  public setMessageListHeight() {
    // Coalesced per animation frame: ResizeObserver and window resize can both
    // fire many times per second, each reading layout synchronously.
    if (this.setMessageListHeightFrame !== null) return
    this.setMessageListHeightFrame = window.requestAnimationFrame(() => {
      this.setMessageListHeightFrame = null
      this.applyMessageListHeight()
    })
  }

  private setMessageListHeightFrame: number | null = null

  private applyMessageListHeight() {
    const connectionFooter: HTMLElement = this.$refs.connectionFooter as HTMLElement
    const connectionTopbar: HTMLElement = this.$refs.connectionTopbar as HTMLElement
    const filterBar: HTMLElement = this.$refs.filterBar as HTMLElement
    this.connectionTopbarHeight = connectionTopbar.offsetHeight
    const filterBarOffsetHeight = filterBar.offsetHeight

    this.messageListMarginTop = filterBarOffsetHeight > 56 ? filterBarOffsetHeight - 37 : 19
    try {
      this.messageListHeight =
        document.body.offsetHeight -
        connectionTopbar.offsetHeight -
        connectionFooter.offsetHeight -
        filterBarOffsetHeight -
        8
    } catch (error) {
      // ignore(error)
    }
  }

  // Show context menu
  private handleContextMenu(msgItemInfo: IArguments, message: MessageModel) {
    const [, event] = msgItemInfo
    if (!this.showContextmenu) {
      const { x, y } = getContextmenuPosition(event as MouseEvent, 120, 112)
      this.contextmenuConfig.left = x
      this.contextmenuConfig.top = y
      this.showContextmenu = true
      this.selectedMessage = message
    } else {
      this.showContextmenu = false
    }
  }

  private copyText(text?: string, target?: string) {
    if (!text || !target) {
      return
    }
    this.$copyText(text)
      .then(() => {
        this.$message.success(this.$t('common.copyTargetSuccess', { target }) as string)
      })
      .catch(() => {
        this.$message.error(this.$t('common.copyTargetFailed', { target }) as string)
      })
      .finally(() => {
        this.showContextmenu = false
      })
  }

  private handleCopyPayload() {
    this.copyText(this.selectedMessage?.payload, 'Payload')
  }

  private handleCopyTopic() {
    this.copyText(this.selectedMessage?.topic, 'Topic')
  }

  // Delete message
  private async handleDeleteMessage() {
    let id = ''
    let isOut = false
    if (this.selectedMessage && this.selectedMessage.id) {
      id = this.selectedMessage.id.toString()
      isOut = this.selectedMessage.out
    }
    const { messageService } = useServices()
    let res: MessageModel | undefined
    if (isOut) {
      res = await messageService.delete(id)
    } else {
      const { topicNodeService } = useServices()
      const [_res, _] = await Promise.all([messageService.delete(id), topicNodeService.updateTopicNodeByMessageId(id)])
      res = _res
    }
    if (res) {
      this.showContextmenu = false
      this.$message.success(this.$tc('common.deleteSuccess'))
      // Local update only: reloading the whole sidebar tree and message list
      // for one deleted row made the context-menu action visibly janky.
      this.recordMsgs.list = this.recordMsgs.list.filter((msg) => msg.id !== id)
      this.recordMsgs.total = Math.max(0, this.recordMsgs.total - 1)
      if (isOut) {
        this.recordMsgs.publishedTotal = Math.max(0, this.recordMsgs.publishedTotal - 1)
      } else {
        this.recordMsgs.receivedTotal = Math.max(0, this.recordMsgs.receivedTotal - 1)
      }
      this.$log.info(
        `Successfully deleted message (id: ${id}) from ${this.record.name} with ClientID ${this.record.clientId}`,
      )
    } else {
      this.showContextmenu = false
      this.$message.error(this.$tc('common.deletefailed'))
      this.$log.info('Message deletion failed')
    }
  }

  // Get current connection
  private getConnectionValue(id: string) {
    const currentActiveConnection = this.activeConnection[id]
    const $clientInfoVisible: boolean | undefined = this.clientInfoVisibles[id]
    if ($clientInfoVisible === undefined) {
      this.showClientInfo = true
    } else {
      this.showClientInfo = $clientInfoVisible
    }
    if (currentActiveConnection) {
      const client = currentActiveConnection.client
      // Rebinding tears down the previous page's pipeline (resetting its buffer
      // state); only rebind when this page actually holds a different client.
      // `bindMessagePipeline` inside onMessageArrived keeps the one-listener rule.
      if (client !== this.client) {
        this.client = client
        this.setClientsMessageListener()
      }
      this.connectLoading = isClientPendingOrReconnecting(client)
      this.reTryConnectTimes = getClientLifecycle(client)?.retryTimes ?? 0
    } else {
      this.client = { connected: false, options: {} }
      this.connectLoading = false
      this.reTryConnectTimes = 0
    }
  }

  // Collapse top client info
  private handleCollapse(id: string) {
    this.showClientInfo = !this.showClientInfo
    this.changeShowClientInfo({
      id,
      showClientInfo: this.showClientInfo,
    })
  }

  // New window
  private handleNewWindow() {
    ipcRenderer.send('newWindow', this.curConnectionId)
  }

  // Dropdown command
  private async handleCommand(command: CommandType) {
    switch (command) {
      case 'disconnect':
        this.disconnect()
        break
      case 'deleteConnect':
        this.removeConnection()
        break
      case 'searchContent':
        this.handleSearchOpen()
        break
      case 'exportData':
        this.handleExportData()
        break
      case 'exportConnectionPackage':
        this.handleExportConnectionPackage()
        break
      case 'importData':
        this.handleImportData()
        break
      case 'timedMessage':
        this.handleTimedMessage()
        break
      case 'syncToTopicTree':
        this.showSyncTopicTreeDialog = true
        break
      case 'trafficMonitor':
        this.handleSubSystemTopic()
        break
      case 'useScript':
        this.handleUseScript()
        break
      case 'newWindow':
        this.handleNewWindow()
        break
      default:
        break
    }
  }

  private handleSyncTopicTreeSuccess() {
    setTimeout(() => {
      this.$router.push({
        name: 'TopicTree',
      })
    }, 1000)
  }

  // Route to edit page
  private handleEdit(id: string): boolean | void {
    if (this.client.connected || this.connectLoading) {
      return false
    }
    this.$router.push({
      path: `/recent_connections/${id}`,
      query: { oper: 'edit' },
    })
  }

  private hideNewMsgsTip() {
    if (this.autoScroll === false) return
    if (!this.moreMsgAfter && this.newMsgsCount > 0) {
      this.loadMessages()
    }
  }

  // Return messages
  private async getMessages(limit = 20) {
    this.newMsgsCount = 0
    const { messageService } = useServices()
    const version = ++this.messageQueryVersion
    this.moreMsgBefore = false
    this.moreMsgAfter = false
    // In-memory counters (maintained by renderMessage / resetMessages / delete)
    // are authoritative between full reloads, so refetching them on every
    // filter/tab/search switch would rescan the whole connection index.
    const live = this.recordMsgs
    const sameConnection = this.countersConnectionId === this.curConnectionId
    const countersKnown = sameConnection && Boolean(live) && (live.list?.length > 0 || live.total > 0)
    const messages = await messageService.get(this.curConnectionId, {
      limit,
      msgType: this.msgType,
      topic: this.activeTopic,
      searchParams: { ...this.searchParams },
      ...(countersKnown ? { includeCounts: false } : {}),
    })
    if (version !== this.messageQueryVersion) return
    this.countersConnectionId = this.curConnectionId
    // A skipped aggregate must not zero out the live counters.
    const { total, publishedTotal, receivedTotal } = countersKnown ? live : messages
    this.recordMsgs = {
      ...messages,
      total,
      publishedTotal,
      receivedTotal,
      list: messages.list.map((message) => Object.freeze({ ...message })),
    }
    this.moreMsgAfter = true
    // The total includes messages outside the current filter.
    this.moreMsgBefore = messages.list.length === limit && messages.total > limit
  }

  private async flushPendingReceiveWrites() {
    if (!this.client) return
    const writes = receiveWrites.get(this.client)
    writes?.flush.next()
    if (writes?.pending.size) {
      await Promise.all(writes.pending)
    }
  }

  // Load More Messages after and before
  private async loadMoreMessages(mode: 'before' | 'after' = 'before') {
    if (this.shouldSkipLoading(mode)) return
    if (this.recordMsgs.list.length === 0) {
      this.loadMessages()
      return
    }
    const msgListRef = this.getMsgListRef()
    try {
      this.setLoadingState(mode, msgListRef, true)
      const version = this.messageQueryVersion
      const current = this.recordMsgs.list
      const isStale = () =>
        version !== this.messageQueryVersion ||
        (mode === 'before' && (current !== this.recordMsgs.list || msgListRef.$el?.scrollTop > 0))

      // Flush buffered and in-flight rows so both history and forward paging see the latest cursor.
      await this.flushPendingReceiveWrites()
      if (isStale()) return
      const { curMsgId, list, moreMsg } = await this.fetchMoreMessages(mode, current)
      if (isStale()) return
      this.updatePaginationFlags(mode, moreMsg)
      if (mode === 'after' && moreMsg === false) {
        this.newMsgsCount = 0
      }
      if (list.length > 0) {
        this.updateRecordMsgList(list, mode, current.slice())
        this.scrollToMessage(curMsgId as string, mode)
      }
    } catch (error) {
      const err = error as Error
      this.$log.error(`Failed to load more messages: ${err.toString()} on scroll ${mode === 'before' ? 'up' : 'down'}`)
    } finally {
      this.setLoadingState(mode, msgListRef, false)
    }
  }
  private shouldSkipLoading(mode: 'before' | 'after'): boolean {
    return (mode === 'before' && !this.moreMsgBefore) || (mode === 'after' && !this.moreMsgAfter)
  }
  private setLoadingState(mode: 'before' | 'after', msgListRef: MessageList, isLoading: boolean): void {
    if (mode === 'before') {
      msgListRef.showBeforeLoadingIcon = isLoading
    } else {
      msgListRef.showAfterLoadingIcon = isLoading
    }
  }
  private async fetchMoreMessages(mode: 'before' | 'after', messages: MessageModel[]) {
    const { messageService } = useServices()
    const currentMsg = mode === 'before' ? messages[0] : messages[messages.length - 1]
    const { id, createAt } = currentMsg
    const { list, moreMsg } = await messageService.loadMore(this.curConnectionId, createAt, mode, {
      msgType: this.msgType,
      topic: this.activeTopic,
      searchParams: this.searchParams,
      cursorId: id,
    })
    return { curMsgId: id, list, moreMsg }
  }
  private updatePaginationFlags(mode: 'before' | 'after', moreMsg: 'before' | 'after' | false): void {
    moreMsg === 'before' && (this.moreMsgBefore = true)
    moreMsg === 'after' && (this.moreMsgAfter = true)
    moreMsg === false && mode === 'before' && (this.moreMsgBefore = false)
    moreMsg === false && mode === 'after' && (this.moreMsgAfter = false)
    mode === 'before' && (this.moreMsgAfter = true)
    mode === 'after' && (this.moreMsgBefore = true)
  }
  private updateRecordMsgList(
    newMessages: MessageModel[],
    mode: 'before' | 'after',
    currentMessages: MessageModel[],
  ): void {
    const displayMessages = newMessages.map((message) => Object.freeze({ ...message }))
    let updatedMessages = currentMessages
    if (mode === 'before') {
      updatedMessages.unshift(...displayMessages)
      updatedMessages = updatedMessages.slice(0, MAX_MESSAGES_COUNT)
    } else {
      updatedMessages.push(...displayMessages)
      updatedMessages = updatedMessages.slice(-MAX_MESSAGES_COUNT)
    }
    this.recordMsgs.list = updatedMessages
  }
  private async scrollToMessage(messageId: string, mode: 'before' | 'after'): Promise<void> {
    const timer = setTimeout(() => {
      this.$nextTick(() => {
        const msgIdBox = document.querySelector(`#${messageId}`)
        msgIdBox && msgIdBox.scrollIntoView({ behavior: 'auto', block: mode === 'before' ? 'start' : 'end' })
      })
      clearTimeout(timer)
    }, 50)
  }

  private async loadMessages(opts: { limit?: number; flush?: boolean } = {}) {
    const defaultOpts: { limit?: number; flush?: boolean } = { limit: 20, flush: false }
    const { limit, flush } = { ...defaultOpts, ...opts }
    if (flush) {
      await this.flushPendingReceiveWrites()
    }
    await this.getMessages(limit)
    this.scrollToBottom(true)
  }

  private loadNewMsg() {
    this.msgType = 'all'
    this.loadMessages({ flush: true })
  }

  private getReceivedMsgType(): PayloadType {
    const _receivedMsgType = localStorage.getItem('receivedMsgType')
    if (!_receivedMsgType) {
      return 'Plaintext'
    }
    return _receivedMsgType as PayloadType
  }

  private handleReceivedMsgTypeChange(receivedMsgType: PayloadType) {
    localStorage.setItem('receivedMsgType', receivedMsgType)
  }

  // Clear messages
  private async handleMsgClear() {
    try {
      await this.$confirm(
        this.$t('connections.confirmClearHistory', { name: this.record.name }) as string,
        this.$tc('common.warning'),
        { type: 'warning' },
      )
    } catch (error) {
      return
    }
    this.resetMessages()
    if (this.record.id) {
      const { messageService, topicNodeService } = useServices()
      await Promise.all([
        topicNodeService.deleteTopicNodesForConnection(this.record.id),
        messageService.cleanInConnection(this.record.id),
      ])
      this.$log.info(
        `History connection messages and topic tree nodes were cleaned for ${this.record.name}@${this.record.host}`,
      )
    }
  }

  // Message type changed
  private handleMsgTypeChanged(type: MessageType) {
    this.msgType = type
    this.loadMessages()
  }

  // Search messages
  private async searchContent() {
    this.searchLoading = true
    // Submitting publishes the draft as a new `searchParams` object reference,
    // which is the only trigger for re-querying and re-highlighting.
    this.searchParams = { ...this.searchDraft }
    await this.loadMessages()
    this.searchLoading = false
  }

  private clearTopicFilter() {
    this.activeTopic = ''
    this.loadMessages()
  }

  // Click topic item
  private handleTopicClick(sub: SubscriptionModel) {
    this.activeTopic = this.activeTopic === sub.topic ? '' : sub.topic
    this.loadMessages()
  }

  private handleSubTopicError(errMsg: string, info?: string) {
    this.notifyMsgWithAgent(errMsg, {
      prompt: info ? `${info}\n${errMsg}` : errMsg,
      callback: () => {
        this.subListRef.showDialog = false
      },
    })
  }

  private handleSearchOpen() {
    this.searchVisible = true
    // Reopening the bar keeps any previously submitted search in the inputs.
    this.searchDraft = { ...this.searchParams }
    const $el = document.getElementById('searchTopic')
    this.$nextTick(() => {
      if ($el) {
        $el.focus()
      }
    })
  }

  // Close search bar
  private handleSearchClose() {
    this.searchVisible = false
    this.searchDraft = {
      topic: '',
      payload: '',
    }
    this.searchParams = {
      topic: '',
      payload: '',
    }
    this.loadMessages()
  }

  // Cancel connect
  private cancel() {
    this.forceCloseTheConnection()
    this.$log.info(`Cancelled connection for MQTTX client named ${this.record.name}`)
  }

  // Disconnect
  public disconnect(): boolean | void {
    if (!this.client.connected || this.disconnectLoding) {
      return false
    }
    this.stopTimedSend()
    this.disconnectLoding = true
    const client = this.client
    // Captured: the user may switch to another connection before the socket closes
    const connectionId = this.curConnectionId
    let settled = false
    const finish = (timedOut: boolean) => {
      if (settled) return
      settled = true
      if (this.disconnectTimer !== null) {
        window.clearTimeout(this.disconnectTimer)
        this.disconnectTimer = null
      }
      // mqtt.js waits for a socket `close` that a dead link never delivers, and a second `end(true)`
      // is a no-op while it is disconnecting, so the transport has to be dropped here.
      if (timedOut && !client.disconnecting && client.end) {
        // Only when the graceful call never started: mqtt.js must know the user asked to end,
        // otherwise its close handler schedules an automatic reconnect.
        try {
          client.end(true)
        } catch (error) {
          this.$log.error(
            `Failed to force close ${this.record.name}@${this.record.host}: ${(error as Error).toString()}`,
          )
        }
      }
      client.reconnecting = false
      markClientClosed(client)
      destroyClientTransport(client)
      tearDownMessagePipeline(client)
      tearDownClientListeners(client)
      this.disconnectLoding = false
      if (this.client === client) {
        this.connectLoading = false
      }
      this.reTryConnectTimes = 0

      this.changeActiveConnection({
        id: connectionId,
        client,
        connected: false,
      })
      // The page can be gone (route change) by the time the socket closes: no UI work then
      const vm = this as unknown as { _isDestroyed?: boolean; _isBeingDestroyed?: boolean }
      if (vm._isDestroyed || vm._isBeingDestroyed) return
      this.$notify({
        title: this.$tc('connections.disconnected'),
        message: '',
        type: 'success',
        duration: 1500,
        offset: 30,
      })
      if (!this.showClientInfo) {
        this.setShowClientInfo(true)
      }
      this.$emit('reload')
      if (timedOut) {
        this.$log.warn(
          `Graceful disconnect for ${this.record.name}@${this.record.host} timed out after ${this.disconnectTimeout}ms, the connection was force closed`,
        )
      } else {
        this.$log.info(`MQTTX client named ${this.record.name} with client ID ${this.record.clientId} disconnected`)
      }
    }
    // Without this the button spins forever when the broker never closes the socket
    this.disconnectTimer = window.setTimeout(() => finish(true), this.disconnectTimeout)
    try {
      client.end!(false, () => finish(false))
    } catch (error) {
      this.$log.error(`Failed to disconnect ${this.record.name}@${this.record.host}: ${(error as Error).toString()}`)
      finish(true)
    }
  }

  // Connect callback
  private onConnect(
    conBack: IConnackPacket,
    { id, client, mqttVersion }: { id: string; client: MqttClient; mqttVersion: string },
  ) {
    const lifecycle = getClientLifecycle(client)
    if (lifecycle) {
      lifecycle.phase = 'connected'
      lifecycle.retryTimes = 0
    }
    const isCurrent = isCurrentViewClient(this as unknown as ClientLifecycleHost, id, client)
    if (isCurrent) {
      this.connectLoading = false
      this.reTryConnectTimes = 0
    }

    const batchRequested = client.options?.properties?.userProperties?.['batch-publish'] !== undefined
    const batchSelected = validateBatchSelection(
      client.options?.properties?.userProperties,
      conBack.properties?.userProperties,
    )
    this.changeActiveConnection({
      id,
      client,
      responseInformation: mqttVersion === '5.0' ? conBack.properties?.responseInformation || '' : '',
      maximumPacketSize: mqttVersion === '5.0' ? conBack.properties?.maximumPacketSize : undefined,
      batchRequested,
      batchSelected,
    })
    if (typeof this.onMessageArrived === 'function' && typeof client.on === 'function') {
      this.onMessageArrived(client, id)
    }
    const meta = lifecycle?.meta
    this.$log.info(
      `Successful connection for ${meta?.name ?? this.record?.name}@${
        meta?.host ?? this.record?.host
      }, MQTT.js onConnect trigger`,
    )
    if (!isCurrent) return
    if (mqttVersion === '5.0' && batchRequested && !batchSelected) {
      this.$message.warning(this.$t('connections.batchNegotiationRejected') as string)
    }
    this.$notify({
      title: this.$tc('connections.connected'),
      message: '',
      type: 'success',
      duration: 1500,
      offset: 30,
    })
    this.setShowClientInfo(false)
    this.$emit('reload', false, false, this.handleReSubTopics)
  }

  // Error callback
  private onError(error: Error, target?: ClientLifecycleTarget) {
    const client = target?.client ?? this.client
    const meta = target?.meta ?? getClientLifecycle(client)?.meta
    const connectionId = meta?.id ?? this.curConnectionId
    const isCurrent = isCurrentViewClient(this as unknown as ClientLifecycleHost, connectionId, client)
    const name = meta?.name ?? this.record?.name
    const host = meta?.host ?? this.record?.host
    const summary = connectionErrorSummary(error)
    this.forceCloseTheConnection(client, meta)
    this.$log.error(`Connection for ${name}@${host} failed, MQTT.js onError trigger, Error: ${summary}`)
    if (!isCurrent) return
    this.notifyMsgWithAgent(error?.toString() || this.$tc('connections.connectFailed'), { prompt: summary })
    this.$emit('reload')
  }

  // The server refused the WebSocket connection. MQTT.js closes it and reconnects if enabled.
  private onWebSocketRefused(reason: string) {
    this.notifyMsgWithAgent(this.$t('connections.webSocketRefused', { reason }) as string, { prompt: reason })
    this.$log.error(`WebSocket connection for ${this.record.name}@${this.record.host} was refused: ${reason}`)
  }

  // Reconnect callback
  private onReConnect(target?: ClientLifecycleTarget) {
    const client = target?.client ?? this.client
    const entry = getClientLifecycle(client)
    const meta = target?.meta ?? entry?.meta
    if (client?.disconnecting) return
    const connectionId = meta?.id ?? this.curConnectionId
    const isCurrent = isCurrentViewClient(this as unknown as ClientLifecycleHost, connectionId, client)
    const shouldReconnect = meta ? meta.reconnect : Boolean(this.record?.reconnect)
    const name = meta?.name ?? this.record?.name
    const host = meta?.host ?? this.record?.host
    const maxReconnectTimes = this.$store?.getters?.maxReconnectTimes ?? this.maxReconnectTimes
    if (!shouldReconnect) {
      this.forceCloseTheConnection(client, meta)
      if (!isCurrent) return
      this.$notify({
        title: this.$tc('connections.connectFailed'),
        message: '',
        type: 'error',
        duration: 1500,
        offset: 30,
      })
      this.$emit('reload')
    } else {
      const nextRetry = entry ? (entry.retryTimes += 1) : (this.reTryConnectTimes += 1)
      if (isCurrent) {
        this.reTryConnectTimes = nextRetry
      }
      if (nextRetry > maxReconnectTimes) {
        this.$log.warn(`Max reconnect limit reached for ${name}@${host}, stopping retries`)
        this.forceCloseTheConnection(client, meta)
      } else {
        this.$log.info(`Retrying connection for ${name}@${host}, attempt: [${nextRetry}/${maxReconnectTimes}]`)
        if (!isCurrent) return
        this.connectLoading = true
        this.$notify({
          title: this.$tc('connections.reconnect'),
          message: '',
          type: 'warning',
          duration: 1500,
          offset: 30,
        })
      }
    }
  }

  // Close connection callback
  private onClose(target?: ClientLifecycleTarget) {
    const client = target?.client ?? this.client
    const entry = getClientLifecycle(client)
    const meta = target?.meta ?? entry?.meta
    const name = meta?.name ?? this.record?.name
    const host = meta?.host ?? this.record?.host
    this.$log.info(`Connection for ${name}@${host} closed, MQTT.js onClose trigger`)
    const stillRetrying = Boolean(client?.reconnecting && !client.disconnecting)
    if (entry) {
      entry.phase = stillRetrying ? 'reconnecting' : 'closed'
    }
    if (isCurrentViewClient(this as unknown as ClientLifecycleHost, meta?.id ?? this.curConnectionId, client)) {
      this.connectLoading = stillRetrying
    }
  }

  // Emitted after receiving disconnect packet from broker. MQTT 5.0 feature.
  private onDisconnect(packet: IDisconnectPacket, target?: ClientLifecycleTarget) {
    const reasonCode = packet.reasonCode!
    const reason = reasonCode === 0 ? 'Normal disconnection' : getErrorReason('5.0', reasonCode)
    const client = target?.client ?? this.client
    const connectionId = target?.meta?.id ?? this.curConnectionId
    if (isCurrentViewClient(this as unknown as ClientLifecycleHost, connectionId, client)) {
      this.notifyMsgWithAgent(this.$t('connections.onDisconnect', { reason, reasonCode }) as string, {
        type: 'warning',
      })
    }
    const logMessage = 'Received disconnect packet from Broker. MQTT.js onDisconnect trigger'
    this.$log.warn(logMessage)
  }

  // Emitted when the client goes offline.
  private onOffline(target?: ClientLifecycleTarget) {
    const name = target?.meta?.name ?? this.record?.name
    const clientId = target?.meta?.clientId ?? this.record?.clientId
    this.$log.info(`The connection ${name} (clientID ${clientId}) is offline. MQTT.js onOffline trigger`)
  }

  /**
   * Handles the event when a packet is sent.
   * @param {Packet} packet - The packet that was sent.
   * @param {string} name - The name of the connection.
   */
  private onPacketSent(packet: Packet, name: string) {
    if ((this.$log as Logger).isDebugEnabled()) {
      this.$log.debug(`[${name}] Sent packet: ${JSON.stringify(packetForLog(packet))}`)
    }
  }

  /**
   * Handles the event when a packet is received.
   *
   * @param {Packet} packet - The received packet.
   * @param {string} name - The name of the connection.
   */
  private onPacketReceived(
    packet: Packet,
    {
      name,
      host,
      id,
      clientId,
      protocol,
      port,
      path,
    }: {
      name: string
      host: string
      id: string
      clientId: string
      protocol?: string
      port: number
      path: string
    },
  ) {
    globalEventBus.emit('packetReceive', packet, {
      name,
      clientId,
      host,
      id,
      protocol,
      port,
      path,
    })
    if ((this.$log as Logger).isDebugEnabled()) {
      this.$log.debug(`[${name}] Received packet: ${JSON.stringify(packetForLog(packet))}`)
    }
  }

  private forceCloseTheConnection(targetClient?: Partial<MqttClient>, targetMeta?: ClientLifecycleMeta) {
    const client = targetClient ?? this.client
    const meta = targetMeta ?? getClientLifecycle(client)?.meta
    const isCurrent = client === this.client
    if (isCurrent) {
      this.reTryConnectTimes = 0
      this.connectLoading = false
    }
    const closed = forceCloseClient(client, () => {
      this.$log.warn(
        `MQTTX force closed the connection ${meta?.name ?? this.record?.name} (Client ID: ${
          meta?.clientId ?? this.record?.clientId
        })`,
      )
    })
    if (closed) {
      const connectionId = meta?.id ?? (isCurrent ? this.curConnectionId : undefined)
      if (connectionId && this.activeConnection?.[connectionId]?.client === client) {
        this.changeActiveConnection({ id: connectionId, client, connected: false })
      }
    }
  }

  public forceStopToReconnect() {
    if (isClientPendingOrReconnecting(this.client)) {
      const target = this.client
      const meta = getClientLifecycle(target)?.meta
      target.reconnecting = false
      this.forceCloseTheConnection(target, meta)
      this.$log.warn(
        `MQTTX force stopped reconnecting for ${meta?.name ?? this.record?.name}@${
          meta?.host ?? this.record?.host
        } - Client ID: ${meta?.clientId ?? this.record?.clientId}`,
      )
    }
  }

  public resetPendingState(targetClient?: Partial<MqttClient>) {
    if (!targetClient || this.client === targetClient) {
      this.connectLoading = false
      this.reTryConnectTimes = 0
    }
  }

  // Search message
  private searchMessage(oneMessage: MessageModel): boolean {
    const res = matchMultipleSearch([oneMessage], this.searchParams)
    return res && res.length ? true : false
  }

  private messageScroll?: ReturnType<typeof createMessageScroll>
  private followingBottom = true
  private autoScroll = true
  // Background-connection unread counts, merged before hitting the store so a
  // busy connection does not re-render the sidebar per message.
  private unreadPending = new Map<string, number>()
  // Set while hidden; the message list is refreshed once the window is shown.
  private reloadOnVisible = false
  private unreadFlushTimer: number | null = null

  private scrollToBottom(force = false) {
    if (!force && this.autoScroll === false) return
    this.$nextTick(() => this.messageScroll?.request())
  }

  private toggleAutoScroll() {
    this.autoScroll = !this.autoScroll
    this.handleAutoScrollChange(this.autoScroll)
  }

  private async handleAutoScrollChange(enabled: boolean) {
    if (!enabled) {
      this.messageScroll?.cancel()
      this.followingBottom = false
      return
    }
    if (this.newMsgsCount > 0 || this.moreMsgAfter) {
      await this.loadMessages({ flush: true })
    } else {
      this.scrollToBottom(true)
    }
  }

  // Set script
  private handleSetScript(func: ScriptModel, schema: ScriptModel, config: any, applyType: MessageType) {
    const currentScript: ScriptState = {
      apply: applyType,
      function: func,
      schema: schema,
      config: config,
    }
    this.setScript({ currentScript })
    this.$message.success(this.$tc('script.startScript'))
    this.$log.info(`Script set successfully for ${this.record.name}@${this.record.host}`)
  }

  // Remove script
  private removeScript() {
    this.setScript({ currentScript: null })
    this.$message.success(this.$tc('script.stopScirpt'))
    this.$log.info(`Script removed successfully from ${this.record.name}@${this.record.host}`)
  }

  /*
   * Handles the processing of received MQTT messages
   * according to the specified schema, type, and user-defined function
   */
  private processReceivedMessage(topic: string, payload: Buffer, packet: IPublishPacket, mqttVersion?: number) {
    const { qos, retain, properties } = packet
    const batch = decodeBatch(
      { topic, payload, qos, retain, properties },
      mqttVersion ?? mqttVersionDict[this.record?.mqttVersion] ?? 4,
      { maxItems: this.batchMaxItems, maxBytes: this.batchMaxBytes },
      this.batchStorageMode === 'summary' ? BATCH_SUMMARY_ITEMS : Infinity,
    )
    if (batch) {
      const { items, ...metadata } = batch
      const summary = this.batchStorageMode === 'summary' && !batch.error
      const stored = items ? storeBatchItems(items, summary ? 'summary' : 'full', this.receivedMsgType) : undefined
      const receivedMessage: MessageModel = {
        id: getOrderedMessageId(),
        out: false,
        createAt: time.getNowDate(),
        topic,
        qos,
        retain,
        properties,
        payload: stored ? JSON.stringify(stored.items) : batchHexPreview(payload, this.maxPayloadDisplaySize),
        meta: JSON.stringify({
          ...(stored?.conversionFallback ? { batchConversionFallback: true } : {}),
          batch: { ...metadata, count: metadata.count ?? 0, ...(summary ? { summary: true } : {}) },
          payloadBytes: payload.length,
          msgType: this.receivedMsgType,
          ...(batch.error ? { msgError: batch.error } : {}),
        }),
      }
      return receivedMessage
    }
    let receivedPayload
    let jsonMsgError = ''
    let gzipError = ''
    let gzipDecompressed = false
    /*
     * Payload processing pipeline for receiving a message:
     *      1. Raw Payload
     *           ⬇️
     *      2. [GZIP]: Decompress gzip payloads (if enabled in settings)
     *           ⬇️
     *      3. [Schema | Type]: Decoding via custom schema (if defined) or default payload type conversion
     *           ⬇️
     *      4. [Function]: User-defined script processing to possibly further modify the payload
     *           ⬇️
     *      5. Final Payload: Ready for use in the application
     * Note:
     * - Function processing happens after schema/type decoding to allow the function to work with a more structured data.
     */
    if (this.decompressGzip) {
      try {
        const decompressedPayload = gunzipIfCompressed(payload)
        gzipDecompressed = decompressedPayload !== payload
        payload = decompressedPayload
      } catch (e) {
        gzipError = (e as Error).toString()
      }
    }
    if (
      (this.scriptOption?.function && ['all', 'received'].includes(this.scriptOption.apply)) ||
      this.receivedMsgType !== 'Plaintext'
    ) {
      const schemaPayload = this.convertPayloadBySchema(payload, 'received', this.receivedMsgType)
      if (!schemaPayload) {
        return
      }
      let convertedPayload
      try {
        convertedPayload = decodePayloadByType(schemaPayload as Buffer, this.receivedMsgType)
      } catch (e) {
        jsonMsgError = (e as Error).toString()
      }
      if (!convertedPayload) {
        convertedPayload = schemaPayload
      }
      receivedPayload = this.convertPayloadByFunction(convertedPayload.toString(), 'received')
      if (this.scriptOption?.schema && this.receivedMsgType === 'Plaintext') {
        try {
          receivedPayload = this.scriptOption?.config?.name + ' ' + printObjectAsString(JSON.parse(receivedPayload))
        } catch (error) {
          this.reportMessageError('received', 'schema', (error as Error).toString())
          return
        }
      }
    } else {
      receivedPayload = this.convertPayloadBySchema(payload, 'received')
      if (!receivedPayload) {
        return
      }
    }
    const receivedMessage: MessageModel = {
      id: getOrderedMessageId(),
      out: false,
      createAt: time.getNowDate(),
      topic,
      payload: receivedPayload.toString(),
      qos,
      retain,
      properties,
    }
    // Collect meta once and serialize a single time; the per-field updateMeta*
    // helpers used to re-parse and re-stringify up to five times per message.
    const metaObj: Record<string, any> = {}
    if (gzipDecompressed) {
      metaObj.gzipDecompressed = true
    }
    if (this.checkScriptOption('function', 'received')) {
      metaObj.functionName = this.scriptOption?.function?.name
    }
    if (this.checkScriptOption('schema', 'received')) {
      metaObj.schemaName = this.scriptOption?.schema?.name
    }
    metaObj.msgType = this.receivedMsgType
    if (gzipError) {
      metaObj.msgError = gzipError
    } else if (['JSON', 'CBOR', 'MsgPack'].includes(this.receivedMsgType) && jsonMsgError) {
      metaObj.msgError = jsonMsgError
    }
    if (isLargeData(receivedMessage.payload, this.maxPayloadDisplaySize)) {
      metaObj.isLargeData = true
    }
    if (Object.keys(metaObj).length) {
      receivedMessage.meta = JSON.stringify(metaObj)
    }

    return receivedMessage
  }

  // Save message
  private async saveMessage(id: string, messages: MessageModel[]) {
    try {
      if (messages.length) {
        const { messageService } = useServices()
        await messageService.pushMsgsToConnection(messages, id)
      }
    } catch (error) {
      this.$log.error((error as Error).toString())
    }
  }

  // Print message log
  // Per-message payload logging is debug-gated: at the default `info` level a
  // stream of messages used to serialize every payload into the log file.
  // Batch summaries stay on info — they carry no item content and are the
  // only trace of a rejected/truncated batch.
  private printMessageLog(id: string, message: MessageModel) {
    try {
      const { topic } = message
      const meta = message.meta && JSON.parse(message.meta)
      if (meta?.batch) {
        this.$log.info(
          `Batch received: count=${meta.batch.count ?? 0}, bytes=${meta.payloadBytes}, error=${meta.batch.error || ''}`,
        )
        return
      }
      const logger = this.$log as Logger
      if (!logger.isDebugEnabled()) return
      if (id === this.curConnectionId) {
        const isActiveTopicMessages = matchTopicMethod(this.activeTopic, topic)
        const isFromActiveTopic = this.msgType !== 'publish' && this.activeTopic && isActiveTopicMessages
        const isFromNotActiveTopic = this.msgType !== 'publish' && !this.activeTopic
        if (isFromActiveTopic || isFromNotActiveTopic) {
          logger.debug(
            `Message arrived for ${this.record.name}@${this.record.host} with topic: "${topic}". Message ID: "${
              message.id
            }", payload: ${summarizePayload(message.payload)}. MQTT.js onMessageArrived trigger`,
          )
        }
      } else {
        logger.debug(`Connection with ID: ${id} has received a new, unread message`)
      }
    } catch (error) {
      this.$log.error((error as Error).toString())
      return
    }
  }

  private getMsgListRef() {
    return this.$refs.msgList as MessageList
  }

  private isScrollBottom() {
    // New messages can change scrollHeight before the scheduled scroll runs.
    if (document.hidden || this.messageScroll?.pending) return this.followingBottom
    const msgListRef = this.getMsgListRef()
    const msgListDOM = msgListRef?.$el
    if (msgListDOM) {
      const { scrollTop, scrollHeight, clientHeight } = msgListDOM
      const isScrollBottom = scrollTop + clientHeight >= scrollHeight - SCROLL_BOTTOM_THRESHOLD
      this.followingBottom = isScrollBottom
      return isScrollBottom
    }
  }

  private isMessageTypeActive(msg: MessageModel): boolean {
    return (
      this.msgType === 'all' || (this.msgType === 'publish' && msg.out) || (this.msgType === 'received' && !msg.out)
    )
  }

  // Push messages to the list
  private batchUpdateMsgs(incomingMsgs: MessageModel[]) {
    const matching = incomingMsgs.filter((msg) => {
      if (!this.isMessageTypeActive(msg) || (this.activeTopic && !matchTopicMethod(this.activeTopic, msg.topic))) {
        return false
      }
      return (this.searchParams.topic === '' && this.searchParams.payload === '') || this.searchMessage(msg)
    })
    // Count matches before either trim. A first-page reload pauses both directions until it finishes.
    const paginationPaused = !this.moreMsgBefore && !this.moreMsgAfter
    if (!paginationPaused && this.recordMsgs.list.length + matching.length > MAX_MESSAGES_COUNT) {
      this.moreMsgBefore = true
    }

    // Keep the database-order tail (createAt, then id) even when a single batch overflows the window.
    const appended = matching
      .sort(compareMessageOrder)
      .slice(-MAX_MESSAGES_COUNT)
      .map((msg) => Object.freeze({ ...msg }))
    const sorted = this.recordMsgs.list.concat(appended).sort(compareMessageOrder)
    this.recordMsgs.list = sorted.slice(-MAX_MESSAGES_COUNT)
  }

  // Render message
  private renderMessage(id: string, msgs: MessageModel | MessageModel[], msgType: 'received' | 'publish' = 'received') {
    try {
      // Convert single message to array if needed
      if (!Array.isArray(msgs)) msgs = [msgs]

      // Handle unread messages for non-current connections first: a background
      // connection must not force a layout read (isScrollBottom) on this page.
      if (id !== this.curConnectionId) {
        // Throttled: a busy background connection used to re-render the whole
        // sidebar tree once per message through the unread counter.
        const pending = this.unreadPending.get(id) ?? 0
        this.unreadPending.set(id, pending + msgs.length)
        if (!this.unreadFlushTimer) {
          this.unreadFlushTimer = window.setTimeout(() => {
            this.unreadFlushTimer = null
            const entries = Array.from(this.unreadPending.entries())
            this.unreadPending.clear()
            entries.forEach(([connectionId, count]) =>
              this.unreadMessageIncrement({ id: connectionId, increasedCount: count }),
            )
          }, UNREAD_FLUSH_INTERVAL)
        }
        return
      }

      // Increment total message count
      const totalCountIncrement = (count: number) => (this.recordMsgs.total += count)
      totalCountIncrement(msgs.length)

      // Handle received messages count
      const receivedTotalIncrement = (count: number) => (this.recordMsgs.receivedTotal += count)
      const receivedMsgs = msgs.filter((msg: MessageModel) => !msg.out)
      receivedTotalIncrement(receivedMsgs.length)

      // Handle published messages count
      const publishedTotalIncrement = (count: number) => (this.recordMsgs.publishedTotal += count)
      const publishedMsgs = msgs.filter((msg: MessageModel) => msg.out)
      publishedTotalIncrement(publishedMsgs.length)

      // Hidden window (minimized / another tab in front): keep the counters above
      // exact but skip the DOM work. Messages are still received and persisted by
      // the pipeline, so the list is simply reloaded from the database when the
      // window becomes visible again (see the visibilitychange listener in mounted).
      if (document.hidden) {
        if (this.autoScroll === false) {
          if (receivedMsgs.length > 0) {
            this.moreMsgAfter = true
            this.newMsgsCount += receivedMsgs.length
          }
          return
        }
        this.reloadOnVisible = true
        return
      }

      const newMsgsCountIncrement = (count: number) => (this.newMsgsCount += count)
      const isReceivedMsg = msgType === 'received'

      if (this.autoScroll === false) {
        if (isReceivedMsg) {
          this.moreMsgAfter = true
          newMsgsCountIncrement(receivedMsgs.length)
          return
        }
        if (this.newMsgsCount > 0 || this.moreMsgAfter) {
          this.moreMsgAfter = true
          newMsgsCountIncrement(publishedMsgs.length)
          return
        }
        this.batchUpdateMsgs(msgs)
        return
      }

      const isScrollBottom = this.isScrollBottom()

      // Check scroll position and handle new message notifications
      if (isReceivedMsg && !isScrollBottom) {
        this.moreMsgAfter = true
        newMsgsCountIncrement(receivedMsgs.length)
        return
      }
      // A late ACK can sort before an entire unloaded page. Prepending it would
      // move the history cursor past that page. Let the next history reads load it.
      const first = this.recordMsgs.list[0]
      if (!isReceivedMsg && this.moreMsgBefore && first && compareMessageOrder(msgs[0], first) < 0) return
      this.newMsgsCount = 0
      this.batchUpdateMsgs(msgs)
      this.scrollToBottom()
    } catch (error) {
      this.$log.error((error as Error).toString())
    }
  }

  // received message
  private onMessageArrived(client: MqttClient, id: string) {
    const unsubscribe$ = new Subject<void>()
    const messageBuffer$ = new Subject<MessageModel>()
    const subscriptions = new Subscription()
    let isBufferEnabled = false
    // Each render costs more without a GPU, so batch rendering kicks in sooner.
    // Read defensively: tests call this method with a bare context.
    const rateThreshold = this.lowGraphicsMode ? LOW_GRAPHICS_MESSAGE_RATE_THRESHOLD : MESSAGE_RATE_THRESHOLD
    let receivedCount = 0
    let receivedBytes = 0
    const receivedTopics = new Set<string>()

    // Add close event handler; it is part of `subscriptions`, so a rebind removes only our own listener
    subscriptions.add(
      fromEvent(client, 'close').subscribe(() => {
        unsubscribe$.next()
        unsubscribe$.complete()
      }),
    )

    // Process message stream
    const messageSubject$ = fromEvent(client, 'message').pipe(
      takeUntil(unsubscribe$),
      map(([topic, payload, packet]: [string, Buffer, IPublishPacket]) => {
        if (isBufferEnabled) {
          receivedCount++
          receivedBytes += payload.length
          receivedTopics.add(topic)
        }
        return this.processReceivedMessage(topic, payload, packet, client.options?.protocolVersion)
      }),
      filter((message): message is MessageModel => message !== undefined),
      share(),
    )

    // Save once per second, or earlier when the user scrolls up for history.
    const writes = receiveWrites.get(client) ?? { flush: new Subject<void>(), pending: new Set<Promise<void>>() }
    receiveWrites.set(client, writes)
    subscriptions.add(
      messageSubject$
        .pipe(
          filter((message: MessageModel) => !ignoreQoS0Message(message.qos)),
          bufferWhen(() => merge(timer(MESSAGES_BUFFER_TIME), writes.flush)),
        )
        .subscribe(async (messages: MessageModel[]) => {
          if (!messages.length) return
          const save = this.saveMessage(id, messages)
          writes.pending.add(save)
          try {
            await save
          } finally {
            writes.pending.delete(save)
          }
        }),
    )

    // Rate monitoring stream
    const rateCheck$ = messageSubject$.pipe(
      bufferTime(MESSAGES_BUFFER_TIME),
      map((messages) => {
        if (receivedCount) {
          this.$log.info(
            `Connection with ID: ${id} received messages: count=${receivedCount}, topics=${receivedTopics.size}, bytes=${receivedBytes}`,
          )
          receivedCount = 0
          receivedBytes = 0
          receivedTopics.clear()
        }
        return messages.length
      }),
      map((rate) => rate > rateThreshold),
      distinctUntilChanged(),
    )

    // Toggle buffer mode based on message rate
    subscriptions.add(
      rateCheck$.subscribe((shouldEnableBuffer) => {
        isBufferEnabled = shouldEnableBuffer
        if (isBufferEnabled) {
          this.$log.info(`Message buffer mode enabled (> ${rateThreshold}/s)`)
        }
      }),
    )

    // Handle message rendering with dynamic buffering
    subscriptions.add(
      messageSubject$.subscribe((message) => {
        if (!message) return
        if (isBufferEnabled) {
          messageBuffer$.next(message)
        } else {
          this.printMessageLog(id, message)
          this.renderMessage(id, message)
        }
      }),
    )

    // Buffer rendering stream
    subscriptions.add(
      messageBuffer$
        .pipe(
          bufferTime(MESSAGES_BUFFER_TIME),
          filter((messages) => messages.length > 0),
        )
        .subscribe((messages) => {
          if (messages.length) {
            this.renderMessage(id, messages)
          }
        }),
    )

    // Rebinding on another page tears this down first, so the client always keeps a single pipeline
    bindMessagePipeline(client, () => {
      unsubscribe$.next()
      unsubscribe$.complete()
      subscriptions.unsubscribe()
    })
  }

  // Set timed message success
  private setTimerSuccess(time: number) {
    this.sendFrequency = time
  }

  /**
   * Sends a message. If a send frequency is defined, it also sets up a timed message.
   */
  private async sendMessage(
    message: PublishDraft,
    type: PayloadType,
    afterpublishMessageCallback?: () => void,
    afterCallback?: () => void,
    input?: BatchInput,
  ): Promise<void> {
    const batchInput = message.batch ? input ?? inspectBatchLines(message.payload, type) : undefined
    const published = await this.publishMessage(
      { ...message },
      type,
      afterpublishMessageCallback,
      undefined,
      batchInput,
    )
    if (!published) return
    if (this.sendFrequency) {
      this.notifyTimedMessageSuccess()
      this.timedSendMessage(this.sendFrequency, message, type, batchInput)
    }
    afterCallback?.()
  }

  private throttleSendMessage = throttle(this.sendMessage, 200, { leading: true, trailing: false })

  /**
   * Notifies the user about the successful setup of a timed message.
   */
  private notifyTimedMessageSuccess() {
    this.$message.success(`${this.$t('connections.startTimedMessage')}${this.sendFrequency}`)
    this.$log.info(
      `Timed message for ${this.record.name}@${this.record.host} started successfully with a frequency of ${this.sendFrequency} seconds.`,
    )
  }

  /**
   * Sets up a message to be sent at regular intervals defined by the 'time' parameter.
   */
  private timedSendMessage(time: number, message: PublishDraft, type: PayloadType, input?: BatchInput) {
    this.stopTimedSend()
    this.sendTimedMessageCount += 1
    let inspectedPayload = message.payload
    this.sendTimeId = window.setInterval(() => {
      if (message.batch && (!input || message.payload !== inspectedPayload)) {
        input = inspectBatchLines(message.payload, type)
        inspectedPayload = message.payload
      }
      this.publishMessage({ ...message }, type, undefined, undefined, input)
    }, time * 1000)
  }

  /**
   * Inserts the message history into local storage. Publish waits on it so the
   * saved draft is never superseded by a failed later step (the batch pipeline
   * spec asserts this ordering).
   */
  private async insertHistory(payload: HistoryMessagePayloadModel, header: HistoryMessageHeaderModel) {
    const { historyMessagePayloadService, historyMessageHeaderService } = useServices()
    const payloadIdToUpdate = await hasMessagePayloadID(payload)
    const headerIdToUpdate = await hasMessageHeaderID(header)

    payloadIdToUpdate
      ? await historyMessagePayloadService.updateCreateAt(payloadIdToUpdate)
      : await historyMessagePayloadService.create(payload)

    headerIdToUpdate
      ? await historyMessageHeaderService.updateCreateAt(headerIdToUpdate)
      : await historyMessageHeaderService.create(header)
  }

  /**
   * Publih a single message to the MQTT topic. Inserts the message to the history,
   * processes the payload, and handles the publish process.
   */
  private async publishMessage(
    message: PublishDraft,
    type: PayloadType,
    afterSendCallback?: () => void,
    onResult?: (error?: Error) => void,
    input?: BatchInput,
  ): Promise<boolean> {
    const { topic, qos, payload, retain, properties } = message

    let props = properties ? setPublishMQTT5Properties(properties) : undefined

    const connectionId = this.record?.id
    await this.insertHistory(
      { payload, payloadType: type, connectionId } as HistoryMessagePayloadModel,
      { qos, topic, retain, batch: Boolean(message.batch), connectionId } as HistoryMessageHeaderModel,
    )

    let wireTopic = topic
    let convertedPayload = ''
    let finalPayload: string | Buffer | undefined = payload

    if (message.batch) {
      const limits = { maxItems: this.batchMaxItems, maxBytes: this.batchMaxBytes }
      const prepared = this.batchPublishEnabled
        ? prepareBatchPublish(
            message,
            type,
            mqttVersionDict[this.record.mqttVersion] ?? 4,
            props,
            limits,
            this.brokerMaximumPacketSize,
            input,
          )
        : undefined
      if (!prepared?.packet) {
        const reason = prepared
          ? formatBatchPublishError(prepared, limits, this.brokerMaximumPacketSize, (key, values) =>
              String(this.$t(key, values)),
            )
          : String(this.$t('connections.batchPublishingDisabled'))
        const error = new Error(reason)
        this.handleErrorOnPublish(error, true)
        onResult?.(error)
        return false
      }
      wireTopic = prepared.packet.topic
      finalPayload = encodeBatchPayload(prepared.items!, limits)
      props = prepared.packet.properties
      convertedPayload = payload
      message.meta = JSON.stringify({
        ...JSON.parse(message.meta || '{}'),
        batch: { carrier: prepared.carrier!, logicalTopic: topic, count: prepared.count ?? 0, payloadType: type },
        payloadBytes: finalPayload.length,
      })
    } else if (payload) {
      /*
       * Payload processing pipeline for publishing:
       *      1. Raw Payload
       *           ⬇️
       *      2. [Function]: user-defined script processing
       *           ⬇️
       *      3. [Schema | Type]: decoding via custom schema (if defined) or default payload type conversion
       *           ⬇️
       *      4. Final Payload: ready for publishing
       * Note:
       * - Empty payloads are allowed to facilitate the clearing of retained messages.
       */
      convertedPayload = this.convertPayloadByFunction(payload as string, 'publish', type)
      finalPayload = this.handlePayloadBySchemaOrType(convertedPayload, type)
      if (finalPayload === undefined) {
        onResult?.(new Error(`The payload could not be converted to ${type}`))
        return false
      }
    }

    const options = { qos, retain, properties: props as IClientPublishOptions['properties'] }
    // Stamp the id and timestamp when the broker acknowledges, not when Send was
    // pressed: a slow ACK must not sort this row after the echo of the same message.
    const outgoing = { ...message, id: getOrderedMessageId(), createAt: time.getNowDate() }
    if (message.batch) outgoing.properties = props
    const onPublish = async (error?: Error) => {
      if (error) {
        this.handleErrorOnPublish(error, Boolean(message.batch))
        onResult?.(error)
        return
      }
      /*
       * Store the message in the database and update the UI. We store the convertedPayload instead of the finalPayload for these reasons:
       * 1. The finalPayload might be a Buffer, which isn't suitable for storage.
       * 2. To retain a human-readable payload that reflects the original or the user-script processed data.
       */
      await this.handleSuccessfulPublish(outgoing, convertedPayload)
      onResult?.()
    }
    // MQTT.js can invoke the callback again when removing a rejected packet from its store.
    this.client.publish!(wireTopic, finalPayload, options, once(onPublish))

    afterSendCallback?.()
    return true
  }

  /**
   * Converts the given payload based on the specified option. Can return string, undefined or void.
   */
  private handlePayloadBySchemaOrType(convertedPayload: string, type: PayloadType): Buffer | string | undefined {
    const payload =
      this.scriptOption?.schema && ['all', 'publish'].includes(this.scriptOption.apply)
        ? this.convertPayloadBySchema(convertedPayload, 'publish', type)
        : this.convertPayloadByType(convertedPayload, type)

    return payload
  }

  /**
   * Handles errors that occur during the message publish process.
   */
  private handleErrorOnPublish(error: Error, batch = false) {
    if (batch && this.sendTimeId != null) this.$message.warning(this.$t('connections.batchTimedStopped') as string)
    const errorMsg = error.toString()
    this.notifyMsgWithAgent(errorMsg)
    this.stopTimedSend()
    this.$log.error(
      `Failed to publish message for ${this.record.name}@${this.record.host}. Error: ${errorMsg}. Stack trace: ${error.stack}`,
    )
  }

  /**
   * Handles the operations after a successful message publish.
   */
  private async handleSuccessfulPublish(message: MessageModel, publishedPayload: string | undefined) {
    if (publishedPayload === undefined) {
      return
    }
    const { id, topic, qos, retain } = message

    const properties = this.record.mqttVersion === '5.0' ? setPublishMQTT5Properties(message.properties!) : undefined
    const publishMessage: MessageModel = {
      id,
      out: true,
      createAt: message.createAt,
      topic,
      payload: publishedPayload.toString(),
      qos,
      retain,
      properties,
      meta: message.meta,
    }

    if (!message.batch) {
      const metaObj: Record<string, any> = message.meta ? JSON.parse(message.meta) : {}
      if (this.checkScriptOption('function', 'publish')) {
        metaObj.functionName = this.scriptOption?.function?.name
      }
      if (this.checkScriptOption('schema', 'publish')) {
        metaObj.schemaName = this.scriptOption?.schema?.name
      }
      if (Object.keys(metaObj).length) {
        publishMessage.meta = JSON.stringify(metaObj)
      }
    }

    if (this.record.id) {
      if (!ignoreQoS0Message(qos)) {
        const save = this.saveMessage(this.record.id, [publishMessage])
        // An immediate scroll must wait for the confirmed row as well as buffered echoes.
        const pending = receiveWrites.get(this.client)?.pending
        if (pending) {
          pending.add(save)
          void save.finally(() => pending.delete(save))
        }
      }
      this.renderMessage(this.curConnectionId, publishMessage, 'publish')
      this.logSuccessfulPublish(publishMessage)
    }
  }

  /**
   * Logs details of a successfully published message.
   */
  private logSuccessfulPublish(publishMessage: MessageModel) {
    const logger = this.$log as Logger
    if (!logger.isDebugEnabled()) return
    const meta = publishMessage.meta && JSON.parse(publishMessage.meta)
    if (meta?.batch) {
      logger.debug(`Batch published: count=${meta.batch.count}, bytes=${meta.payloadBytes}`)
      return
    }
    logger.debug(
      `Message with payload ${summarizePayload(publishMessage.payload)} was successfully published to topic "${
        publishMessage.topic
      }" by ${this.record.name}`,
    )
  }

  // Show top connection client info
  private setShowClientInfo(show: boolean) {
    const timer = setTimeout(() => {
      this.showClientInfo = show
      if (this.record.id) {
        this.changeShowClientInfo({
          id: this.record.id.toString() as string,
          showClientInfo: this.showClientInfo,
        })
        clearTimeout(timer)
      }
    }, 500)
  }

  // Convert payload by type
  private convertPayloadByType(value: string, type: PayloadType): Buffer | string | undefined {
    try {
      return encodePayloadByType(value, type)
    } catch (error) {
      const err = error as Error
      let errorMessage = `${this.$t('connections.publishMsg')} ${err.toString()}`
      this.$message.error(errorMessage)
      return undefined
    }
  }

  // Use function to apply to payload
  private convertPayloadByFunction(payload: string, msgType: MessageType, type?: PayloadType): string {
    let convertedPayload = payload
    if (this.scriptOption?.function && ['all', msgType].includes(this.scriptOption.apply)) {
      if (this.sendFrequency || this.sendTimeId !== null) {
        msgType === 'publish' && (this.sendTimedMessageCount += 1)
      } else {
        this.sendTimedMessageCount = 0
      }
      const count = this.sendTimedMessageCount || undefined
      // Enable script function
      try {
        convertedPayload = sandbox.executeScript(
          this.scriptOption.function.script,
          type || this.receivedMsgType,
          payload,
          msgType,
          count,
        )
      } catch (error) {
        this.reportMessageError(msgType, 'function', `Function Error: ${(error as Error).toString()}`)
      }
    }
    return convertedPayload
  }

  private serializeWithSchema(
    payload: string,
    rawSchema: string,
    schemaType: SchemaType,
    protobufMessageName?: string,
    format?: PayloadType,
  ): string | Buffer {
    switch (schemaType) {
      case 'protobuf':
        if (!protobufMessageName) {
          this.$message.error(`Serialization: No protobuf message name found when serializing message.`)
          return payload
        }
        return serializeProtobufToBuffer(payload as string, rawSchema, protobufMessageName, format)

      case 'avro':
        return serializeAvroToBuffer(payload as string, rawSchema, format)

      default:
        this.$message.error(`Serialization: Schema type is not defined or is not supported.`)
        return payload
    }
  }

  private deserializeWithSchema(
    payload: Buffer,
    rawSchema: string,
    schemaType: SchemaType,
    protobufMessageName?: string,
    format?: PayloadType,
  ): string | Buffer {
    switch (schemaType) {
      case 'protobuf':
        if (!protobufMessageName) {
          this.reportMessageError('received', 'schema', this.$t('viewer.noProtobufMessageName') as string)
          return payload
        }

        return deserializeBufferToProtobuf(payload, rawSchema, protobufMessageName, format)

      case 'avro':
        return deserializeBufferToAvro(payload, rawSchema, format)

      default:
        this.reportMessageError(
          'received',
          'schema',
          `Deserialization: Schema type is not defined or is not supported.`,
        )
        return payload
    }
  }

  // Use schema to apply to payload
  private convertPayloadBySchema(
    payload: Buffer | string,
    msgType: MessageType,
    to?: PayloadType,
  ): string | Buffer | undefined {
    // Do nothing if no schema is defined or script type does not apply to this message type
    if (!this.scriptOption?.schema || !['all', msgType].includes(this.scriptOption.apply)) {
      return payload
    }

    try {
      // TODO: separate Function and Schema from `ScriptState`
      if (!this.scriptOption.schema.type || this.scriptOption.schema.type === 'javascript') {
        throw new Error('Conversion: Schema type is not defined or not supported.')
      }

      switch (msgType) {
        case 'publish': {
          return this.serializeWithSchema(
            payload as string,
            this.scriptOption.schema.script,
            this.scriptOption.schema.type as SchemaType,
            this.scriptOption.config?.name,
            to,
          )
        }
        case 'received': {
          return this.deserializeWithSchema(
            payload as Buffer,
            this.scriptOption.schema.script,
            this.scriptOption.schema.type as SchemaType,
            this.scriptOption.config?.name,
            to,
          )
        }

        default:
          return payload
      }
    } catch (error) {
      this.reportMessageError(msgType, 'schema', (error as Error).toString())
      return undefined
    }
  }

  private reportMessageError(msgType: MessageType, kind: 'schema' | 'function', message: string) {
    if (msgType === 'received') {
      this.$log.error(message)
      const now = Date.now()
      const previous = this.messageErrorToastAt.get(kind)
      if (previous !== undefined && now - previous < 5000) return
      this.messageErrorToastAt.set(kind, now)
    }
    this.$message.error(message)
  }

  // Show export data dialog
  private handleExportData() {
    this.showExportData = true
  }

  private handleExportConnectionPackage() {
    this.showConnectionExportDialog = true
  }

  // Show import data dialog
  private handleImportData() {
    this.showImportData = true
  }

  // Show timed message dialog
  private handleTimedMessage() {
    this.showTimedMessage = true
  }

  // Auto subscribe system topic and show dialog
  private async handleSubSystemTopic() {
    const sysTopic: SubscriptionModel = {
      topic: '$SYS/#',
      id: getSubscriptionId(),
      qos: 0,
      createAt: time.getNowDate(),
      disabled: false,
    }
    await this.subListRef.subscribe(sysTopic, true)
    this.$router.push({ name: 'TrafficMonitor', query: { connectionId: this.record.id } })
  }

  // Re-subscribe topic
  private handleReSubTopics() {
    if (this.client.options) {
      const { resubscribe } = this.client.options
      const { subscriptions } = this.record
      const needResub = resubscribe && subscriptions.length
      if (needResub) {
        this.subListRef.resubscribe()
      }
    }
  }

  // Show use script dialog
  private handleUseScript() {
    this.showUseScript = true
  }

  // Register connected clients message event listeners
  private setClientsMessageListener() {
    Object.keys(this.activeConnection).forEach((connectionID: string) => {
      const $connection = this.activeConnection[connectionID]
      const { client } = $connection
      if (client.connected || isClientPendingOrReconnecting(client)) {
        // The client outlives the page, so it may still hold the previous page's pipeline; onMessageArrived
        // replaces it, which keeps exactly one message listener bound to the page that is currently mounted
        this.onMessageArrived(client, connectionID)
        const lifecycle = getClientLifecycle(client)
        if (lifecycle) {
          attachClientLifecycle(client, lifecycle.meta, this as unknown as ClientLifecycleHost)
        }
      } else {
        // A stopped client has no messages to process; drop any pipeline and listeners a previous page left behind
        tearDownMessagePipeline(client)
        tearDownClientListeners(client)
      }
      this.changeActiveConnection({
        id: connectionID,
        client,
      })
    })
  }

  /** Shows a connection error or warning notification. */
  private notifyMsgWithAgent(
    msgTitle: string,
    options: { prompt?: string; callback?: () => void; type?: 'error' | 'warning' } = {},
  ) {
    this.$notify({
      title: msgTitle,
      message: '',
      type: options.type ?? 'error',
      duration: 4000,
      offset: 30,
    })
  }

  private handleConnectionSelect(connectionId: string) {
    this.$router.push({ path: `/recent_connections/${connectionId}` })
  }

  private created() {
    this.getConnectionValue(this.curConnectionId)
    if (Object.keys(this.activeConnection).length > 0 && !this.activeConnection[this.curConnectionId]) {
      this.setClientsMessageListener()
    }
    this.connectionView = this.createConnectionView()
    connectionBridge.register(this.connectionView)
    globalEventBus.on(AGENT_DATA_CHANGED, this.onAgentDataChanged)
    ipcRenderer.on('searchContent', () => {
      this.handleSearchOpen()
    })
  }

  /** The agent cleared this connection's messages: empty the list without touching the database again */
  private onAgentDataChanged({ domain, connectionId }: AgentDataChangedPayload) {
    if (domain === 'messages' && connectionId === this.curConnectionId) this.resetMessages()
  }

  private resetMessages() {
    this.countersConnectionId = ''
    this.recordMsgs.list = []
    this.recordMsgs.total = 0
    this.recordMsgs.publishedTotal = 0
    this.recordMsgs.receivedTotal = 0
    this.recordMsgs.page = 1
    this.changeActiveConnection({
      id: this.curConnectionId,
      client: this.client,
    })
  }

  /**
   * Exposes this component to the agent. State is read through getters so it always reflects the live values.
   */
  private createConnectionView(): ConnectionView {
    const getConnectionId = (): string => this.curConnectionId
    const getRecord = (): ConnectionModel => this.record
    return {
      get connectionId() {
        return getConnectionId()
      },
      get record() {
        return getRecord()
      },
      getClient: () => this.client as Partial<MqttClient>,
      isConnecting: () => this.connectLoading,
      connect: () => this.connect(),
      cancelConnect: () => this.cancel(),
      disconnect: () => this.disconnect(),
      subscribe: async (sub) => {
        await this.subListRef.subscribe(
          { disabled: false, createAt: time.getNowDate(), ...sub } as SubscriptionModel,
          true,
        )
      },
      unsubscribe: async (topic) => {
        const subList = this.subListRef as unknown as {
          subsList: SubscriptionModel[]
          removeSubscription: (row: SubscriptionModel) => Promise<boolean>
        }
        const row = (subList.subsList ?? []).find((item) => item.topic === topic)
        if (!row) return false
        return subList.removeSubscription(row)
      },
      publish: (message, type) =>
        new Promise<void>((resolve, reject) => {
          this.publishMessage(message, type, undefined, (error) => (error ? reject(error) : resolve()))
        }),
      startTimedPublish: async (message, type, seconds) => {
        this.sendFrequency = seconds
        await this.sendMessage({ ...message }, type)
      },
      stopTimedPublish: () => this.stopTimedSend(),
      isTimedPublishing: () => this.sendTimeId !== null,
      deleteConnection: () => this.deleteConnection(this.record),
      reload: () => new Promise<void>((resolve) => this.$emit('reload', false, false, resolve)),
    }
  }

  /** Catches the message list up after the window was hidden while messages kept arriving. */
  private handleVisibilityChange() {
    if (document.hidden || !this.reloadOnVisible) return
    this.reloadOnVisible = false
    if (this.autoScroll === false) return
    this.loadMessages()
  }

  private mounted() {
    this.messageScroll = createMessageScroll(
      () => {
        const msgListRef = this.getMsgListRef()
        const msgListDOM = msgListRef?.$el
        if (msgListDOM) {
          msgListRef.loadSwitch = false
          try {
            msgListDOM.scrollTo({ top: msgListDOM.scrollHeight + SCROLL_HEIGHT_COMPENSATION, left: 0 })
            this.followingBottom = true
          } finally {
            msgListRef.loadSwitch = true
          }
        }
      },
      () => this.autoScroll !== false && this.followingBottom,
    )
    this.topbarResizeObserver = new ResizeObserver(() => this.setMessageListHeight())
    this.topbarResizeObserver.observe(this.$refs.connectionTopbar as HTMLElement)
    this.setMessageListHeight()
    window.addEventListener('resize', this.setMessageListHeight)
    document.addEventListener('visibilitychange', this.handleVisibilityChange)
  }

  private beforeDestroy() {
    this.isPageDestroyed = true
    this.messageScroll?.dispose()
    this.messageScroll = undefined
    this.topbarResizeObserver?.disconnect()
    if (this.setMessageListHeightFrame !== null) {
      window.cancelAnimationFrame(this.setMessageListHeightFrame)
      this.setMessageListHeightFrame = null
    }
    if (this.unreadFlushTimer) {
      window.clearTimeout(this.unreadFlushTimer)
      this.unreadFlushTimer = null
    }
    if (this.disconnectTimer !== null) {
      // Leaving the page must not leave a graceful disconnect waiting on a socket that never closes
      window.clearTimeout(this.disconnectTimer)
      this.disconnectTimer = null
      destroyClientTransport(this.client)
      tearDownMessagePipeline(this.client)
      tearDownClientListeners(this.client)
    }
    if (this.connectionView) {
      connectionBridge.unregister(this.connectionView)
      this.connectionView = null
    }
    ipcRenderer.removeAllListeners('searchContent')
    globalEventBus.off(AGENT_DATA_CHANGED, this.onAgentDataChanged)
    // The message listeners stay on the clients: leaving the page must not stop receiving and saving
    // messages. The next page instance rebinds them (see onMessageArrived).
    this.stopTimedSend()
    this.forceStopToReconnect()
    window.removeEventListener('resize', this.setMessageListHeight)
    document.removeEventListener('visibilitychange', this.handleVisibilityChange)
  }

  get activeSearchTerms() {
    const terms = []
    if (this.searchParams.payload && this.searchParams.payload.trim()) {
      terms.push(this.searchParams.payload.trim())
    }
    if (this.searchParams.topic && this.searchParams.topic.trim()) {
      terms.push(this.searchParams.topic.trim())
    }
    return terms
  }
}
</script>

<style lang="scss" scoped>
@import '~@/assets/scss/mixins.scss';

.connections-detail {
  .connections-topbar {
    border-bottom: 1px solid var(--color-border-default);
    .connections-info {
      background-color: var(--color-bg-normal);
      .topbar {
        @include flex-space-between;
        min-height: 60px;
        padding: 0 16px;
        border-bottom: 0px;
        -webkit-app-region: drag;
        a {
          -webkit-app-region: no-drag;
        }
      }
      .connection-head {
        display: flex;
        align-items: center;
        min-width: 0;
        h2.title-name {
          max-width: 200px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          margin-right: 12px;
          &.offline {
            color: var(--color-text-light);
          }
        }
        .connection-select {
          margin-right: 12px;
        }
        .icon-show-connections,
        .icon-collapse {
          font-size: 20px;
        }
        a.show-connections-button {
          color: var(--color-text-title);
          margin-right: 12px;
        }
        .icon-collapse {
          font-weight: bold;
        }
        .connection-message-count {
          margin-left: 12px;
          display: flex;
        }
        @include collapse-btn-transform(0deg, 180deg);
      }
      .connection-tail {
        flex-shrink: 0;
        margin-left: 12px;
        // Center the Agent pill and the icon buttons on the same line as the connection select
        display: flex;
        align-items: center;
        i {
          font-size: 20px;
          color: var(--color-text-title);
          font-weight: 400;
        }
        .remove-script-btn,
        .disconnect-btn,
        .stop-interval-btn {
          margin-right: 16px;
          i {
            color: var(--color-minor-red);
          }
        }
        .edit-btn,
        .connect-btn,
        .new-window-btn,
        .clear-history-btn {
          margin-right: 16px;
        }
        .edit-btn {
          &.disabled {
            cursor: not-allowed;
            color: var(--color-text-light);
          }
        }
      }
      .connection-info {
        padding: 0 16px;
      }
    }
    .connections-search {
      @include flex-space-between;
      padding: 13px 16px 12px 16px;
      height: auto;
      background-color: var(--color-bg-normal);
      ::v-deep .el-input .el-input__inner {
        background: var(--color-bg-primary);
      }
      .content-search {
        margin: 0 19px 0 20px;
      }
      .search-btn {
        color: var(--color-text-default);
        margin-right: 10px;
        .icon-search,
        .el-icon-loading {
          font-size: 18px;
          line-height: 32px;
        }
      }
      .el-icon-circle-close {
        font-size: 16px;
        color: var(--color-text-default);
      }
    }
  }

  .connections-detail-main {
    height: 100%;
    // No transition: padding/margin change here when the sidebar toggles, and
    // animating layout forces a full re-layout of the message list every frame.
    .connections-body {
      position: relative;
      .filter-bar {
        padding: 7px 16px;
        background: var(--color-bg-normal);
        border-bottom: 1px solid var(--color-border-default);
        box-shadow: #00000010 0px 2px 4px;
        position: fixed;
        right: 0;
        z-index: 1;
        // Repositions with top/left inline styles; animating them re-lays out the
        // message list on every frame (very costly without a GPU).
        .topic-filter {
          display: flex;
          flex: 1;
          min-width: 0;
          margin: 0 12px;
          .topic-filter-chip {
            display: inline-flex;
            align-items: center;
            max-width: 100%;
            height: 24px;
            padding: 0 2px 0 8px;
            border: 1px solid var(--color-border-default);
            border-radius: 12px;
            background: var(--color-bg-primary);
            color: var(--color-text-title);
            font-size: 12px;
          }
          .topic-filter-icon {
            flex-shrink: 0;
            width: 12px;
            height: 12px;
            margin-right: 6px;
            fill: none;
            stroke: var(--color-text-default);
            stroke-width: 1.5;
            stroke-linejoin: round;
          }
          .topic-filter-dot {
            flex-shrink: 0;
            width: 8px;
            height: 8px;
            margin-right: 6px;
            border-radius: 50%;
          }
          .clear-topic-filter {
            flex-shrink: 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 18px;
            height: 18px;
            margin-left: 4px;
            padding: 0;
            border: 0;
            border-radius: 50%;
            background: transparent;
            color: inherit;
            cursor: pointer;
            &:hover,
            &:focus-visible {
              background: var(--color-border-default);
            }
          }
        }
        .message-type {
          @include flex-space-between;
          .message-type-left {
            display: flex;
            align-items: center;
            gap: 12px;
            flex-shrink: 0;
          }
          .auto-scroll-control {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            white-space: nowrap;
            flex-shrink: 0;
            .auto-scroll-label {
              font-size: 12px;
              color: var(--color-text-default);
              cursor: pointer;
              user-select: none;
            }
          }
          .received-type-select {
            width: 88px;
            ::v-deep .el-input__inner {
              padding: 4px 10px;
            }
          }
        }
      }
    }
    .connections-footer {
      // Moves via margin-left when the sidebar toggles; a layout transition here
      // re-lays out the Monaco editor on every frame.
      position: fixed;
      width: inherit;
      bottom: 0;
      left: 0;
      right: 0;
      z-index: 3;
    }
  }
}
</style>

<style lang="scss">
// Rendered in poppers appended to body, outside this component's root.
.message-popover {
  .popover-item {
    margin-top: 10px;
    &:last-child {
      margin-bottom: 0px;
    }
    label,
    span {
      color: var(--color-text-default);
    }
    label {
      margin-right: 8px;
    }
  }
}
.el-select-group__title {
  padding-right: 20px;
  color: var(--color-text-light) !important;
  font-size: 13px;
  height: 34px;
  border-bottom: 1px solid var(--color-border-default);
}
</style>

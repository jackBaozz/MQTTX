<template>
  <div>
    <el-card
      shadow="never"
      class="subscriptions-list-view"
      :style="{
        top,
        left: leftValue,
      }"
    >
      <template #header>
        <div class="clearfix">
          <el-button
            class="btn el-button--outline new-subs-btn"
            icon="el-icon-plus"
            plain
            size="small"
            @click="openDialog"
          >
            {{ $t('connections.newSubscription') }}
          </el-button>
        </div>
      </template>
      <div
        v-for="(sub, index) in subsList"
        :key="index"
        :class="[
          'topics-item',
          {
            active: sub.topic === activeTopic,
            disabled: sub.disabled,
          },
        ]"
        :style="{
          background: `${sub.color}${TOPIC_TINT_ALPHA}`,
        }"
        @click="handleClickTopic(sub)"
        @contextmenu.prevent="handleContextMenu(sub, $event)"
      >
        <div
          :style="{
            background: sub.color,
          }"
          class="topics-color-line"
        ></div>
        <el-popover placement="top" trigger="hover" popper-class="topic-tooltip" :show-after="600">
          <div class="topic-tooltip-content">
            <div :class="{ invisible: copySuccess }">
              <p>Topic: {{ sub.topic }}</p>
              <p v-if="sub.subscriptionIdentifier">
                {{ $tc('connections.subscriptionIdentifier') }}: {{ sub.subscriptionIdentifier }}
              </p>
              <template v-if="Object.keys(sub.userProperties || {}).length">
                <p class="props-title">{{ $tc('connections.userProperties') }}:</p>
                <p
                  v-for="(prop, propIndex) in userPropertiesList(sub.userProperties || {})"
                  :key="propIndex"
                  class="prop-row"
                >
                  {{ prop.key }}:
                  <span :class="{ 'empty-value': prop.value === '' }">{{
                    prop.value === '' ? '(empty)' : prop.value
                  }}</span>
                </p>
              </template>
            </div>
            <p v-if="copySuccess" class="copied">{{ $tc('connections.topicCopied') }}</p>
          </div>
          <template #reference>
            <a
              href="javascript:;"
              class="topic"
              :style="{
                color: topicTextColor(sub.color, theme),
              }"
              @click.stop="copyTopic(sub.topic)"
            >
              {{ sub.alias || sub.topic }}
            </a>
          </template>
        </el-popover>
        <span class="qos">QoS {{ sub.qos }}</span>
        <a href="javascript:;" class="close" @click.stop="removeSubscription(sub)">
          <el-icon :class="unsubLoading ? 'el-icon-loading is-loading' : 'el-icon-close'">
            <el-icon-loading v-if="unsubLoading" />
            <el-icon-close v-else />
          </el-icon>
        </a>
      </div>
    </el-card>
    <contextmenu v-model:visible="showContextmenu" v-bind="contextmenuConfig">
      <a href="javascript:;" class="context-menu__item" @click="handleTopicEdit">
        <i class="iconfont icon-edit"></i>{{ $t('common.edit') }}
      </a>
      <a
        v-if="!getTopicDisabled()"
        href="javascript:;"
        class="context-menu__item danger"
        @click="setTopicDisabled(true)"
      >
        <el-icon class="el-icon-remove-outline"><el-icon-remove-outline /></el-icon>{{ $t('common.disable') }}
      </a>
      <a v-else href="javascript:;" class="context-menu__item" @click="setTopicDisabled(false)">
        <el-icon class="el-icon-circle-check"><el-icon-circle-check /></el-icon>{{ $t('common.enable') }}
      </a>
    </contextmenu>

    <!-- New subscription dialog -->
    <my-dialog
      :title="isEdit ? $t('connections.editSubscription') : $t('connections.newSubscription')"
      v-model:visible="showDialog"
      :confirmLoading="subLoading"
      :top="record.mqttVersion === '5.0' ? '32px' : '15vh'"
      width="530px"
      class="topic-dialog"
      @confirm="saveSubs"
      @close="resetSubs"
      @keyupEnter="saveSubs"
    >
      <el-popover
        popper-class="sub-info-popover"
        placement="top-start"
        :title="autoResub ? $t('connections.enabledAutoResub') : $t('connections.disabledAutoResub')"
        width="410"
        trigger="hover"
        :content="autoResub ? $t('connections.enabledAutoResubDesc') : $t('connections.disabledAutoResubDesc')"
      >
        <template #reference>
          <a href="javascript:;" class="sub-info-tooltip">
            <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
          </a>
        </template>
      </el-popover>
      <el-form ref="form" label-position="top" :model="subRecord" :rules="rules">
        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="Topic" prop="topic">
              <el-tooltip
                v-if="!isEdit && multiTopics"
                class="topic-info-tooltip"
                placement="top-start"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :content="$t('connections.topicTips')"
              >
                <a href="javascript:;" class="icon-oper">
                  <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
                </a>
              </el-tooltip>
              <el-input
                v-model="topicInput"
                type="textarea"
                placeholder="testtopic/#"
                @keydown.enter.prevent
                @keyup.enter.prevent
              >
              </el-input>
              <div v-if="topicHasWhitespace" class="topic-whitespace-hint">
                <span class="topic-whitespace-label">{{ $t('connections.topicWhitespaceHint') }}</span>
                <span class="topic-whitespace-marker">
                  <span
                    v-for="(part, index) in topicWhitespaceParts"
                    :key="index"
                    :class="{ 'space-marker': part.isSpace }"
                    >{{ part.text }}</span
                  >
                </span>
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="QoS" prop="qos">
              <span class="qos-tip">{{ $t(`connections.qos${subRecord.qos}`) }}</span>
              <el-select class="qos-select" v-model="subRecord.qos">
                <el-option v-for="qos in qosOption" :key="qos" :label="qos" :value="qos">
                  <span style="float: left">{{ qos }}</span>
                  <span style="float: right; color: #8492a6; font-size: 13px">{{ $t(`connections.qos${qos}`) }}</span>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="$t('connections.color')">
              <el-color-picker v-model="topicColor" size="small" color-format="hex" :predefine="predefineColors">
              </el-color-picker>
              <el-input v-model="topicColor" placeholder="#34c388">
                <template #suffix>
                  <el-icon class="el-icon-refresh" :title="$t('common.refresh')" @click="setColor">
                    <el-icon-refresh />
                  </el-icon>
                </template>
              </el-input>
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item :label="$t('connections.alias')">
              <el-tooltip
                v-if="!isEdit && multiTopics"
                class="topic-info-tooltip"
                placement="top-start"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :content="$t('connections.aliasTip')"
              >
                <a href="javascript:;" class="icon-oper">
                  <el-icon class="el-icon-warning-outline"><el-icon-warning-outline /></el-icon>
                </a>
              </el-tooltip>
              <el-input v-model.trim="subRecord.alias" type="textarea" @keydown.enter.prevent @keyup.enter.prevent>
              </el-input>
            </el-form-item>
          </el-col>
          <!-- MQTT 5.0 -->
          <template v-if="record.mqttVersion === '5.0'">
            <div class="topic-mqtt5">
              <el-col :span="24">
                <el-form-item
                  label-position="left"
                  label-width="180px"
                  :label="$t('connections.subscriptionIdentifier')"
                  prop="subscriptionIdentifier"
                >
                  <el-input type="number" v-model.number="subRecord.subscriptionIdentifier"> </el-input>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <el-form-item label-position="left" label-width="180px" :label="$t('connections.noLocal')" prop="nl">
                  <el-radio-group v-model="subRecord.nl">
                    <el-radio :value="true">true</el-radio>
                    <el-radio :value="false">false</el-radio>
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <el-form-item
                  label-position="left"
                  label-width="180px"
                  :label="$t('connections.retainAsPublished')"
                  prop="rap"
                >
                  <el-radio-group v-model="subRecord.rap">
                    <el-radio :value="true">true</el-radio>
                    <el-radio :value="false">false</el-radio>
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <el-form-item
                  label-position="left"
                  label-width="180px"
                  :label="$t('connections.retainHandling')"
                  prop="rh"
                >
                  <el-select v-model="subRecord.rh">
                    <el-option
                      v-for="retainOps in retainHandling"
                      :key="retainOps"
                      :label="retainOps"
                      :value="retainOps"
                    >
                    </el-option>
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <KeyValueEditor :title="$t('connections.userProperties')" v-model="subRecord.userProperties" />
              </el-col>
            </div>
          </template>
        </el-row>
      </el-form>
    </my-dialog>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { MqttClient, IClientSubscribeOptions } from 'mqtt'
import { mapActions, mapGetters } from 'vuex'
import cloneDeep from 'lodash/cloneDeep'
import { defineColors, getRandomColor, topicTextColor, TOPIC_TINT_ALPHA } from '@/utils/colors'
import MyDialog from '@/components/MyDialog.vue'
import Contextmenu from '@/components/Contextmenu.vue'
import KeyValueEditor from '@/components/KeyValueEditor.vue'
import useServices from '@/database/useServices'
import time from '@/utils/time'
import { getSubscriptionId } from '@/utils/idGenerator'
import getContextmenuPosition from '@/utils/getContextmenuPosition'
import { LeftValues } from '@/utils/styles'
import getErrorReason from '@/utils/mqttErrorReason'
import { hasPersistentSession, setSubscribeMQTT5Properties } from '@/utils/subscriptionUtils'

export default defineComponent({
  name: 'SubscriptionsList',
  components: {
    MyDialog,
    Contextmenu,
    KeyValueEditor,
  },
  props: {
    connectionId: {
      type: String,
      required: true,
    },
    record: {
      type: Object as PropType<ConnectionModel>,
      required: true,
    },
    activeTopic: {
      type: String,
      default: '',
    },
    top: {
      type: String,
      default: '40px',
    },
  },
  emits: ['onSubError', 'onClickTopic'],
  data() {
    return {
      topicTextColor,
      TOPIC_TINT_ALPHA,
      topicColor: '',
      showDialog: false,
      subRecord: {
        id: getSubscriptionId(),
        topic: 'testtopic/#',
        qos: 0,
        disabled: false,
        createAt: time.getNowDate(),
        alias: '',
        nl: false,
        rap: false,
        rh: 0,
        subscriptionIdentifier: undefined,
        userProperties: undefined,
      } as SubscriptionModel,
      retainHandling: [0, 1, 2] as RetainHandlingList,
      qosOption: [0, 1, 2] as QoSList,
      subsList: [] as SubscriptionModel[],
      copySuccess: false,
      subLoading: false,
      unsubLoading: false,
      showContextmenu: false,
      contextmenuConfig: {
        top: 0,
        left: 0,
      } as ContextmenuModel,
      isEdit: false,
      selectedTopic: null as SubscriptionModel | null,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      multiTopics: 'multiTopics',
      activeConnection: 'activeConnection',
      showConnectionList: 'showConnectionList',
      autoResub: 'autoResub',
      topicWhitespaceDetection: 'topicWhitespaceDetection',
    }),
    client(): Partial<MqttClient> {
      return this.activeConnection[this.connectionId]?.client || { connected: false }
    },
    rules() {
      return {
        topic: { required: true, message: this.$t('common.inputRequired') },
        qos: { required: true, message: this.$t('common.selectRequired') },
      }
    },
    topicInput: {
      get(): string {
        return this.subRecord.topic
      },
      set(value: string) {
        this.subRecord.topic = this.topicWhitespaceDetection ? value : value.trim()
      },
    },
    topicHasWhitespace(): boolean {
      return this.topicWhitespaceDetection && /\s/.test(this.subRecord.topic)
    },
    topicWhitespaceParts(): Array<{ text: string; isSpace: boolean }> {
      return Array.from(this.subRecord.topic).map((char) => {
        const isSpace = /\s/.test(char)
        return {
          text: isSpace ? '␣' : char,
          isSpace,
        }
      })
    },
    predefineColors(): string[] {
      return defineColors
    },
    leftValue(): string {
      return this.showConnectionList ? LeftValues.Show : LeftValues.Hide
    },
  },
  watch: {
    record(val: ConnectionModel) {
      if (val.id) {
        this.subsList = val.subscriptions
      }
    },
  },
  methods: {
    ...mapActions({
      changeSubs: 'CHANGE_SUBSCRIPTIONS',
    }),
    setColor() {
      this.topicColor = getRandomColor()
    },
    setNewSubscribeId() {
      this.subRecord.id = getSubscriptionId()
    },
    getSubForm() {
      return this.$refs.form as VueForm
    },
    getBorderColor(): string {
      let $index: number = this.subsList.length
      const lastSubs: SubscriptionModel = this.subsList[$index - 1]

      if ($index === 0) {
        return this.predefineColors[0]
      }
      const subIndex = this.predefineColors.findIndex((color) => color === lastSubs.color)
      if (this.predefineColors[subIndex + 1]) {
        $index = subIndex + 1
      } else {
        $index = 0
      }
      return this.predefineColors[$index]
    },
    openDialog() {
      if (!this.client || !this.client.connected) {
        this.$notify({
          title: this.$tc('connections.notConnect'),
          message: '',
          type: 'error',
          duration: 1500,
          offset: 30,
        })
        return false
      }
      this.resetSubs()
      this.setColor()
      this.setNewSubscribeId()
      this.isEdit = false
      this.showDialog = true
    },
    saveSubs(): void | boolean {
      this.subRecord.topic = this.subRecord.topic.replace(/[\r\n]+/g, '')
      this.subRecord.alias = this.subRecord.alias?.replace(/[\r\n]+/g, '') || ''
      const form = this.getSubForm()
      form.validate(async (valid: boolean) => {
        if (!valid) {
          return false
        }
        this.subLoading = true
        this.subRecord.color = this.topicColor || this.getBorderColor()
        if (!this.isEdit) {
          await this.subscribe(this.subRecord)
        } else {
          this.updateSub()
        }
      })
    },
    async resubscribe() {
      for (const sub of this.subsList) {
        this.$log.info(`Resubscription in progress for topic: ${sub.topic}`)
        this.subRecord = { ...sub }
        if (this.subRecord.disabled === false) {
          await this.subscribe(this.subRecord)
        }
      }
    },
    saveTopicToSubList(topic: string, qos: QoS, index?: number, aliasArr?: string[], id?: string): void {
      const existTopicIndex: number = this.subsList.findIndex((item: SubscriptionModel) => item.topic === topic)
      if (existTopicIndex !== -1) {
        // Re-subscribing an existing topic: sync the record with the options just sent to the broker
        const { nl, rap, rh, subscriptionIdentifier, userProperties } = this.subRecord
        Object.assign(this.subsList[existTopicIndex], { qos, nl, rap, rh, subscriptionIdentifier, userProperties })
      } else {
        let { topic: unuseTopic, id: recordID, color, alias, ...others } = this.subRecord
        if (index !== undefined && aliasArr !== undefined) {
          alias = aliasArr ? aliasArr[index] : alias
          if (index > 0) {
            color = getRandomColor()
            id = getSubscriptionId()
          }
        }
        this.subsList.push({
          topic,
          id: id ?? recordID,
          color,
          alias,
          ...others,
        })
      }
    },
    handleSubError(topic: string, qos: number) {
      const isAclSubFailed = (code: number) => {
        return [128, 135].includes(code)
      }

      const aclSubFailed = isAclSubFailed(qos)
      const errorReasonMsg = aclSubFailed ? `. ${this.$t('connections.aclSubFailed')}` : ''
      const errorReason = getErrorReason(this.record.mqttVersion as '3.1' | '3.1.1' | '5.0', qos)
      const errorMsg: string = this.$t('connections.subFailed', [topic, errorReason, qos]) + errorReasonMsg
      this.$emit('onSubError', errorMsg, `Topics: ${topic}`)
      this.$log.error(
        `Failed to subscribe: ${topic}, Error: ${errorReason} (Code: ${qos})${
          aclSubFailed ? '. Make sure the permissions are correct, and check MQTT broker ACL configuration' : ''
        }`,
      )
    },
    async subscribe(
      { topic, alias, qos, nl, rap, rh, subscriptionIdentifier, userProperties, disabled, id }: SubscriptionModel,
      isAuto?: boolean,
      enable?: boolean,
    ) {
      if (isAuto) {
        Object.assign(this.subRecord, {
          nl,
          rap,
          rh,
          topic,
          qos,
          subscriptionIdentifier,
          userProperties,
          disabled,
          color: getRandomColor(),
          // Automatic subscribes share `subRecord`, so a fresh id is needed for each new topic; otherwise
          // every topic would be persisted under the same primary key and overwrite the previous one
          id: id ?? getSubscriptionId(),
        })
      }
      let finish!: () => void
      const finished = new Promise<void>((resolve) => (finish = resolve))

      if (this.client.subscribe) {
        const topicsArr = this.multiTopics ? [...new Set(topic.split(','))].filter(Boolean) : topic
        const aliasArr = this.multiTopics ? alias?.split(',') : alias
        let properties: IClientSubscribeOptions['properties'] = undefined
        if (this.record.mqttVersion === '5.0') {
          properties = setSubscribeMQTT5Properties({ subscriptionIdentifier, userProperties })
        } else {
          nl = undefined
          rap = undefined
          rh = undefined
        }
        this.client.subscribe(topicsArr, { qos, nl, rap, rh, properties }, async (error, granted) => {
          this.subLoading = false
          if (error) {
            this.$emit('onSubError', error.toString(), `Topics: ${JSON.stringify(topicsArr)}`)
            this.$log.error(`Error subscribing to topic: ${error}`)
            finish()
            return false
          }
          const successSubscriptions: string[] = []
          if (!granted) {
            this.$log.error('Error subscribing to topic: granted empty')
          } else {
            granted.forEach((grant) => {
              if ([0, 1, 2].includes(grant.qos)) {
                successSubscriptions.push(grant.topic)
              } else {
                setTimeout(() => {
                  this.handleSubError(grant.topic, grant.qos)
                }, 0)
              }
            })
          }
          if (!successSubscriptions.length) {
            // Rejected grants report their error on a timer; callers expect the error before subscribe() resolves
            if (granted?.length) {
              setTimeout(finish, 0)
            } else {
              finish()
            }
            return false
          }
          if (enable) {
            this.subsList = this.setSubsDisable(topic, disabled)
            this.$log.info(`Enabled topic: ${topic}`)
          } else {
            if (!Array.isArray(topicsArr)) {
              this.saveTopicToSubList(topic, qos, undefined, undefined, id)
            } else {
              topicsArr.forEach((subTopic, index) => {
                if (successSubscriptions.includes(subTopic)) {
                  this.saveTopicToSubList(subTopic, qos, index, aliasArr as string[], id)
                }
              })
            }
            this.$log.info(`Saved topic: ${successSubscriptions}`)
          }
          await this.syncSubscriptions(this.subsList, true)
          successSubscriptions.length && this.$log.info(`Successfully subscribed to topic: ${successSubscriptions}`)
          finish()
        })
      }

      await finished
    },
    // Sync subscriptions list with persistent storage.
    async syncSubscriptions(subscriptions: SubscriptionModel[], closeDialog = false) {
      this.subsList = subscriptions
      // eslint-disable-next-line vue/no-mutating-props
      this.record.subscriptions = subscriptions
      if (this.record.id) {
        const { subscriptionService } = useServices()
        await subscriptionService.updateSubscriptions(this.record.id, this.record.subscriptions)
        this.changeSubs({ id: this.connectionId, subscriptions })
      }
      if (closeDialog) {
        this.showDialog = false
      }
    },
    async updateSub() {
      if (!this.selectedTopic) {
        this.subLoading = false
        return
      }
      const selectedTopic = this.selectedTopic
      const disabled = this.subRecord.disabled
      const res = await this.unsubscribe({ ...selectedTopic, disabled }, disabled)
      if (!res) {
        this.subLoading = false
        return
      }
      if (!disabled) {
        // subLoading is reset in the subscribe callback
        this.subscribe(this.subRecord)
        return
      }
      const updatedSubs = this.subsList.map((sub) => (sub.id === selectedTopic.id ? { ...this.subRecord } : sub))
      await this.syncSubscriptions(updatedSubs, true)
      this.subLoading = false
    },
    unsubscribe(row: SubscriptionModel, disable?: boolean): Promise<boolean> {
      return new Promise((resolve) => {
        if (!this.client || !this.client.connected) {
          this.$notify({
            title: this.$tc('connections.notConnect'),
            message: '',
            type: 'error',
            duration: 1500,
            offset: 30,
          })
          resolve(false)
          return false
        }
        this.unsubLoading = true
        const { topic, qos } = row
        if (this.client.unsubscribe) {
          this.client.unsubscribe(topic, { qos }, async (error) => {
            this.unsubLoading = false
            if (error) {
              this.$emit('onSubError', error.toString(), `Topic: ${topic}`)
              resolve(false)
              return false
            }
            if (this.record.id) {
              await this.removeLocalSubscription(row, disable)
              this.$log.info(`Unsubscribe topic: ${topic}`)
              resolve(true)
              return true
            }
            resolve(false)
            return false
          })
        } else {
          resolve(false)
        }
      })
    },
    // Remove or disable a subscription, also while disconnected unless the broker keeps it in a persistent session
    async removeSubscription(row: SubscriptionModel, disable?: boolean): Promise<boolean> {
      if (this.client?.connected) {
        return this.unsubscribe(row, disable)
      }
      if (hasPersistentSession(this.record)) {
        this.$notify({
          title: this.$tc('connections.persistentSessionUnsubscribe'),
          message: '',
          type: 'warning',
          duration: 1500,
          offset: 30,
        })
        return false
      }
      // A reconnecting client resubscribes its cached topics; this drops the topic and queues an UNSUBSCRIBE ahead of that
      if (this.client?.reconnecting && !this.client.disconnecting) {
        this.client.unsubscribe?.(row.topic)
      }
      await this.removeLocalSubscription(row, disable)
      return true
    },
    async removeLocalSubscription({ topic, disabled }: SubscriptionModel, disable?: boolean) {
      if (disable) {
        await this.syncSubscriptions(this.setSubsDisable(topic, disabled))
        this.$log.info(`Disabled topic: ${topic}`)
      } else {
        await this.syncSubscriptions(this.subsList.filter((sub: SubscriptionModel) => sub.topic !== topic))
        this.$log.info(`Removed topic: ${topic}`)
      }
    },
    resetSubs() {
      const form = this.getSubForm()
      form?.clearValidate()
      form?.resetFields()
      this.subLoading = false
      this.subRecord.topic = 'testtopic/#'
      this.subRecord.qos = 0
      this.subRecord.alias = ''
      this.subRecord.nl = false
      this.subRecord.rap = false
      this.subRecord.rh = 0
      this.subRecord.subscriptionIdentifier = undefined
      this.subRecord.userProperties = undefined
      this.subRecord.disabled = false
      this.selectedTopic = null
    },
    setSubsDisable(topic: string, disabled: boolean) {
      return this.subsList.map((sub: SubscriptionModel) => {
        if (sub.topic === topic) {
          sub.disabled = disabled
        }
        return sub
      })
    },
    copyTopic(topic: string) {
      this.$copyText(topic)
        .then(() => {
          this.onCopySuccess()
        })
        .catch(() => {})
    },
    onCopySuccess() {
      this.copySuccess = true
      setTimeout(() => {
        this.copySuccess = false
      }, 1500)
    },
    stopClick(): boolean {
      return true
    },
    handleClickTopic(item: SubscriptionModel) {
      if (item.disabled) return
      this.$emit('onClickTopic', item)
    },
    handleContextMenu(row: SubscriptionModel, event: MouseEvent) {
      if (!this.showContextmenu) {
        const { x, y } = getContextmenuPosition(event as MouseEvent, 110, 90)
        this.contextmenuConfig.left = x
        this.contextmenuConfig.top = y
        this.showContextmenu = true
        this.selectedTopic = row
      } else {
        this.showContextmenu = false
      }
    },
    handleTopicEdit() {
      this.showContextmenu = false
      if (!this.client || !this.client.connected) {
        this.$notify({
          title: this.$tc('connections.notConnect'),
          message: '',
          type: 'error',
          duration: 1500,
          offset: 30,
        })
        return
      }
      this.isEdit = true
      this.showDialog = true
      this.setColor()
      this.setNewSubscribeId()
      if (this.selectedTopic) {
        this.subRecord = cloneDeep(this.selectedTopic)
        this.topicColor = this.selectedTopic.color || getRandomColor()
      }
    },
    userPropertiesList(
      userProperties: NonNullable<SubscriptionModel['userProperties']>,
    ): { key: string; value: string }[] {
      return Object.entries(userProperties).flatMap(([key, value]) =>
        (Array.isArray(value) ? value : [value]).map((item) => ({ key, value: item })),
      )
    },
    getTopicDisabled() {
      return this.selectedTopic?.disabled
    },
    async setTopicDisabled(disable: boolean) {
      this.showContextmenu = false
      if (!this.selectedTopic) {
        return
      }
      if (disable) {
        await this.removeSubscription({ ...this.selectedTopic, disabled: true }, true)
        return
      }
      if (!this.client || !this.client.connected) {
        this.$notify({
          title: this.$tc('connections.notConnect'),
          message: '',
          type: 'error',
          duration: 1500,
          offset: 30,
        })
        return
      }
      this.selectedTopic.disabled = disable
      await this.subscribe(this.selectedTopic, false, true)
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/variable.scss';
@import '@/assets/scss/mixins.scss';

.subscriptions-list-view {
  position: fixed;
  z-index: 1;
  width: 230px;
  background: var(--color-bg-normal);
  border-radius: 0;
  top: 0;
  bottom: 0;
  padding-bottom: 42px;
  border-bottom: 0px;
  &.el-card {
    border-top: 0px;
    border-left: 0px;
  }
  .el-card__header {
    border-bottom: none;
    text-align: center;
    position: relative;
    padding: 12px 16px;
    .hide-btn {
      font-size: 20px;
      position: absolute;
      top: 15px;
      right: 0px;
    }
    .new-subs-btn {
      width: 100%;
      height: 36px;
      border-radius: 8px;
      border: 1px solid var(--color-main-green);
      color: var(--color-main-green);
      background: transparent;
      transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      &:hover {
        background: var(--color-light-green);
      }
      &:active {
        transform: scale(0.98);
      }
    }
  }
  .el-card__body {
    padding: 6px 16px;
    height: 100%;
    overflow-x: hidden;
    overflow-y: hidden;
    &:hover {
      overflow-y: overlay;
    }
    .topics-item {
      cursor: pointer;
      color: var(--color-text-title);
      padding: 0px 8px;
      height: 46px;
      line-height: 46px;
      margin-bottom: 8px;
      position: relative;
      top: 0px;
      clear: both;
      border-radius: 8px;
      -moz-user-select: none;
      -khtml-user-select: none;
      user-select: none;
      transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
      animation: subItem 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      box-shadow:
        0 1px 3px rgba(0, 0, 0, 0.06),
        0 1px 2px rgba(0, 0, 0, 0.04);
      &:hover {
        transform: translateX(2px);
        box-shadow:
          0 2px 6px rgba(0, 0, 0, 0.08),
          0 1px 3px rgba(0, 0, 0, 0.06);
      }
      &.active {
        background: var(--color-bg-dark) !important;
        box-shadow: none;
        .topic,
        .qos {
          color: var(--color-text-active) !important;
        }
        .topics-color-line {
          background: var(--color-text-active) !important;
        }
      }
      &.disabled {
        background: transparent !important;
        border: 1px solid var(--color-border-default);
        box-shadow: none;
        cursor: not-allowed;
        &:hover {
          transform: none;
          box-shadow: none;
        }
        .topic,
        .qos {
          color: var(--color-text-light) !important;
        }
        .topics-color-line {
          background: var(--color-border-default) !important;
        }
      }
      .topics-color-line {
        margin-right: 3px;
        display: inline-block;
        width: 4px;
        height: 24px;
        vertical-align: top;
        border-radius: 8px;
        position: relative;
        top: 50%;
        transform: translateY(-50%);
        transition: height 0.2s ease;
      }
      &:hover .topics-color-line {
        height: 32px;
      }
      &.active .topics-color-line,
      &.active:hover .topics-color-line {
        height: 24px;
      }
      .topic {
        max-width: calc(100% - 55px);
        margin-left: 5px;
        display: inline-block;
        white-space: nowrap;
        text-overflow: ellipsis;
        overflow: hidden;
      }
      .qos {
        float: right;
        color: var(--color-text-light);
      }
      .close {
        display: none;
        border-radius: 50%;
        background: var(--color-minor-red);
        position: absolute;
        right: -5px;
        top: -5px;
        width: 18px;
        height: 18px;
        text-align: center;
        line-height: 18px;
        transition: transform 0.15s ease;
        &:hover {
          transform: scale(1.1);
        }
        .el-icon-close,
        .el-icon-loading {
          color: var(--color-text-active);
          font-size: 10px;
        }
      }
      &:hover {
        .close {
          display: inline;
        }
      }
    }
  }
  @keyframes subItem {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
}
.el-dialog.topic-dialog {
  .el-dialog__header {
    padding-left: 44px;
  }
  .el-dialog__body {
    padding: 20px 20px 8px 20px;
    .el-form-item {
      margin-bottom: 22px;
    }
    .el-form-item--label-top .el-form-item__label {
      height: 40px;
      line-height: 40px;
      margin-bottom: 0;
    }
    .el-form-item--label-left .el-form-item__label {
      height: 32px;
      line-height: 32px;
      margin-bottom: 0;
    }
    .el-form-item__content {
      line-height: 32px;
    }
    .qos-tip {
      position: absolute;
      top: 0;
      right: 32px;
      z-index: 1;
      height: 32px;
      line-height: 32px;
      font-size: 14px;
      pointer-events: none;
    }
    .sub-info-tooltip {
      font-size: 14px;
      position: absolute;
      top: 0;
      left: 20px;
      height: 56px;
      display: inline-flex;
      align-items: center;
      color: var(--color-text-default);
      &:hover {
        color: var(--color-main-green);
      }
    }
    .qos-select {
      .el-input .el-input__inner,
      .el-select__wrapper {
        background: transparent;
      }
    }
    .el-color-picker {
      position: absolute;
      right: 0;
      top: -34px;
      width: 28px;
      height: 28px;
      .el-color-picker__trigger {
        width: 28px;
        height: 28px;
        padding: 3px;
      }
    }
    .topic-mqtt5 {
      display: contents;
      .el-form-item {
        margin-bottom: 8px;
        .el-form-item__label {
          text-align: left;
        }
        .el-form-item__content {
          min-height: 32px;
          line-height: 32px;
        }
        .el-radio-group {
          height: 32px;
          align-items: center;
        }
      }
      .key-value-editor {
        .input-prop textarea {
          min-height: 32px !important;
          padding: 5px 12px;
          line-height: 20px;
          font-size: 13px;
        }
      }
    }
    @include collapse-btn-icon;
    @include collapse-btn-transform(0deg, 180deg);
    .icon-oper {
      color: var(--color-text-default);
      position: absolute;
      right: 0;
      top: -40px;
      height: 40px;
      display: inline-flex;
      align-items: center;
      font-size: 14px;
      z-index: 1;
      &:hover {
        color: var(--color-main-green);
      }
    }
    .topic-whitespace-hint {
      position: relative;
      margin-top: 16px;
      padding: 12px 10px 8px;
      border: 1px dashed var(--color-border-default);
      border-radius: 6px;
      background: var(--color-bg-normal);
      color: var(--color-text-light);
      font-size: 11px;
      line-height: 14px;
      white-space: pre-wrap;
      word-break: break-word;

      .topic-whitespace-label {
        position: absolute;
        top: 4px;
        right: 8px;
        padding: 0 4px;
        background: var(--color-bg-normal);
        font-size: 12px;
        color: var(--color-text-light);
        opacity: 0.75;
      }

      .topic-whitespace-marker {
        display: block;
        margin-top: 10px;
        color: var(--color-text-default);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;

        .space-marker {
          color: var(--color-main-yellow);
          background: rgba(250, 173, 20, 0.18);
          border-radius: 2px;
          padding: 0 1px;
          font-weight: 600;
        }
      }
    }
  }
}
.topic-tooltip {
  color: var(--color-bg-normal);
  padding: 8px;
  font-size: $font-size--tips;
  background: var(--color-bg-popover);
  text-align: center;
  min-width: 120px;
  border-radius: 8px;
  .topic-tooltip-content {
    position: relative;
    max-width: 320px;
    text-align: left;
    p {
      margin: 0;
      overflow-wrap: anywhere;
      &.props-title {
        margin-top: 6px;
        opacity: 0.75;
      }
      &.prop-row {
        padding-left: 8px;
      }
    }
    .copied {
      position: absolute;
      top: 50%;
      left: 0;
      right: 0;
      transform: translateY(-50%);
      text-align: center;
    }
    .invisible {
      visibility: hidden;
    }
    .empty-value {
      font-style: italic;
      opacity: 0.75;
    }
  }
  .popper__arrow::after {
    bottom: 0px !important;
    border-top-color: var(--color-bg-popover) !important;
  }
}
.sub-info-popover {
  .el-popover__title {
    font-size: 14px;
  }
}
</style>

<!-- eslint-disable vue/no-mutating-props -->
<template>
  <div class="connection-info">
    <el-form ref="form" label-position="top" :model="connection" :rules="rules">
      <el-row :gutter="20">
        <el-col :span="8">
          <el-form-item :label="$t('connections.name')" prop="name">
            <el-input size="small" v-model="connection.name" :disabled="isClientConnected"></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="Client ID" prop="clientId">
            <el-tooltip
              placement="top"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :show-after="500"
              :offset="80"
              :content="$t('connections.clientIdWithTimeTip')"
            >
              <a
                href="javascript:;"
                class="icon-oper icon-client-time"
                @click="reverseClientIDWithTime"
                :class="{ 'icon-oper-active': clientIdWithTime }"
              >
                <el-icon class="el-icon-time"><el-icon-time /></el-icon>
              </a>
            </el-tooltip>
            <el-input size="small" v-model="connection.clientId" :disabled="isClientConnected">
              <template #suffix>
                <el-icon
                  :title="$t('common.refresh')"
                  class="el-icon-refresh"
                  :class="{ 'icon-oper-disable': isClientConnected }"
                  @click="refreshClientId"
                >
                  <el-icon-refresh />
                </el-icon>
              </template>
            </el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item :label="$t('connections.username')">
            <el-input size="small" v-model="connection.username" :disabled="isClientConnected"></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item :label="$t('connections.password')">
            <el-input
              size="small"
              :type="passwordVisible ? 'text' : 'password'"
              v-model="connection.password"
              :disabled="isClientConnected"
            >
              <template #suffix>
                <i
                  class="password-eye"
                  :class="{ 'is-visible': passwordVisible }"
                  :title="passwordVisible ? $t('connections.hidePassword') : $t('connections.showPassword')"
                  @click="togglePasswordVisible"
                >
                  <!-- Closed eye (default) is the open eye with a slash through it. -->
                  <svg v-if="!passwordVisible" class="eye-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.3"
                    />
                    <circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.3" />
                    <path d="M2.5 13.5l11-11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
                  </svg>
                  <svg v-else class="eye-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.3"
                    />
                    <circle cx="8" cy="8" r="2" fill="currentColor" />
                  </svg>
                </i>
              </template>
            </el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="Keep Alive">
            <el-input-number
              size="small"
              type="number"
              :min="0"
              v-model="connection.keepalive"
              controls-position="right"
              :disabled="isClientConnected"
            >
            </el-input-number>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item :label="connection.mqttVersion === '5.0' ? 'Clean Start' : 'Clean Session'">
            <el-checkbox v-model="connection.clean" :disabled="isClientConnected" border>{{
              connection.clean ? 'true' : 'false'
            }}</el-checkbox>
          </el-form-item>
        </el-col>
        <el-col v-if="isClientConnected" :span="24" class="batch-negotiation">
          {{ $t('connections.batchNegotiationLabel') }}: {{ $t(`connections.${batchNegotiation}`) }} ·
          {{ $t('connections.brokerMaximumPacketSize') }}: {{ maximumPacketSizeLabel }}
        </el-col>
        <el-col :span="24">
          <el-button
            v-if="!isClientConnected"
            class="btn connect"
            icon="CaretRight"
            type="primary"
            size="small"
            :loading="btnLoading"
            @click="connect"
          >
            {{ $t('connections.connectBtn') }}
          </el-button>
          <el-button
            v-else
            class="btn disconnect"
            icon="SwitchButton"
            type="danger"
            size="small"
            :loading="btnLoading"
            @click="disconnect"
          >
            {{ $t('connections.disconnectedBtn') }}
          </el-button>
          <el-button
            v-if="!isClientConnected && btnLoading"
            class="disconnect cancel btn"
            icon="Close"
            type="danger"
            size="small"
            @click="cancel"
          >
            {{ $t('common.cancel') }}
          </el-button>
        </el-col>
      </el-row>
    </el-form>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { mapGetters } from 'vuex'
import { getClientId } from '@/utils/idGenerator'
import { formatBytes } from '@/utils/formatter'
import useServices from '@/database/useServices'

export default defineComponent({
  name: 'ConnectionInfo',
  props: {
    connection: {
      type: Object as PropType<ConnectionModel>,
      required: true,
    },
    btnLoading: {
      type: Boolean,
      required: true,
    },
    clientConnected: {
      type: Boolean,
      required: true,
    },
    titleName: {
      type: String,
      required: true,
    },
    batchNegotiation: {
      type: String,
      default: undefined,
    },
    maximumPacketSize: {
      type: Number,
      default: undefined,
    },
  },
  emits: ['handleConnect', 'handleDisconnect', 'handleCancel'],
  data() {
    return {
      oldName: '',
      // Off by default: the password is masked until the user asks to see it.
      passwordVisible: false,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
    }),
    // Return the status of client connection
    isClientConnected(): boolean {
      return this.clientConnected
    },
    maximumPacketSizeLabel(): string {
      if (this.maximumPacketSize === undefined) return String(this.$t('connections.batchNotDeclared'))
      return formatBytes(this.maximumPacketSize)
    },
    rules(): Record<string, any> {
      return {
        name: [
          { required: true, message: this.$t('common.inputRequired') },
          { validator: this.validateName, trigger: 'blur' },
        ],
      }
    },
    vueForm(): VueForm {
      return this.$refs.form as VueForm
    },
    clientIdWithTime(): boolean {
      return Boolean(this.connection.clientIdWithTime)
    },
  },
  watch: {
    titleName: {
      immediate: true,
      handler(titleName: string) {
        this.handleNameChange(titleName)
      },
    },
  },
  methods: {
    handleNameChange(titleName: string) {
      this.oldName = titleName
      // The info panel is reused across connections: never carry a revealed
      // password over to the next connection the user switches to.
      this.passwordVisible = false
    },
    togglePasswordVisible() {
      // Suffix icons do not inherit the input's `disabled`, so gate it here.
      if (this.isClientConnected) return
      this.passwordVisible = !this.passwordVisible
    },
    // Reverse the status of clientIdWithTime.
    reverseClientIDWithTime() {
      // when the client connected, we should disable this icon event
      if (this.isClientConnected) {
        return
      }
      if (this.connection.clientIdWithTime === undefined) {
        // eslint-disable-next-line vue/no-mutating-props
        this.connection.clientIdWithTime = false
      }
      // eslint-disable-next-line vue/no-mutating-props
      this.connection.clientIdWithTime = !this.connection.clientIdWithTime
    },
    async validateName(_rule: FormRule, name: string, callBack: (error?: Error) => void) {
      const { connectionService } = useServices()
      if (name === this.oldName) {
        callBack()
        return
      }
      // One indexed existence query instead of pulling every connection row.
      const duplicate = await connectionService.existsName(name)
      if (duplicate) {
        callBack(new Error(this.$tc('connections.duplicateName')))
        return
      }
      callBack()
    },
    async connect(): Promise<void> {
      this.vueForm.validate(async (valid: boolean) => {
        if (!valid) {
          return false
        }
        const { connectionService } = useServices()
        if (this.connection.id) {
          const res = await connectionService.update(this.connection.id, this.connection)
          if (res) {
            this.$emit('handleConnect', this.connection)
          } else {
            const msgError = this.$tc('common.editfailed')
            this.$message.error(msgError)
            this.$log.error(msgError)
          }
        }
      })
    },
    disconnect() {
      // Disconnecting is not gated on the form; validating here used to run the
      // name rule (a full connection-table query) on every disconnect click.
      this.$emit('handleDisconnect', this.connection)
    },
    cancel() {
      this.$emit('handleCancel', this.connection)
    },
    refreshClientId() {
      // when the client connected, we should disable this icon event
      if (this.isClientConnected) {
        return
      }
      // eslint-disable-next-line vue/no-mutating-props
      this.connection.clientId = getClientId()
    },
  },
})
</script>

<style lang="scss">
.connection-info {
  user-select: none;
  padding-bottom: 5px;
  .el-form {
    position: relative;
    top: -10px;
    .el-form-item {
      margin-bottom: 5px;
      .el-form-item__label {
        padding: 0;
        height: 35px;
        line-height: 35px;
        margin-bottom: 0;
      }
      .el-form-item__content {
        position: relative;
        line-height: 35px;
        height: 35px;
      }
      // normal icon
      .icon-oper {
        color: var(--color-text-tips);
        line-height: 43px;
        transition: 0.2s color ease;
      }
      // icon active
      .icon-oper-active {
        color: var(--color-main-green);
      }
      // icon disable
      .icon-oper-disable {
        color: var(--color-text-default);
      }
      // Password visibility toggle: same palette as the other suffix icons,
      // green while the password is revealed so the state is obvious.
      .password-eye {
        color: var(--color-text-tips);
        cursor: pointer;
        // The suffix wrapper is pointer-events:none by default.
        pointer-events: auto;
        transition: 0.2s color ease;
        .eye-icon {
          width: 14px;
          height: 14px;
          vertical-align: -2px;
        }
        &:hover {
          color: var(--color-text-default);
        }
        &.is-visible {
          color: var(--color-main-green);
        }
      }
      .is-disabled .password-eye {
        color: var(--color-text-default);
        cursor: not-allowed;
      }
      // input disable
      .is-disabled > input {
        background: transparent;
      }
    }
    // adjust the position of the clientID timestamp element
    .icon-client-time {
      position: absolute;
      top: -35px;
      left: 60px;
      height: 35px;
      line-height: 35px;
      display: inline-flex;
      align-items: center;
    }

    .el-checkbox {
      border: 1px solid var(--color-border-default);
      padding: 4px 10px;
      height: 28px;
      width: 100%;
      .el-checkbox__label {
        font-size: 12px;
      }
    }
    .el-button.btn {
      margin-top: 6px;
      margin-bottom: 4px;
      float: right;
      color: #fff;
      border: none;
      padding: 8px 16px;
      box-shadow:
        #00000011 0px 1px 3px,
        #0000002e 0px 1px 2px;
      &.connect {
        background: var(--color-bg-btn-gradient);
        color: var(--color-action-foreground);
      }
    }
    .el-button.cancel {
      margin-right: 10px;
    }
    .el-form-item.is-success .el-input__wrapper,
    .el-form-item.is-success .el-input__inner,
    .el-form-item.is-success .el-input__inner:focus,
    .el-form-item.is-success .el-textarea__inner,
    .el-form-item.is-success .el-textarea__inner:focus {
      border: 1px solid var(--color-border-default);
    }
  }
  .batch-negotiation {
    color: var(--color-text-tips);
    font-size: 12px;
  }
}
</style>

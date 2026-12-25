<template>
  <div class="composer-wrap credential-prompt" @keydown.esc.stop.prevent="$emit('decide', 'deny')">
    <form class="approval composer" autocomplete="off" :aria-label="title" @submit.prevent="confirm">
      <div class="credential-body" @input="error = ''">
        <div class="credential-header">
          <div class="approval-head">
            <i class="dot" aria-hidden="true"></i>
            <strong class="text">{{ prompt.name || title }}</strong>
            <code dir="ltr">{{ prompt.endpoint }}</code>
          </div>
          <button
            v-if="section === 'password'"
            type="button"
            class="icon-btn"
            :aria-label="$t('settings.settings')"
            :title="$t('settings.settings')"
            @click="selectSection('login')"
          >
            <el-icon class="el-icon-setting"><el-icon-setting /></el-icon>
          </button>
          <div v-else-if="prompt.tls" class="credential-sections" role="group" :aria-label="title">
            <button
              v-for="(label, key) in sections"
              :key="key"
              type="button"
              class="btn"
              :aria-pressed="String(section === key)"
              @click="selectSection(key)"
            >
              {{ $t(label) }}
            </button>
          </div>
        </div>
        <div v-if="prompt.changes">{{ prompt.changes }}</div>
        <div v-if="prompt.changedBroker" role="alert">{{ $t('agent.credentials.changedBroker') }}</div>
        <div v-if="!prompt.tls" role="alert">{{ $t('agent.credentials.noTls') }}</div>
        <div v-else-if="needsConsent" role="alert">
          <label class="check">
            <input v-model="confirmedUnverified" type="checkbox" required />
            {{ $t('agent.credentials.confirmUnverified') }}
          </label>
        </div>
        <div v-else-if="!form.rejectUnauthorized" role="alert">{{ $t('agent.credentials.unverified') }}</div>

        <div v-if="section === 'certificates'" key="certificates" class="credential-files">
          <div v-for="field in files" :key="field">
            <button :id="'agent-' + field" type="button" class="btn" @click="chooseFile(field)">
              <el-icon class="el-icon-folder-opened"><el-icon-folder-opened /></el-icon>
              {{ $t('agent.credentials.' + field) }}
              <span v-if="form[field]">{{ fileName(form[field]) }}</span>
            </button>
            <button
              v-if="form[field]"
              type="button"
              class="icon-btn"
              :aria-label="$t('agent.attachments.remove') + ' ' + $t('agent.credentials.' + field)"
              @click="setFile(field, '')"
            >
              <el-icon class="el-icon-close"><el-icon-close /></el-icon>
            </button>
          </div>
        </div>
        <div v-else-if="section === 'advanced'" key="advanced" class="credential-fields tls-options">
          <label class="alpn">
            ALPN
            <input id="agent-alpn" v-model.trim="form.ALPNProtocols" autocomplete="off" spellcheck="false" />
          </label>
          <label class="check">
            <input v-model="form.rejectUnauthorized" type="checkbox" @change="confirmedUnverified = false" />
            {{ $t('agent.credentials.verifyServer') }}
          </label>
        </div>
        <div v-else key="login" class="credential-fields">
          <label v-if="section === 'login'" key="username">
            {{ $t('connections.username') }}
            <input id="agent-username" v-model="form.username" autocomplete="off" spellcheck="false" />
          </label>
          <div key="password" class="password-field">
            <div v-if="section === 'login'" class="password-label">
              <label for="agent-password">{{ $t('connections.password') }}</label>
              <label v-if="prompt.hasPassword" class="check">
                <input v-model="form.removePassword" type="checkbox" />
                {{ $t('agent.credentials.removePassword') }}
              </label>
            </div>
            <input
              id="agent-password"
              :class="{ 'password-only': section === 'password' }"
              :aria-label="$t('connections.password')"
              v-model="form.password"
              type="password"
              autocomplete="new-password"
              :disabled="form.removePassword"
              :placeholder="passwordPlaceholder"
            />
          </div>
        </div>
        <div v-if="error" role="alert">{{ error }}</div>
      </div>
      <div class="approval-actions">
        <span class="approval-meta">
          <el-icon class="el-icon-lock"><el-icon-lock /></el-icon>{{ $t('agent.credentialCard.private') }}
        </span>
        <button type="button" class="btn text" title="Esc" @click="$emit('decide', 'deny')">
          {{ $t('common.cancel') }}
        </button>
        <button type="submit" class="btn primary" :disabled="saveDisabled">
          {{ $t(prompt.editing ? 'common.save' : 'connections.newConnections') }}
          <span v-if="section === 'password'" class="kbd">↵</span>
        </button>
      </div>
    </form>
  </div>
</template>

<script lang="ts">
import crypto from 'crypto'
import path from 'path'
import { defineComponent, type PropType } from 'vue'
import type { CredentialPrompt } from '@/utils/ai/agent/credentialPrompt'
import { pickCertificateFile, readCertificateFile, readCertificates } from '@/utils/ai/agent/certificateFile'

type FileField = 'ca' | 'cert' | 'key'

const SECTIONS = {
  login: 'agent.credentials.login',
  certificates: 'connections.certificates',
  advanced: 'settings.advanced',
}

type SectionKey = keyof typeof SECTIONS | 'password'

export default defineComponent({
  name: 'AgentCredentialCard',
  props: {
    prompt: {
      type: Object as PropType<CredentialPrompt>,
      required: true,
    },
  },
  emits: ['decide'],
  data() {
    const { focus, initial, mqttVersion } = this.prompt
    let initialSection: SectionKey = 'login'
    if (focus === 'tls') initialSection = 'certificates'
    else if (focus === 'password' && (initial.username || mqttVersion === '5.0')) initialSection = 'password'

    return {
      files: ['ca', 'cert', 'key'] as FileField[],
      sections: SECTIONS,
      form: { ...this.prompt.initial },
      section: initialSection as SectionKey,
      error: '',
      picking: false,
      confirmedUnverified: false,
    }
  },
  computed: {
    title(): string {
      const key = this.prompt.focus === 'default' ? 'title' : this.prompt.focus + 'Title'
      return this.$tc('agent.credentials.' + key)
    },
    passwordPlaceholder(): string {
      if (this.form.removePassword) return ''
      if (this.section === 'password') return this.$tc('agent.credentials.newPassword')
      return this.prompt.hasPassword ? this.$tc('agent.credentials.keepPassword') : ''
    },
    filesChanged(): boolean {
      return this.files.some((key) => this.form[key] !== this.prompt.initial[key])
    },
    needsConsent(): boolean {
      return this.prompt.hasSavedCredentials && this.prompt.initial.rejectUnauthorized && !this.form.rejectUnauthorized
    },
    saveDisabled(): boolean {
      if (this.picking || (this.needsConsent && !this.confirmedUnverified)) return true
      const { initial, editing, changedBroker, previousName, changes } = this.prompt
      if (!editing || changedBroker || previousName || changes) return false
      const fields = Object.keys(initial) as (keyof typeof initial)[]
      return fields.every((key) => this.form[key] === initial[key])
    },
  },
  mounted() {
    const target = { default: 'username', password: 'password', tls: 'ca' }[this.prompt.focus]
    ;(this.$el as HTMLElement).querySelector<HTMLElement>('#agent-' + target)?.focus()
  },
  beforeUnmount() {
    this.form.password = ''
  },
  methods: {
    selectSection(section: keyof typeof SECTIONS) {
      this.section = section
      this.error = ''
    },
    fileName(file: string) {
      return path.basename(file)
    },
    setFile(field: FileField, value: string) {
      this.form[field] = value
      this.error = ''
    },
    async chooseFile(field: FileField) {
      if (this.picking) return
      this.picking = true
      try {
        const file = await pickCertificateFile(field)
        if (file) this.setFile(field, file)
      } catch {
        this.error = this.$tc('agent.credentials.fileError')
      } finally {
        this.picking = false
      }
    },
    validate(): string {
      const { username, password, removePassword } = this.form
      const usesPassword = !removePassword && (this.prompt.hasPassword || password)
      if (this.prompt.mqttVersion !== '5.0' && usesPassword && !username) {
        this.section = 'login'
        return this.$tc('agent.credentials.usernameRequired')
      }
      if (!this.filesChanged) return ''
      const error = this.validateFiles()
      if (error) this.section = 'certificates'
      return error
    },
    validateFiles(): string {
      const { ca, cert, key } = this.form
      if (Boolean(cert) !== Boolean(key)) return this.$tc('agent.credentials.pairRequired')
      try {
        if (ca) readCertificates(readCertificateFile(ca))
        if (!cert) return ''
        const [leaf] = readCertificates(readCertificateFile(cert))
        const privateKey = crypto.createPrivateKey(readCertificateFile(key))
        if (!leaf.checkPrivateKey(privateKey)) return this.$tc('agent.credentials.pairRequired')
      } catch {
        return this.$tc('agent.credentials.fileError')
      }
      return ''
    },
    confirm() {
      if (this.saveDisabled) return
      this.error = this.validate()
      if (this.error) return
      this.prompt.save(this.form, this.filesChanged)
      this.$emit('decide', 'once')
    },
  },
})
</script>

<style lang="scss">
.agent-panel .credential-prompt {
  display: flex;
  flex-direction: column;
  max-height: 65%;
  .approval {
    width: 100%;
    min-height: 0;
    gap: var(--agent-space-3);
    padding: var(--agent-space-3);
  }
  .credential-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--agent-space-3);
    overflow-y: auto;
    margin: -3px;
    padding: 3px;
    overflow-wrap: anywhere;
    font-size: 13px;
  }
  .credential-header,
  .approval-head {
    display: flex;
    flex-wrap: wrap;
    gap: var(--agent-space-2);
  }
  .credential-header {
    align-items: center;
    justify-content: space-between;
  }
  .approval-head code {
    color: var(--color-text-light);
    font-size: 12px;
  }
  .credential-sections {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 2px;
    background: var(--agent-chip-bg);
    border-radius: var(--agent-radius-sm);
    .btn {
      height: 24px;
      padding: 0 10px;
      border: 0;
      border-radius: var(--agent-radius-xs);
      color: var(--color-text-default);
      background: transparent;
      font-size: 12px;
      &:hover {
        color: var(--color-main-green);
      }
      &[aria-pressed='true'] {
        background: var(--color-bg-normal);
        color: var(--color-text-title);
        box-shadow: 0 1px 3px var(--color-shadow-card);
      }
    }
  }
  .credential-fields,
  .credential-files {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: var(--agent-space-3);
    align-items: center;
  }
  .credential-fields > label,
  .password-field {
    min-width: 0;
    display: grid;
    line-height: 18px;
    gap: 6px;
    color: var(--color-text-default);
    font-size: 12px;
  }
  .password-label {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--agent-space-1);
  }
  .credential-files,
  .tls-options {
    // Match the login fields so the section buttons stay under the pointer.
    min-height: 60px;
  }
  .tls-options {
    grid-auto-columns: minmax(0, 1fr) auto;
    column-gap: var(--agent-space-6);
    .alpn {
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      font-size: 13px;
    }
  }
  .credential-body .check {
    display: flex;
    align-items: center;
    gap: 6px;
    input {
      margin: 0;
      accent-color: var(--color-main-green);
    }
  }
  .tls-options .check {
    font-size: 13px;
  }
  input:not([type='checkbox']) {
    min-width: 0;
    border: 1px solid var(--color-border-default);
    border-radius: var(--agent-radius-sm);
    color: var(--color-text-title);
    background: var(--color-bg-normal);
    font: inherit;
    font-size: 13px;
    padding: 0 10px;
    height: 36px;
    &:focus {
      border-color: var(--color-main-green);
    }
    &.password-only {
      height: auto;
      padding: 2px 0;
      border: 0;
    }
  }
  .credential-files > div {
    display: flex;
    align-items: center;
    min-width: 0;
    .btn {
      flex: 1;
      min-height: 36px;
      height: auto;
      padding: 6px;
      white-space: normal;
      min-width: 0;
      justify-content: center;
    }
    span {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--color-text-light);
    }
  }
  .approval-actions {
    align-items: center;
    gap: var(--agent-space-1);
  }
  .approval-meta {
    margin-right: auto;
    gap: var(--agent-space-1);
    align-items: center;
  }
  .btn.primary:disabled {
    opacity: 0.5;
    cursor: default;
  }
  [role='alert'] {
    color: var(--color-minor-red);
  }
}

.agent-panel.is-narrow .credential-prompt {
  .credential-fields,
  .credential-files {
    grid-auto-flow: row;
    grid-auto-columns: minmax(0, 1fr);
  }
  .tls-options {
    min-height: 132px;
    align-content: center;
  }
}
</style>

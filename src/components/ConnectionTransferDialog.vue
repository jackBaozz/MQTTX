<template>
  <my-dialog
    :title="dialogTitle"
    v-model:visible="showDialog"
    class="connection-transfer-dialog"
    :width="dialogWidth"
    :confirmLoading="confirmLoading"
    :confirmBtnText="confirmBtnText"
    :btnDisabled="isConfirmDisabled"
    append-to-body
    @confirm="handleConfirm"
    @close="resetState"
  >
    <!-- Export mode -->
    <div v-if="mode === 'export'" class="transfer-export-body">
      <el-alert
        v-if="includeSecrets && !encrypt"
        class="transfer-alert"
        type="warning"
        show-icon
        :closable="false"
        :title="$t('connections.pkgPlaintextSecretWarning')"
      />

      <div v-if="isSingleConnectionExport" class="single-connection-card">
        <template v-if="singleExportConnection">
          <i class="iconfont icon-connections single-connection-icon"></i>
          <div class="single-connection-info">
            <div class="single-connection-name" :title="singleExportConnection.name">
              {{ singleExportConnection.name }}
            </div>
            <div class="single-connection-meta">
              {{ singleExportConnection.host }}:{{ singleExportConnection.port }} · {{ $t('connections.pkgColSubs') }}:
              {{ singleExportConnection.subscriptions ? singleExportConnection.subscriptions.length : 0 }}
            </div>
          </div>
        </template>
      </div>

      <ConnectionPackageTree
        v-else
        ref="exportTree"
        :tree-data="exportTreeData"
        :checked-keys="exportInitialCheckedKeys"
        @change="onExportSelectionChange"
      />

      <div class="transfer-options">
        <div class="option-row">
          <span class="option-label">{{ $t('connections.pkgIncludeSecrets') }}</span>
          <el-switch v-model="includeSecrets" />
        </div>
        <div class="option-row">
          <span class="option-label">
            {{ $t('connections.pkgIncludeCertificates') }}
            <el-tooltip
              placement="top"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :show-after="400"
              :content="$t('connections.pkgIncludeCertificatesTip')"
            >
              <el-icon class="el-icon-warning-outline option-tip-icon"><el-icon-warning-outline /></el-icon>
            </el-tooltip>
          </span>
          <el-switch v-model="includeCertificates" />
        </div>
        <div class="option-row">
          <span class="option-label">{{ $t('connections.pkgIncludeDrafts') }}</span>
          <el-switch v-model="includeDrafts" />
        </div>
        <div class="option-row">
          <span class="option-label">{{ $t('connections.pkgEncryptWithPassphrase') }}</span>
          <el-switch v-model="encrypt" />
        </div>
      </div>

      <div v-if="encrypt" class="passphrase-panel">
        <el-form label-position="left" label-width="120px" size="small">
          <el-form-item :label="$t('connections.pkgPassphrase')">
            <el-input v-model="passphrase" type="password" show-password autocomplete="new-password" />
          </el-form-item>
          <el-form-item :label="$t('connections.pkgPassphraseConfirm')">
            <el-input v-model="confirmPassphrase" type="password" show-password autocomplete="new-password" />
          </el-form-item>
        </el-form>
        <el-alert
          class="transfer-alert"
          type="info"
          show-icon
          :closable="false"
          :title="$t('connections.pkgPassphraseLostWarning')"
        />
      </div>
    </div>

    <!-- Import mode -->
    <div v-else class="transfer-import-body">
      <div class="file-picker-row">
        <el-input v-model="importFilePath" size="small" readonly :placeholder="$t('connections.pkgChooseFile')" />
        <el-button size="small" icon="el-icon-folder-opened" @click="chooseImportFile">
          {{ $t('connections.pkgChooseFile') }}
        </el-button>
      </div>

      <el-alert
        v-if="importErrorMessage"
        class="transfer-alert"
        :type="importErrorType"
        show-icon
        :closable="false"
        :title="importErrorMessage"
      />

      <!-- Encrypted envelope passphrase prompt -->
      <div v-if="pendingEncryptedEnvelope && !parsedPackage" class="decrypt-panel">
        <el-alert
          class="transfer-alert"
          type="info"
          show-icon
          :closable="false"
          :title="
            $t('connections.pkgEncryptedNotice', {
              connections: pendingEncryptedEnvelope.counts.connections,
              subscriptions: pendingEncryptedEnvelope.counts.subscriptions,
            })
          "
        />
        <div class="decrypt-row">
          <el-input
            v-model="decryptPassphrase"
            size="small"
            type="password"
            show-password
            :placeholder="$t('connections.pkgPassphrase')"
            @keyup.enter="decryptPendingPackage"
          />
          <el-button
            size="small"
            type="primary"
            :disabled="!decryptPassphrase"
            :loading="decrypting"
            @click="decryptPendingPackage"
          >
            {{ $t('connections.pkgDecryptBtn') }}
          </el-button>
        </div>
      </div>

      <!-- Decrypted/validated package preview -->
      <template v-if="parsedPackage">
        <div class="import-toolbar">
          <el-input
            v-model="importSearchKeyword"
            size="small"
            clearable
            prefix-icon="el-icon-search"
            class="import-search"
            :placeholder="$t('connections.pkgImportSearchPlaceholder')"
          />
          <span class="import-summary">
            {{
              $t('connections.pkgImportSummary', {
                selected: selectedCount,
                total: previewRows.length,
                added: addCount,
                overwritten: overwriteCount,
              })
            }}
          </span>
        </div>

        <div v-if="addCount > 0 || overwriteCount > 0" class="import-options-row">
          <el-checkbox v-if="addCount > 0" v-model="regenerateClientId">
            {{ $t('connections.pkgRegenerateClientId') }}
          </el-checkbox>
          <el-checkbox v-if="overwriteCount > 0" v-model="clearMessagesOnOverwrite">
            {{ $t('connections.pkgClearMessagesOnOverwrite') }}
          </el-checkbox>
        </div>

        <el-alert
          v-if="hasBlockedRows"
          class="transfer-alert"
          type="error"
          show-icon
          :closable="false"
          :title="$t('connections.pkgBlockedHint')"
        />

        <el-table
          :data="filteredPreviewRows"
          row-key="sourceId"
          size="small"
          max-height="300"
          border
          class="preview-table"
        >
          <el-table-column width="44" align="center">
            <template #header>
              <el-checkbox
                :model-value="allVisibleSelected"
                :indeterminate="isVisibleIndeterminate"
                :disabled="filteredPreviewRows.length === 0"
                @change="toggleSelectAllVisible"
              />
            </template>
            <template #default="{ row }">
              <el-checkbox :model-value="row.selected" @change="toggleRowSelection(row.sourceId, $event)" />
            </template>
          </el-table-column>
          <el-table-column :label="$t('connections.pkgColName')" min-width="135" show-overflow-tooltip>
            <template #default="{ row }">
              <span>{{ row.action === 'add' && row.resolvedName !== row.name ? row.resolvedName : row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column :label="$t('connections.pkgColEndpoint')" min-width="145" show-overflow-tooltip>
            <template #default="{ row }">{{ row.host }}:{{ row.port }}</template>
          </el-table-column>
          <el-table-column prop="subscriptionCount" :label="$t('connections.pkgColSubs')" width="60" align="center" />
          <el-table-column :label="$t('connections.pkgColAction')" width="76" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="actionTagType(row.action)">{{ actionLabel(row.action) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="$t('connections.pkgColMatch')" width="100" show-overflow-tooltip>
            <template #default="{ row }">{{ row.matchReason || '—' }}</template>
          </el-table-column>
          <el-table-column :label="$t('connections.pkgColNotice')" min-width="200" show-overflow-tooltip>
            <template #default="{ row }">
              <span :class="{ 'notice-danger': row.action === 'blocked' }">{{ formatWarnings(row) }}</span>
            </template>
          </el-table-column>
        </el-table>
      </template>

      <el-dialog
        width="50%"
        :title="$t('settings.importProgress')"
        :close-on-click-modal="false"
        v-model="progressVisible"
        append-to-body
      >
        <el-progress :percentage="progressPercentage" color="var(--color-main-green)" />
      </el-dialog>
    </div>
  </my-dialog>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { mapGetters } from 'vuex'
import fs from 'fs'
import { ipcRenderer } from 'electron'
import { dialog } from '@electron/remote'
import moment from 'moment'
import MyDialog from './MyDialog.vue'
import ConnectionPackageTree from './ConnectionPackageTree.vue'
import useServices from '@/database/useServices'
import { sortConnectionTree } from '@/utils/connections'
import { emitAgentDataChanged } from '@/utils/ai/agent/agentEvents'
import {
  ConnectionPackage,
  EncryptedConnectionPackage,
  detectPackageFormat,
  normalizePackageForWire,
  parsePackage,
  serializePackage,
} from '@/utils/connectionPackage'
import { ConnectionPackageCryptoError, decryptPackage, encryptPackage } from '@/utils/connectionPackageCrypto'
import { ImportPreviewRow, PreviewAction } from '@/utils/connectionPackageMatch'

export type TransferDialogMode = 'export' | 'import'

export const buildExportFilename = (encrypted: boolean, now: Date = new Date(), connectionName?: string): string => {
  const stamp = moment(now).format('YYYYMMDD-HHmmss')
  const suffix = encrypted ? '-encrypted.mqttx.json' : '.mqttx.json'
  if (connectionName !== undefined) {
    const safeName = connectionName
      .replace(/[/\\?%*:|"<>]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 48)
    if (safeName) {
      return `${safeName}-${stamp}${suffix}`
    }
  }
  return `mqttx-connections-${stamp}${suffix}`
}

export type PassphraseValidationError = 'empty' | 'whitespace' | 'mismatch' | null

export const validateExportPassphrase = (passphrase: string, confirmPassphrase: string): PassphraseValidationError => {
  if (!passphrase) return 'empty'
  if (/\s/.test(passphrase) || /\s/.test(confirmPassphrase)) return 'whitespace'
  if (passphrase !== confirmPassphrase) return 'mismatch'
  return null
}

export const getActiveConnectionIds = (activeConnection: ActiveConnection): string[] =>
  Object.entries(activeConnection || {})
    .filter(
      ([, entry]) =>
        entry?.connected === true || Boolean(entry?.client?.connected) || Boolean(entry?.client?.reconnecting),
    )
    .map(([id]) => id)

export const getDefaultSelectedImportIds = (rows: ImportPreviewRow[]): string[] =>
  rows.filter((row) => row.action === 'add').map((row) => row.sourceId)

export const filterPreviewRows = (rows: ImportPreviewRow[], keyword: string): ImportPreviewRow[] => {
  const query = keyword.trim().toLowerCase()
  if (!query) return rows
  return rows.filter((row) => {
    const endpoint = `${row.host}:${row.port}`.toLowerCase()
    return (
      row.name.toLowerCase().includes(query) ||
      row.resolvedName.toLowerCase().includes(query) ||
      endpoint.includes(query) ||
      (row.clientId ?? '').toLowerCase().includes(query)
    )
  })
}

export const toggleVisibleSelection = (
  currentSelectedIds: string[],
  visibleRows: ImportPreviewRow[],
  checked: boolean,
): string[] => {
  const visibleIds = new Set(visibleRows.map((row) => row.sourceId))
  if (checked) {
    const result = currentSelectedIds.slice()
    const existing = new Set(result)
    for (const row of visibleRows) {
      if (!existing.has(row.sourceId)) {
        existing.add(row.sourceId)
        result.push(row.sourceId)
      }
    }
    return result
  }
  return currentSelectedIds.filter((id) => !visibleIds.has(id))
}

const collectAllIds = (nodes: ConnectionModelTree[]): string[] => {
  const ids: string[] = []
  const visit = (items: ConnectionModelTree[]) => {
    for (const item of items) {
      if (item.id) ids.push(item.id)
      if (item.isCollection && Array.isArray(item.children)) {
        visit(item.children)
      }
    }
  }
  visit(nodes)
  return ids
}

export default defineComponent({
  name: 'ConnectionTransferDialog',
  components: {
    MyDialog,
    ConnectionPackageTree,
  },
  props: {
    visible: {
      type: Boolean,
      default: false,
    },
    mode: {
      type: String as PropType<TransferDialogMode>,
      default: 'export',
    },
    preselectConnectionId: {
      type: String,
      default: undefined,
    },
  },
  emits: ['imported', 'update:visible'],
  data() {
    return {
      showDialog: this.visible,
      confirmLoading: false,
      // Export state
      singleExportConnection: null as ConnectionModel | null,
      exportTreeData: [] as ConnectionModelTree[],
      exportInitialCheckedKeys: [] as string[],
      exportSelectedConnectionIds: [] as string[],
      includeSecrets: true,
      includeCertificates: true,
      includeDrafts: true,
      encrypt: false,
      passphrase: '',
      confirmPassphrase: '',
      // Import state
      importFilePath: '',
      importErrorMessage: '',
      importErrorType: 'error' as 'warning' | 'error',
      pendingEncryptedEnvelope: null as EncryptedConnectionPackage | null,
      decryptPassphrase: '',
      decrypting: false,
      parsedPackage: null as ConnectionPackage | null,
      importSearchKeyword: '',
      regenerateClientId: true,
      clearMessagesOnOverwrite: false,
      importSelectedConnectionIds: [] as string[],
      previewRows: [] as ImportPreviewRow[],
      previewRevision: 0,
      previewPending: false,
      progressVisible: false,
      importProgress: 0,
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
      activeConnection: 'activeConnection',
    }),
    isSingleConnectionExport(): boolean {
      return this.mode === 'export' && Boolean(this.preselectConnectionId)
    },
    dialogWidth(): string {
      if (this.mode === 'import') return '820px'
      return this.isSingleConnectionExport ? '480px' : '600px'
    },
    dialogTitle(): string {
      return this.$t(this.mode === 'export' ? 'connections.pkgExportTitle' : 'connections.pkgImportTitle') as string
    },
    confirmBtnText(): string {
      return this.$t(this.mode === 'export' ? 'connections.pkgExportBtn' : 'connections.pkgImportBtn') as string
    },
    filteredPreviewRows(): ImportPreviewRow[] {
      return filterPreviewRows(this.previewRows, this.importSearchKeyword)
    },
    selectedCount(): number {
      return this.importSelectedConnectionIds.length
    },
    addCount(): number {
      return this.previewRows.filter((row) => row.action === 'add').length
    },
    overwriteCount(): number {
      return this.previewRows.filter((row) => row.action === 'overwrite').length
    },
    allVisibleSelected(): boolean {
      return this.filteredPreviewRows.length > 0 && this.filteredPreviewRows.every((row) => row.selected)
    },
    isVisibleIndeterminate(): boolean {
      return this.filteredPreviewRows.some((row) => row.selected) && !this.allVisibleSelected
    },
    hasBlockedRows(): boolean {
      return this.previewRows.some((row) => row.action === 'blocked')
    },
    progressPercentage(): number {
      return Number((this.importProgress * 100).toFixed(1))
    },
    isConfirmDisabled(): boolean {
      if (this.mode === 'export') {
        return this.exportSelectedConnectionIds.length === 0
      }
      if (!this.parsedPackage || this.previewPending || !this.previewRows.length || this.confirmLoading) return true
      if (this.hasBlockedRows) return true
      if (this.importSelectedConnectionIds.length === 0) return true
      return false
    },
  },
  watch: {
    async visible(val: boolean) {
      this.showDialog = val
      if (val && this.mode === 'export') {
        await this.loadExportTarget()
      }
    },
  },
  methods: {
    async loadExportTarget() {
      try {
        if (this.isSingleConnectionExport) {
          this.exportTreeData = []
          this.exportInitialCheckedKeys = []
          this.singleExportConnection = null
          this.exportSelectedConnectionIds = []
          const { connectionService } = useServices()
          const conn = await connectionService.get(this.preselectConnectionId!, { remember: false })
          this.singleExportConnection = conn ?? null
          this.exportSelectedConnectionIds = conn?.id ? [conn.id] : []
          return
        }
        this.singleExportConnection = null
        const { collectionService } = useServices()
        const treeData = ((await collectionService.getAll()) ?? []) as ConnectionModelTree[]
        const sortRecursive = (items: ConnectionModelTree[]) => {
          items.forEach((item) => {
            if (item.isCollection && Array.isArray(item.children)) {
              sortRecursive(item.children)
            }
          })
          sortConnectionTree(items)
        }
        sortRecursive(treeData)
        this.exportTreeData = treeData
        const allKeys = collectAllIds(treeData)
        this.exportInitialCheckedKeys = allKeys
        this.exportSelectedConnectionIds = this.collectConnectionIds(treeData)
      } catch (err) {
        this.$message.error(err instanceof Error ? err.message : String(err))
      }
    },
    collectConnectionIds(nodes: ConnectionModelTree[]): string[] {
      const ids: string[] = []
      const visit = (items: ConnectionModelTree[]) => {
        for (const item of items) {
          if (item.isCollection && Array.isArray(item.children)) {
            visit(item.children)
          } else if (item.id) {
            ids.push(item.id)
          }
        }
      }
      visit(nodes)
      return ids
    },
    onExportSelectionChange(payload: { connectionIds: string[] }) {
      this.exportSelectedConnectionIds = payload.connectionIds
    },
    toggleRowSelection(sourceId: string, checked: boolean | string | number) {
      if (checked) {
        if (!this.importSelectedConnectionIds.includes(sourceId)) {
          this.importSelectedConnectionIds = [...this.importSelectedConnectionIds, sourceId]
        }
      } else {
        this.importSelectedConnectionIds = this.importSelectedConnectionIds.filter((id) => id !== sourceId)
      }
      this.refreshPreview()
    },
    toggleSelectAllVisible(checked: boolean | string | number) {
      this.importSelectedConnectionIds = toggleVisibleSelection(
        this.importSelectedConnectionIds,
        this.filteredPreviewRows,
        Boolean(checked),
      )
      this.refreshPreview()
    },
    async handleConfirm() {
      if (this.mode === 'export') {
        await this.handleExport()
      } else {
        await this.handleImport()
      }
    },
    async handleExport() {
      if (this.exportSelectedConnectionIds.length === 0) {
        this.$message.warning(this.$t('connections.pkgSelectAtLeastOne') as string)
        return
      }
      if (this.encrypt) {
        const error = validateExportPassphrase(this.passphrase, this.confirmPassphrase)
        if (error === 'empty') {
          this.$message.warning(this.$t('connections.pkgPassphraseRequired') as string)
          return
        }
        if (error === 'whitespace') {
          this.$message.warning(this.$t('connections.pkgPassphraseNoWhitespace') as string)
          return
        }
        if (error === 'mismatch') {
          this.$message.warning(this.$t('connections.pkgPassphraseMismatch') as string)
          return
        }
      }

      this.confirmLoading = true
      try {
        const { connectionTransferService } = useServices()
        const pkg = await connectionTransferService.buildConnectionPackage(this.exportSelectedConnectionIds, {
          includeSecrets: this.includeSecrets,
          includeCertificates: this.includeCertificates,
          includeDrafts: this.includeDrafts,
        })
        const payload = this.encrypt
          ? JSON.stringify(encryptPackage(pkg, this.passphrase), null, 2)
          : serializePackage(pkg)
        const filename = buildExportFilename(
          this.encrypt,
          undefined,
          this.isSingleConnectionExport ? this.singleExportConnection?.name : undefined,
        )
        const result: { status: 'saved' | 'cancelled' | 'error'; filePath?: string; error?: string } =
          await ipcRenderer.invoke('exportConnectionPackage', { filename, payload })

        if (result.status === 'saved') {
          this.$message.success(this.$t('connections.pkgExportSuccess') as string)
          this.resetState()
        } else if (result.status === 'error') {
          this.$message.error(
            this.$t('connections.pkgExportFailed', { error: result.error || 'Unknown error' }) as string,
          )
        }
      } catch (err) {
        this.$message.error(
          this.$t('connections.pkgExportFailed', {
            error: err instanceof Error ? err.message : String(err),
          }) as string,
        )
      } finally {
        this.confirmLoading = false
      }
    },
    async chooseImportFile() {
      try {
        const result = await dialog.showOpenDialog({
          properties: ['openFile'],
          filters: [
            { name: 'MQTTX Connection Package', extensions: ['json'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        })
        if (result.canceled || !result.filePaths.length) return
        const filePath = result.filePaths[0]
        await this.loadImportFile(filePath)
      } catch (err) {
        this.setImportError(err instanceof Error ? err.message : String(err), 'error')
      }
    },
    async loadImportFile(filePath: string) {
      const revision = ++this.previewRevision
      this.previewPending = false
      this.importFilePath = filePath
      this.importErrorMessage = ''
      this.pendingEncryptedEnvelope = null
      this.decryptPassphrase = ''
      this.parsedPackage = null
      this.importSearchKeyword = ''
      this.previewRows = []
      this.importSelectedConnectionIds = []

      let parsed: unknown
      try {
        const raw = await fs.promises.readFile(filePath, 'utf8')
        if (revision !== this.previewRevision) return
        parsed = JSON.parse(raw)
      } catch (err) {
        this.setImportError(
          `${this.$t('connections.readFileErr')} ${err instanceof Error ? err.message : String(err)}`,
          'error',
        )
        return
      }

      const kind = detectPackageFormat(parsed)
      if (kind === 'legacy-backup') {
        this.setImportError(this.$t('connections.pkgLegacyBackupNotice') as string, 'warning')
        return
      }
      if (kind === 'unsupported-version') {
        this.setImportError(this.$t('connections.pkgUnsupportedVersion') as string, 'error')
        return
      }
      if (kind === 'unknown') {
        this.setImportError(this.$t('connections.pkgUnrecognizedFormat') as string, 'error')
        return
      }
      if (kind === 'encrypted-connection-package') {
        this.pendingEncryptedEnvelope = parsed as EncryptedConnectionPackage
        return
      }

      try {
        const pkg = parsePackage(parsed)
        await this.activateParsedPackage(pkg)
      } catch (err) {
        this.setImportError(err instanceof Error ? err.message : String(err), 'error')
      }
    },
    async decryptPendingPackage() {
      if (!this.pendingEncryptedEnvelope || !this.decryptPassphrase) return
      this.decrypting = true
      this.importErrorMessage = ''
      try {
        const pkg = decryptPackage(this.pendingEncryptedEnvelope, this.decryptPassphrase)
        this.pendingEncryptedEnvelope = null
        this.decryptPassphrase = ''
        await this.activateParsedPackage(pkg)
      } catch (err) {
        if (err instanceof ConnectionPackageCryptoError && err.code === 'DECRYPTION_FAILED') {
          this.setImportError(this.$t('connections.pkgDecryptFailed') as string, 'error')
        } else {
          this.setImportError(err instanceof Error ? err.message : String(err), 'error')
        }
      } finally {
        this.decrypting = false
      }
    },
    async activateParsedPackage(pkg: ConnectionPackage) {
      const revision = ++this.previewRevision
      this.parsedPackage = pkg
      this.importSearchKeyword = ''
      this.regenerateClientId = true
      this.clearMessagesOnOverwrite = false
      try {
        const { connectionTransferService } = useServices()
        const wirePkg = normalizePackageForWire(pkg)
        const initialPreview = await connectionTransferService.previewImport(wirePkg, 'overwrite', {
          activeConnectionIds: getActiveConnectionIds(this.activeConnection),
        })
        if (revision !== this.previewRevision) return
        this.importSelectedConnectionIds = getDefaultSelectedImportIds(initialPreview)
        await this.refreshPreview()
      } catch (err) {
        this.setImportError(err instanceof Error ? err.message : String(err), 'error')
      }
    },
    async refreshPreview() {
      const revision = ++this.previewRevision
      if (!this.parsedPackage) {
        this.previewRows = []
        return
      }
      try {
        const { connectionTransferService } = useServices()
        const wirePkg = normalizePackageForWire(this.parsedPackage)
        this.previewPending = true
        const rows = await connectionTransferService.previewImport(wirePkg, 'overwrite', {
          selectedIds: this.importSelectedConnectionIds,
          activeConnectionIds: getActiveConnectionIds(this.activeConnection),
        })
        if (revision === this.previewRevision) this.previewRows = rows
      } catch (err) {
        if (revision !== this.previewRevision) return
        this.previewRows = []
        this.setImportError(err instanceof Error ? err.message : String(err), 'error')
      } finally {
        if (revision === this.previewRevision) this.previewPending = false
      }
    },
    async handleImport() {
      if (
        !this.parsedPackage ||
        this.hasBlockedRows ||
        this.previewPending ||
        this.confirmLoading ||
        !this.previewRows.length
      )
        return
      if (this.importSelectedConnectionIds.length === 0) {
        this.$message.warning(this.$t('connections.pkgSelectAtLeastOne') as string)
        return
      }

      const revision = this.previewRevision
      const selectedIds = [...this.importSelectedConnectionIds]
      const confirmedOverwrites = this.previewRows
        .filter((row) => row.action === 'overwrite')
        .map((row) => ({ sourceId: row.sourceId, targetId: row.targetId! }))
      const clearMessages = this.clearMessagesOnOverwrite
      const regenerateClientId = this.regenerateClientId
      this.confirmLoading = true
      if (confirmedOverwrites.length > 0) {
        try {
          await this.$confirm(
            this.$t('connections.pkgOverwriteConfirm', { count: confirmedOverwrites.length }) as string,
            this.$t('common.warning') as string,
            { type: 'warning' },
          )
        } catch {
          this.confirmLoading = false
          return
        }
      }
      if (revision !== this.previewRevision) {
        this.confirmLoading = false
        return
      }

      this.importProgress = 0
      this.progressVisible = true
      try {
        const { connectionTransferService } = useServices()
        const wirePkg = normalizePackageForWire(this.parsedPackage)
        const result = await connectionTransferService.importPackage(
          wirePkg,
          {
            mode: 'overwrite',
            selectedIds,
            confirmedOverwrites,
            regenerateClientId,
            clearMessages,
            activeConnectionIds: getActiveConnectionIds(this.activeConnection),
          },
          (progress: number) => {
            this.importProgress = progress
          },
        )
        this.importProgress = 1
        this.$message.success(
          this.$t('connections.pkgImportResult', {
            added: result.added,
            overwritten: result.overwritten,
            skipped: result.skipped,
          }) as string,
        )
        // Reload connection list in place without location.reload(), keeping live MQTT connections online.
        emitAgentDataChanged('connections')
        const currentRouteId = this.$route?.params?.id
        if (currentRouteId && result.overwrittenIds.includes(currentRouteId as string)) {
          this.$notify({
            title: this.$t('common.warning') as string,
            message: this.$t('connections.pkgActiveConnectionOverwritten') as string,
            type: 'info',
            duration: 5000,
          })
        }
        this.$emit('imported', result)
        this.resetState()
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        if (reason.includes('Import targets changed')) {
          await this.refreshPreview()
          this.$message.warning(this.$t('connections.pkgTargetsChanged') as string)
          return
        }
        this.$message.error(
          this.$t('connections.pkgImportFailed', {
            error: reason,
          }) as string,
        )
      } finally {
        this.progressVisible = false
        this.confirmLoading = false
      }
    },
    setImportError(message: string, type: 'warning' | 'error') {
      this.importErrorMessage = message
      this.importErrorType = type
    },
    actionLabel(action: PreviewAction): string {
      switch (action) {
        case 'add':
          return this.$t('connections.pkgActionAdd') as string
        case 'overwrite':
          return this.$t('connections.pkgActionOverwrite') as string
        case 'blocked':
          return this.$t('connections.pkgActionBlocked') as string
        default:
          return this.$t('connections.pkgActionSkip') as string
      }
    },
    actionTagType(action: PreviewAction): string {
      switch (action) {
        case 'add':
          return 'success'
        case 'overwrite':
          return 'warning'
        case 'blocked':
          return 'danger'
        default:
          return 'info'
      }
    },
    formatWarnings(row: ImportPreviewRow): string {
      if (!row.warnings.length) return '—'
      return row.warnings
        .map((warning) => {
          switch (warning) {
            case 'missing-certificate':
              return this.$t('connections.pkgWarnMissingCert') as string
            case 'certificate-not-embedded':
              return this.$t('connections.pkgWarnCertNotEmbedded') as string
            case 'duplicate-name':
              return this.$t('connections.pkgWarnDuplicateName', { name: row.resolvedName }) as string
            case 'active-connection':
              return this.$t('connections.pkgWarnActiveConnection') as string
            case 'existing-connection':
              return this.$t(
                row.action === 'overwrite'
                  ? 'connections.pkgWarnExistingOverwrite'
                  : 'connections.pkgWarnExistingSkipped',
              ) as string
            case 'redacted-secrets':
              return this.$t('connections.pkgWarnRedactedSecrets') as string
            default:
              return warning
          }
        })
        .join(' / ')
    },
    resetState() {
      this.previewRevision++
      this.previewPending = false
      this.showDialog = false
      this.$emit('update:visible', false)
      this.confirmLoading = false
      this.singleExportConnection = null
      this.exportTreeData = []
      this.exportInitialCheckedKeys = []
      this.exportSelectedConnectionIds = []
      this.includeSecrets = true
      this.includeCertificates = true
      this.includeDrafts = true
      this.encrypt = false
      this.passphrase = ''
      this.confirmPassphrase = ''
      this.importFilePath = ''
      this.importErrorMessage = ''
      this.importErrorType = 'error'
      this.pendingEncryptedEnvelope = null
      this.decryptPassphrase = ''
      this.decrypting = false
      this.parsedPackage = null
      this.importSearchKeyword = ''
      this.regenerateClientId = true
      this.clearMessagesOnOverwrite = false
      this.importSelectedConnectionIds = []
      this.previewRows = []
      this.progressVisible = false
      this.importProgress = 0
    },
  },
})
</script>

<style lang="scss" scoped>
.connection-transfer-dialog {
  .transfer-alert {
    margin-bottom: 12px;
  }
  .single-connection-card {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 54px;
    padding: 10px 12px;
    border: 1px solid var(--color-border-default);
    border-radius: 6px;
    background-color: var(--color-bg-normal);
    .single-connection-icon {
      font-size: 20px;
      color: var(--color-text-light);
      flex-shrink: 0;
    }
    .single-connection-info {
      min-width: 0;
      flex: 1;
      .single-connection-name {
        font-size: 14px;
        font-weight: 500;
        color: var(--color-text-title);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .single-connection-meta {
        margin-top: 2px;
        font-size: 12px;
        color: var(--color-text-light);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
  }
  .transfer-options {
    margin-top: 14px;
    border-top: 1px solid var(--color-border-default);
    padding-top: 10px;
    .option-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 0;
      .option-label {
        color: var(--color-text-default);
        font-size: 13px;
      }
      .option-tip-icon {
        margin-left: 4px;
        color: var(--color-text-light);
        cursor: help;
      }
    }
  }
  .passphrase-panel {
    margin-top: 10px;
    padding: 12px 12px 0;
    border: 1px solid var(--color-border-default);
    border-radius: 6px;
  }
  .file-picker-row {
    display: flex;
    gap: 8px;
    margin-bottom: 12px;
  }
  .decrypt-panel {
    .decrypt-row {
      display: flex;
      gap: 8px;
    }
  }
  .import-toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 10px;
    .import-search {
      flex: 1;
    }
    .import-summary {
      font-size: 12px;
      color: var(--color-text-light);
      flex-shrink: 0;
    }
  }
  .import-options-row {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    margin-bottom: 10px;
  }
  .preview-table {
    margin-top: 8px;
  }
  .notice-danger {
    color: var(--color-minor-red);
  }
}
</style>

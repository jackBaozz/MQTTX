<template>
  <div class="file-card" :class="{ 'is-open': expanded }">
    <div class="file-head">
      <button class="file-toggle" type="button" :aria-expanded="String(expanded)" @click="toggleExpand">
        <el-icon class="file-chev" :class="expanded ? 'el-icon-arrow-down' : 'el-icon-arrow-right'" aria-hidden="true">
          <component :is="expanded ? 'el-icon-arrow-down' : 'el-icon-arrow-right'" />
        </el-icon>
        <span class="file-ico">
          <el-icon class="el-icon-folder-opened"><el-icon-folder-opened /></el-icon>
        </span>
        <span class="file-info">
          <span class="file-name" :title="name">{{ name }}</span>
          <span class="file-meta">{{ fileCountLabel }} · {{ sizeLabel }}</span>
        </span>
      </button>
      <div class="file-actions">
        <button class="btn" type="button" :disabled="missing" @click="download">
          {{ $t('agent.fileCard.download') }}
        </button>
        <button class="btn" type="button" :disabled="missing" @click="showInFolder">
          {{ $t('agent.fileCard.showInFolder') }}
        </button>
      </div>
    </div>
    <div v-if="missing" class="file-missing">{{ $t('agent.fileCard.missing') }}</div>
    <div v-if="expanded && treeNodes.length" class="file-tree-panel">
      <ul class="file-tree" role="tree">
        <agent-file-tree-node
          v-for="node in treeNodes"
          :key="node.path"
          :node="node"
          :depth="0"
          :expanded-folders="expandedFolders"
          :selected-path="selectedPath"
          @toggle-folder="toggleFolder"
          @select-file="previewFile"
        />
      </ul>
      <div v-if="selectedPath" class="file-preview" data-test="file-preview">
        <div v-if="loadingPreview" class="file-preview-state">
          <el-icon class="is-loading el-icon-loading"><el-icon-loading /></el-icon>
          <span>{{ $t('agent.fileCard.loadingPreview') }}</span>
        </div>
        <div v-else-if="preview && preview.binary" class="file-preview-state">
          <span>{{ $t('agent.fileCard.binaryPreview') }}</span>
        </div>
        <div v-else-if="preview" class="file-preview-code">
          <agent-code-block
            :code="preview.content"
            :language="preview.language"
            :filename="preview.path"
            :closed="true"
            :copy-text="$t('common.copy')"
            :copied-text="$t('common.copied')"
          />
          <div v-if="preview.truncated" class="file-preview-note">{{ $t('agent.fileCard.previewTruncated') }}</div>
        </div>
        <div v-else class="file-preview-state">
          <span>{{ $t('agent.fileCard.missing') }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import fs from 'fs'
import path from 'path'
import { app, dialog, getCurrentWindow, shell } from '@electron/remote'
import { AgentMessagePart } from '@/types/agent'
import { formatBytes } from '@/utils/formatter'
import { resolveArchive } from '@/utils/ai/agent/files'
import { buildFileTree, collectFolderPaths, readArchiveFile } from '@/utils/ai/agent/fileTree'
import type { ArchiveFilePreview, FileTreeNode } from '@/utils/ai/agent/fileTree'
import AgentFileTreeNode from './AgentFileTreeNode.vue'
import AgentCodeBlock from './AgentCodeBlock.vue'

interface FileEntry {
  path: string
  size: number
}

interface SaveFilesInput {
  name?: string
  files?: FileEntry[]
}

interface SaveFilesOutput {
  name?: string
  downloadName?: string
  relativePath?: string
  size?: number
}

export default defineComponent({
  name: 'AgentFileCard',
  components: { AgentFileTreeNode, AgentCodeBlock },
  props: {
    part: {
      type: Object as PropType<Extract<AgentMessagePart, { type: 'tool' }>>,
      required: true,
    },
  },
  data() {
    return {
      expanded: false,
      missing: false,
      expandedFolders: {} as Record<string, boolean>,
      selectedPath: null as string | null,
      loadingPreview: false,
      preview: null as ArchiveFilePreview | null,
      previewCache: {} as Record<string, ArchiveFilePreview | null>,
    }
  },
  computed: {
    input(): SaveFilesInput {
      return (this.part.input ?? {}) as SaveFilesInput
    },
    output(): SaveFilesOutput {
      return (this.part.output ?? {}) as SaveFilesOutput
    },
    name(): string {
      return this.output.name || this.input.name || 'project'
    },
    files(): FileEntry[] {
      return this.input.files ?? []
    },
    treeNodes(): FileTreeNode[] {
      return buildFileTree(this.files)
    },
    fileCountLabel(): string {
      return this.$tc('agent.fileCard.fileCount', this.files.length, { n: this.files.length })
    },
    sizeLabel(): string {
      const total = this.output.size ?? this.files.reduce((sum, file) => sum + (file.size || 0), 0)
      return formatBytes(total)
    },
  },
  created() {
    this.initFolders()
    this.refresh()
  },
  methods: {
    initFolders() {
      const folders = collectFolderPaths(this.treeNodes)
      const map: Record<string, boolean> = {}
      for (const folder of folders) map[folder] = true
      this.expandedFolders = map
    },
    toggleExpand() {
      this.expanded = !this.expanded
    },
    toggleFolder(folderPath: string) {
      this.expandedFolders[folderPath] = !this.expandedFolders[folderPath]
    },
    async previewFile(filePath: string) {
      if (this.selectedPath === filePath) {
        this.selectedPath = null
        this.preview = null
        return
      }
      this.selectedPath = filePath
      if (Object.prototype.hasOwnProperty.call(this.previewCache, filePath)) {
        this.preview = this.previewCache[filePath]
        return
      }
      this.loadingPreview = true
      this.preview = null
      try {
        const target = await this.resolve()
        if (!target) {
          this.missing = true
          this.preview = null
          return
        }
        const loaded = await readArchiveFile(target, filePath)
        this.previewCache[filePath] = loaded
        if (this.selectedPath === filePath) this.preview = loaded
      } finally {
        this.loadingPreview = false
      }
    },
    async refresh() {
      const resolved = await this.resolve()
      this.missing = !resolved
    },
    async resolve(): Promise<string | null> {
      if (!this.output.relativePath) return null
      return resolveArchive(this.output.relativePath)
    },
    async download() {
      const target = await this.resolve()
      if (!target) {
        this.missing = true
        return
      }
      const downloadName = this.output.downloadName || `${this.name}.zip`
      const result = await dialog.showSaveDialog(getCurrentWindow(), {
        defaultPath: path.join(app.getPath('downloads'), downloadName),
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      })
      if (result.canceled || !result.filePath) return
      // GTK does not append the extension
      let filePath = result.filePath
      if (!filePath.toLowerCase().endsWith('.zip')) filePath += '.zip'
      try {
        await fs.promises.copyFile(target, filePath)
        this.$message.success(this.$tc('agent.fileCard.saveSuccess'))
      } catch (error) {
        this.$message.error(`${this.$tc('agent.fileCard.saveFailed')}: ${(error as Error).message}`)
      }
    },
    async showInFolder() {
      const target = await this.resolve()
      if (!target) {
        this.missing = true
        return
      }
      shell.showItemInFolder(target)
    },
  },
})
</script>

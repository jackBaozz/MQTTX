<template>
  <el-select
    v-model="localValue"
    class="connection-select"
    v-bind="$attrs"
    :style="{ width }"
    popper-class="connection-select__popper"
  >
    <el-option v-for="conn in connections" :key="conn.id" :label="`${conn.name}@${conn.host}`" :value="conn.id">
      <span style="float: left"> {{ conn.name }}@{{ conn.host }} </span>
      <span style="float: right; color: #8492a6; font-size: 13px; margin-left: 24px">
        <el-tag size="small" :type="conn.id && getConnectionStatus(conn.id) ? 'primary' : 'info'">
          {{ conn.id && getConnectionStatus(conn.id) ? $t('connections.connected') : $t('connections.noConnection') }}
        </el-tag>
      </span>
    </el-option>
  </el-select>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import useServices from '@/database/useServices'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'

export default defineComponent({
  name: 'ConnectionSelect',
  props: {
    modelValue: {
      type: String,
      default: '',
    },
    width: {
      type: String,
      default: '300px',
    },
  },
  emits: ['update:modelValue', 'change'],
  data() {
    return {
      connections: [] as ConnectionModel[],
      localValue: this.modelValue,
    }
  },
  computed: {
    ...mapGetters(['activeConnection']),
  },
  watch: {
    modelValue(newVal: string) {
      this.localValue = newVal
    },
    localValue(newVal: string) {
      this.$emit('update:modelValue', newVal)
      this.$emit('change', newVal)
    },
  },
  async created() {
    await this.loadConnections()
  },
  methods: {
    getConnectionStatus(connectionId: string): boolean {
      return isConnectionConnected(this.activeConnection, connectionId)
    },
    async loadConnections() {
      const { connectionService } = useServices()
      try {
        this.connections = (await connectionService.getAll()) ?? []
        if (this.connections.length > 0 && !this.localValue) {
          await this.setInitialConnection()
        }
      } catch (error) {
        this.$log.error(`ConnectionSelect: load all connections failed: ${error}`)
      }
    },
    async setInitialConnection() {
      const urlQueryId = this.$route.query.connectionId
      if (urlQueryId) {
        this.localValue = urlQueryId as string
      } else {
        const { connectionService } = useServices()
        const lastestId: string | undefined = await connectionService.getLeatestId()
        this.localValue = lastestId || (this.connections[0].id as string)
      }
    },
  },
})
</script>

<style lang="scss">
.connection-select {
  -webkit-app-region: no-drag;
}
</style>

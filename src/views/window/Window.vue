<template>
  <div class="window connections">
    <transition name="slide">
      <div v-show="showConnectionList" class="left-list">
        <ConnectionsList ref="connectionList" />
      </div>
    </transition>
    <div class="connections-view">
      <ConnectionsDetail ref="ConnectionsDetail" :record="currentConnection" @reload="handleReload" />
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import ConnectionsList from '@/views/connections/ConnectionsList.vue'
import useServices from '@/database/useServices'
import { getDefaultRecord } from '@/utils/mqttUtils'

export default defineComponent({
  name: 'Window',
  components: {
    ConnectionsDetail,
    ConnectionsList,
  },
  data() {
    return {
      records: [] as ConnectionModel[],
      currentConnection: { ...getDefaultRecord() } as ConnectionModel,
    }
  },
  computed: {
    ...mapGetters(['showConnectionList']),
    connectionId(): string {
      return this.$route.params.id as string
    },
  },
  created() {
    this.loadDetail(this.connectionId)
  },
  methods: {
    handleReload(_loadLatest?: boolean, _firstLoad?: boolean, callback?: () => void) {
      this.loadDetail(this.connectionId, true, callback)
      this.refreshConnectionList()
    },
    async loadDetail(id: string, reload?: boolean, callback?: () => void): Promise<void> {
      const { connectionService } = useServices()
      const res: ConnectionModel | undefined = await connectionService.get(id)

      if (res) {
        this.currentConnection = res
        if (!reload) {
          this.records.push(this.currentConnection)
        }
      }
      callback && callback()
    },
    refreshConnectionList(firstLoad = false) {
      const connectionListRef = this.$refs.connectionList as { loadData: (firstLoad?: boolean) => unknown }
      connectionListRef.loadData(firstLoad)
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/connections.scss';
</style>

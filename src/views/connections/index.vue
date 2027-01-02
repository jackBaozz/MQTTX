<template>
  <div class="connections">
    <transition name="slide">
      <div v-show="showConnectionList" class="left-list">
        <ConnectionsList
          ref="connectionList"
          @delete="onDelete"
          @reload="loadData(true, false)"
          @connect="onConnectFromList"
          @stop="onStopFromList"
        />
      </div>
    </transition>
    <div class="connections-view">
      <template v-if="isLoadingData">
        <el-skeleton
          class="connection-skeleton-page"
          :rows="8"
          animated
          :style="{
            marginLeft: showConnectionList ? '370px' : '96px',
          }"
        />
      </template>
      <template v-else>
        <EmptyPage
          v-if="isEmpty && !oper"
          :btn-title="$t('connections.newConnections')"
          :click-method="toCreateConnection"
          @quick-connect="quickConnect"
        />
        <template v-else>
          <ConnectionForm v-if="oper" ref="connectionForm" :oper="oper" @connect="onConnect" @refresh="loadData" />
          <ConnectionsDetail
            v-show="!oper"
            ref="connectionsDetail"
            :record="currentConnection"
            @reload="loadData"
            @delete="loadData(true, true)"
          />
        </template>
      </template>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, defineAsyncComponent } from 'vue'
import { mapActions, mapGetters } from 'vuex'
import type { MqttClient } from 'mqtt'
import EmptyPage from '@/components/EmptyPage.vue'
import ConnectionsList from './ConnectionsList.vue'
import ConnectionsDetail from './ConnectionsDetail.vue'
import useServices from '@/database/useServices'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { forceCloseClient, isClientPendingOrReconnecting, stopBackgroundClient } from '@/utils/connectionLifecycle'
import time from '@/utils/time'

type ConnectionsDetailRef = {
  stopTimedSend: () => void
  setMessageListHeight: () => void
  forceStopToReconnect: () => void
  connect: () => unknown
  disconnect: () => unknown
  removeConnection: (data: ConnectionModel) => void
  resetPendingState?: (client?: Partial<MqttClient>) => void
}

type ConnectionsListRef = {
  initialLoad: Promise<ConnectionModelTree[]> | null
  loadData: (firstLoad?: boolean) => Promise<ConnectionModelTree[]>
}

export default defineComponent({
  name: 'Connections',
  components: {
    ConnectionsList,
    ConnectionsDetail,
    ConnectionForm: defineAsyncComponent(() => import('./ConnectionForm.vue')),
    EmptyPage,
  },
  data() {
    return {
      isEmpty: false,
      isLoadingData: true,
      isQuickConnecting: false,
      detailLoadVersion: 0,
      currentConnection: { ...getDefaultRecord() } as ConnectionModel,
    }
  },
  computed: {
    ...mapGetters(['showConnectionList', 'activeConnection']),
    oper(): 'edit' | 'create' | undefined {
      return this.$route.query.oper as 'edit' | 'create' | undefined
    },
    connectionId(): string {
      return this.$route.params.id as string
    },
  },
  watch: {
    '$route.params.id'(val: string) {
      this.handleIdChanged(val)
    },
    oper(val: string | undefined) {
      this.handleOperChange(val)
    },
  },
  mounted() {
    this.loadData(false, true)
  },
  methods: {
    ...mapActions({
      setCurrentConnectionId: 'SET_CURRENT_CONNECTION_ID',
      changeActiveConnection: 'CHANGE_ACTIVE_CONNECTION',
      setDatabaseFailMessage: 'SET_DATABASE_FAIL_MESSAGE',
    }),
    handleIdChanged(val: string) {
      const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef | undefined
      if (connectionsDetailRef) {
        connectionsDetailRef.stopTimedSend()
      }
      if (val === '0' || val === undefined) {
        return
      }
      if (!this.isEmpty && val === this.currentConnection.id) {
        return
      }
      const isFirstLoad = this.isEmpty && val !== '0'
      if (isFirstLoad) {
        // First ever load still needs the full sidebar tree.
        this.loadData(false, true)
      } else {
        // Switching between existing connections only changes the detail pane:
        // rebuilding the whole tree (N collection queries + full re-render) made
        // every click feel sluggish.
        this.loadDetail(val)
      }
    },
    handleOperChange(val: string | undefined) {
      if (val === undefined) {
        const run = () => {
          const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef | undefined
          connectionsDetailRef?.setMessageListHeight()
        }
        if (typeof this.$nextTick === 'function') this.$nextTick(run)
        else run()
      } else if (val === 'edit') {
        // Stop reconnecting with the old config while the connection is being edited
        const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef | undefined
        if (connectionsDetailRef !== undefined) {
          connectionsDetailRef.forceStopToReconnect()
        }
        const existing = this.connectionId ? this.activeConnection?.[this.connectionId]?.client : undefined
        if (existing && isClientPendingOrReconnecting(existing)) {
          forceCloseClient(existing)
          if (this.activeConnection?.[this.connectionId]?.client === existing) {
            this.changeActiveConnection?.({ id: this.connectionId, client: existing, connected: false })
          }
        }
      }
    },
    async loadDetail(id: string): Promise<void> {
      // Connection ID only needs to be set for non-new connections.
      if (id !== '0') {
        this.setCurrentConnectionId(id)
      }
      const version = ++this.detailLoadVersion
      const { connectionService } = useServices()
      const res = await connectionService.get(id)
      if (res && version === this.detailLoadVersion) {
        this.currentConnection = res
      }
    },
    async loadData(shouldLoadLatest = false, firstLoad = false, callback?: () => void): Promise<void> {
      try {
        if (firstLoad) {
          this.isLoadingData = true
        }
        const { connectionService } = useServices()
        const tree = await this.refreshConnectionList(firstLoad)
        const hasConnection = (nodes: ConnectionModelTree[]): boolean =>
          nodes.some((node) => !node.isCollection || hasConnection(node.children || []))
        const hasConnections = hasConnection(tree)
        this.isLoadingData = false
        if (hasConnections && shouldLoadLatest) {
          const latestId = await connectionService.getLeatestId()
          this.$router.push({ path: `/recent_connections/${latestId}` })
        }
        if (hasConnections && this.connectionId !== 'create') {
          this.isEmpty = false
          await this.loadDetail(this.connectionId)
        } else {
          if (this.oper === 'edit') {
            this.$router.push({ path: '/recent_connections' })
          }
          this.isEmpty = true
        }
      } catch (error) {
        const err = error as any
        this.$log.error(`Failed to load data: ${JSON.stringify(err, null, 2)}`)
        if (err.code === 'SQLITE_ERROR') {
          this.setDatabaseFailMessage({ connectDatabaseFailMessage: `Failed to load data: ${error}` })
        }
      } finally {
        callback && callback()
      }
    },
    toCreateConnection() {
      this.$router.push({ path: '/recent_connections/0', query: { oper: 'create' } })
    },
    async quickConnect() {
      if (this.isQuickConnecting) {
        return
      }
      this.isQuickConnecting = true
      try {
        const { connectionService } = useServices()
        const now = time.getNowDate()
        const res = await connectionService.create({
          ...getDefaultRecord(),
          name: 'broker.emqx.io',
          parentId: null,
          createAt: now,
          updateAt: now,
        })
        if (!res?.id) {
          throw new Error('no connection id returned')
        }
        this.changeActiveConnection({ id: res.id, client: { connected: false } })
        this.$router.push(`/recent_connections/${res.id}`)
        this.onConnect()
      } catch (error) {
        this.$message.error(this.$tc('common.createfailed'))
        this.$log.error(`Failed to create a connection for the public broker: ${error}`)
      } finally {
        this.isQuickConnecting = false
      }
    },
    async onConnect() {
      this.isEmpty = false
      await this.loadData()
      if (typeof this.$nextTick === 'function') await this.$nextTick()
      const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef | undefined
      connectionsDetailRef?.connect()
    },
    onDelete(data: ConnectionModel) {
      const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef
      connectionsDetailRef.removeConnection(data)
    },
    /** The list asked to connect a row: open it, then let its page connect (the client lives there). */
    async onConnectFromList(id: string) {
      if (!id) {
        return
      }
      if (this.oper) {
        // Leaving the form would drop unsaved edits
        this.$message.warning(this.$tc('connections.menuConnectWhileEditing'))
        return
      }
      if (this.connectionId !== id) {
        try {
          await this.$router.push({ path: `/recent_connections/${id}` })
        } catch (error) {
          // vue-router rejects a navigation to the route that is already shown
          if ((error as { name?: string })?.name !== 'NavigationDuplicated') {
            this.$log.error(`Failed to open connection ${id}: ${(error as Error).toString()}`)
            return
          }
        }
      }
      await this.waitForConnectionDetail(id)
      const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef | undefined
      if (!connectionsDetailRef || this.connectionId !== id) {
        return
      }
      connectionsDetailRef.connect()
    },
    /** Waits until the detail page has loaded the record of `id` (its connect() uses that record). */
    async waitForConnectionDetail(id: string, timeout = 5000): Promise<boolean> {
      const isReady = () => {
        const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef | undefined
        return Boolean(connectionsDetailRef && this.connectionId === id && this.currentConnection.id === id)
      }
      if (isReady()) {
        return true
      }
      if (typeof this.$watch === 'function') {
        return new Promise<boolean>((resolve) => {
          let settled = false
          let stopWatch: (() => void) | null = null
          const finish = (ready: boolean) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            stopWatch?.()
            resolve(ready)
          }
          const check = () => {
            if (isReady()) {
              finish(true)
              return
            }
            if (typeof this.$nextTick === 'function') {
              this.$nextTick(() => {
                if (isReady()) finish(true)
              })
            }
          }
          const timer = setTimeout(() => finish(isReady()), timeout)
          stopWatch = this.$watch(
            () => [this.connectionId, this.currentConnection.id, this.isLoadingData, this.isEmpty],
            check,
            { immediate: true },
          )
          if (settled) {
            stopWatch?.()
          }
        })
      }
      const startedAt = Date.now()
      while (Date.now() - startedAt < timeout) {
        if (isReady()) {
          return true
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      return false
    },
    /** The list asked to stop a row: the page disconnects itself, anything else is ended here. */
    async onStopFromList(id: string) {
      if (!id) {
        return
      }
      const client = this.activeConnection[id]?.client
      if (!client) {
        return
      }
      const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetailRef | undefined
      const pageIsOpen = Boolean(connectionsDetailRef) && this.connectionId === id && this.currentConnection.id === id
      if (pageIsOpen && client.connected) {
        // The open page owns this client: its disconnect() keeps the page state and the button in sync
        connectionsDetailRef!.disconnect()
        return
      }
      if (pageIsOpen) {
        // A retrying client keeps a timed publish running on the page, which would queue packets on a dead link
        connectionsDetailRef!.stopTimedSend()
      }
      await stopBackgroundClient(client)
      if (pageIsOpen) {
        connectionsDetailRef?.resetPendingState?.(client)
      }
      // Only when the store entry still holds the client that was stopped
      if (this.activeConnection[id]?.client === client) {
        this.changeActiveConnection({ id, client, connected: false })
      }
      this.$notify({
        title: this.$tc('connections.disconnected'),
        message: '',
        type: 'success',
        duration: 1500,
        offset: 30,
      })
      this.$log.info(`Stopped connection ${id} from the connection list`)
    },
    refreshConnectionList(firstLoad = false) {
      const connectionListRef = this.$refs.connectionList as ConnectionsListRef
      if (firstLoad && connectionListRef.initialLoad) {
        const initialLoad = connectionListRef.initialLoad
        connectionListRef.initialLoad = null
        return initialLoad
      }
      return connectionListRef.loadData(firstLoad)
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/connections.scss';
</style>

<template>
  <div class="traffic-monitor-view">
    <div class="traffic-monitor-header viewer-toolbar">
      <div>
        <connection-select v-model="selectedConnectionId" size="small" @change="handleConnectionChange" />
        <span class="traffic-monitor-about ml-3">
          <el-tooltip
            :content="$t('viewer.brokerTrafficMonitorTooltip')"
            placement="top"
            :effect="theme !== 'light' ? 'light' : 'dark'"
          >
            <i class="iconfont icon-about"></i>
          </el-tooltip>
        </span>
      </div>
      <time-range-select v-model="timeRange" class="float-right" @change="handleTimeRangeChange" />
    </div>
    <traffic-statistics
      ref="trafficStatsBytes"
      chart-id="bytes"
      class="mb-6 bytes"
      :label="receivedBytesLastTime"
      :received="receivedBytes"
      :sent="sentBytes"
      :name-config="{ received: $t('viewer.accumulatedReceivedTraffic'), sent: $t('viewer.accumulatedSentTraffic') }"
    />
    <traffic-statistics
      ref="trafficStatsRate"
      chart-id="rate"
      class="rate"
      chart-type="line"
      unit="/s"
      :label="receivedRateLastTime"
      :received="receivedRate"
      :sent="sentRate"
      :name-config="{ received: $t('viewer.receivedTrafficRate'), sent: $t('viewer.sentTrafficRate') }"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import { Packet, IPublishPacket } from 'mqtt'
import { Subscription } from 'rxjs'
import ConnectionSelect from '@/components/ConnectionSelect.vue'
import TrafficStatistics from '@/widgets/TrafficStatistics.vue'
import { globalEventBus } from '@/utils/globalEventBus'
import { calculateTrafficRates, transformTrafficMessages } from '@/utils/systemTopic'
import useServices from '@/database/useServices'
import time from '@/utils/time'
import { MessageQueue } from '@/utils/messageQueue'
import { getMessageId } from '@/utils/idGenerator'
import TimeRangeSelect from '@/components/TimeRangeSelect.vue'

interface StoreMessageModel extends MessageModel {
  connectionId: string
}

export default defineComponent({
  name: 'TrafficMonitor',
  components: {
    ConnectionSelect,
    TrafficStatistics,
    TimeRangeSelect,
  },
  data() {
    return {
      receivedBytesLastTime: '',
      receivedBytes: 0,
      sentBytes: 0,
      receivedRateLastTime: '',
      receivedRate: 0,
      sentRate: 0,
      selectedConnectionId: '',
      subscription: null as Subscription | null,
      messageQueue: null as MessageQueue<StoreMessageModel> | null,
      pendingHiddenMetrics: [] as MetricsModel[],
      timeRange: [time.getDateBefore(24 * 60), time.getNowDate()] as [string, string],
    }
  },
  computed: {
    ...mapGetters({
      theme: 'currentTheme',
    }),
  },
  async created() {
    await this.loadBrokerTrafficMetrics(this.selectedConnectionId)
    this.messageQueue = new MessageQueue<StoreMessageModel>(1000)
    globalEventBus.on('packetReceive', this.handlePacketReceive)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange)
    }
    if (!this.subscription) {
      this.subscribeMessageQueue()
    }
  },
  beforeUnmount() {
    globalEventBus.off('packetReceive', this.handlePacketReceive)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange)
    }
    this.pendingHiddenMetrics = []
    if (this.subscription) {
      this.subscription.unsubscribe()
      this.subscription = null
    }
  },
  methods: {
    /**
     * Handle new traffic metrics data
     */
    handleMetricsUpdate(messages: StoreMessageModel[]) {
      const currentConnectionMessages = this.filterCurrentConnectionMessages(messages)
      if (currentConnectionMessages.length === 0) return

      const metrics = transformTrafficMessages(currentConnectionMessages)
      if (metrics.length === 0) return

      if (typeof document !== 'undefined' && document.hidden) {
        this.pendingHiddenMetrics = [...this.pendingHiddenMetrics, ...metrics].slice(-100)
        return
      }

      this.applyMetrics(metrics)
    },
    applyMetrics(metrics: MetricsModel[]) {
      let previousMetric: MetricsModel = {
        label: this.receivedBytesLastTime,
        received: this.receivedBytes,
        sent: this.sentBytes,
      }
      const ratePoints: MetricsModel[] = []
      const bytePoints: MetricsModel[] = []

      for (const metric of metrics) {
        if (previousMetric.label) {
          const rates = calculateTrafficRates([previousMetric, metric])
          if (rates.length > 0) {
            const rate = rates[0]
            this.receivedRateLastTime = metric.label
            this.receivedRate = rate.received
            this.sentRate = rate.sent
            ratePoints.push({
              label: metric.label,
              received: rate.received,
              sent: rate.sent,
            })
          }
        }

        this.receivedBytesLastTime = metric.label
        this.receivedBytes = metric.received
        this.sentBytes = metric.sent
        bytePoints.push(metric)
        previousMetric = metric
      }

      const rateRef = this.$refs.trafficStatsRate as InstanceType<typeof TrafficStatistics> | undefined
      const statsRef = this.$refs.trafficStatsBytes as InstanceType<typeof TrafficStatistics> | undefined
      if (ratePoints.length > 0) rateRef?.appendPoints(ratePoints)
      if (bytePoints.length > 0) statsRef?.appendPoints(bytePoints)
    },
    handleVisibilityChange() {
      if (document.hidden || this.pendingHiddenMetrics.length === 0) return
      const pending = this.pendingHiddenMetrics
      this.pendingHiddenMetrics = []
      this.applyMetrics(pending)
    },
    /**
     * Filter messages for current connection
     */
    filterCurrentConnectionMessages(messages: StoreMessageModel[]): StoreMessageModel[] {
      return messages.filter((msg) => msg.connectionId === this.selectedConnectionId)
    },
    /**
     * Reset traffic statistics
     */
    resetTrafficStats() {
      this.pendingHiddenMetrics = []
      this.receivedBytesLastTime = ''
      this.receivedBytes = 0
      this.sentBytes = 0
      this.receivedRateLastTime = ''
      this.receivedRate = 0
      this.sentRate = 0

      this.$nextTick(() => {
        const rateRef = this.$refs.trafficStatsRate as InstanceType<typeof TrafficStatistics>
        const statsRef = this.$refs.trafficStatsBytes as InstanceType<typeof TrafficStatistics>
        if (rateRef) rateRef.resetChart()
        if (statsRef) statsRef.resetChart()
      })
    },
    /**
     * Handle connection change
     */
    handleConnectionChange(connectionId: string) {
      this.selectedConnectionId = connectionId
      this.resetTrafficStats()
      this.loadBrokerTrafficMetrics(connectionId)
    },
    /**
     * Load historical traffic data
     */
    async loadBrokerTrafficMetrics(connectionId: string) {
      if (!connectionId) return

      try {
        const { messageService } = useServices()
        const [startTime, endTime] = this.timeRange
        const rawMessages = await messageService.getMessagesByTopicPattern<MessageModel>(
          connectionId,
          '$SYS/brokers/+/metrics/bytes/+',
          {
            startTime,
            endTime,
          },
        )
        const trafficMessages = transformTrafficMessages(rawMessages)
        if (trafficMessages.length === 0) {
          this.resetTrafficStats()
          return
        }
        this.initializeCharts(trafficMessages)
      } catch (error) {
        this.$log.error(`Traffic Monitor: Failed to load traffic messages: ${error}`)
      }
    },
    /**
     * Initialize chart data
     */
    initializeCharts(trafficMessages: MetricsModel[]) {
      const rates = calculateTrafficRates(trafficMessages)

      this.$nextTick(() => {
        // Initialize rate chart
        if (rates.length > 0) {
          const rateRef = this.$refs.trafficStatsRate as InstanceType<typeof TrafficStatistics>
          if (rateRef) {
            const lastRate = rates[rates.length - 1]
            this.receivedRateLastTime = lastRate.label
            this.receivedRate = lastRate.received
            this.sentRate = lastRate.sent
            rateRef.setDefaultChartData(rates)
          }
        }

        // Initialize bytes chart
        const statsRef = this.$refs.trafficStatsBytes as InstanceType<typeof TrafficStatistics>
        if (statsRef) {
          const lastMetrics = trafficMessages[trafficMessages.length - 1]
          this.receivedBytesLastTime = lastMetrics.label
          this.receivedBytes = lastMetrics.received
          this.sentBytes = lastMetrics.sent
          statsRef.setDefaultChartData(trafficMessages)
        }
      })
    },
    /**
     * Handle packet receive
     */
    handlePacketReceive(packet: Packet, connectionInfo: ConnectionModel) {
      if (packet.cmd !== 'publish') return
      const publishPacket = packet as IPublishPacket
      // The main pipeline (ConnectionsDetail) already persists every received
      // message; re-saving here wrote each row twice with different UUIDs.
      // The monitor only needs the broker metric topics it subscribes to.
      if (!publishPacket.topic.startsWith('$SYS/brokers/')) return
      const message: MessageModel = this.createMessage(publishPacket)
      this.messageQueue?.queueMessage({ ...message, connectionId: connectionInfo.id as string })
    },
    /**
     * Create message object
     */
    createMessage(packet: IPublishPacket): MessageModel {
      return {
        id: getMessageId(),
        topic: packet.topic,
        payload: packet.payload.toString(),
        createAt: time.getNowDate(),
        out: false,
        qos: packet.qos,
        retain: packet.retain,
      }
    },
    /**
     * Subscribe to message queue.
     * Persistence is owned by ConnectionsDetail; this view only updates metrics.
     */
    async subscribeMessageQueue() {
      this.subscription = this.messageQueue?.getMessageObservable().subscribe((messages) => {
        this.handleMetricsUpdate(messages)
      }) as Subscription | null
    },
    handleTimeRangeChange(val: [string, string] | null) {
      if (val) {
        this.timeRange = val
      } else {
        this.timeRange = [time.getDateBefore(24 * 60), time.getNowDate()]
      }
      this.resetTrafficStats()
      this.loadBrokerTrafficMetrics(this.selectedConnectionId)
    },
  },
})
</script>

<style lang="scss">
.traffic-monitor-view {
  .traffic-monitor-header {
    .iconfont {
      color: var(--color-text-default);
      cursor: pointer;
    }
  }
}
</style>

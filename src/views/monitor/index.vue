<template>
  <div class="monitor-view rightbar">
    <div class="titlebar flex items-center">
      <h1>{{ $t('monitor.title') }}</h1>
    </div>
    <div class="monitor-view-tabs">
      <el-tabs v-model="activeTab" @tab-click="handleTabClick">
        <el-tab-pane :label="$t('monitor.tabBoard')" name="MonitorBoard"></el-tab-pane>
        <el-tab-pane :label="$t('monitor.tabDashboard')" name="MonitorDashboard"></el-tab-pane>
        <el-tab-pane :label="$t('monitor.tabProducer')" name="MonitorProducer"></el-tab-pane>
      </el-tabs>
    </div>
    <router-view v-slot="{ Component }">
      <KeepAlive :include="cachedTabs" :max="3">
        <component :is="Component" />
      </KeepAlive>
    </router-view>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'

enum MonitorTab {
  Dashboard = 'MonitorDashboard',
  Producer = 'MonitorProducer',
  Board = 'MonitorBoard',
}

export default defineComponent({
  name: 'Monitor',
  data() {
    return {
      activeTab: MonitorTab.Board as MonitorTab,
      cachedTabs: ['MonitorBoard', 'MonitorDashboard', 'MonitorProducer'],
    }
  },
  watch: {
    '$route.name': 'setDefaultTab',
  },
  created() {
    this.setDefaultTab()
  },
  methods: {
    setDefaultTab() {
      const name = this.$route.name as MonitorTab
      if (name === MonitorTab.Dashboard || name === MonitorTab.Producer || name === MonitorTab.Board) {
        this.activeTab = name
      }
    },
    handleTabClick(tab: { paneName?: string | number; props?: { name?: string | number }; name?: string }) {
      const name = (tab.paneName ?? tab.props?.name ?? tab.name) as MonitorTab
      if (name && this.$route.name !== name) {
        this.$router.push({ name }).catch(() => {})
      }
    },
  },
})
</script>

<style lang="scss">
@import './monitor-theme.scss';

.monitor-view {
  position: relative;
  padding: 0 16px 16px;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  .monitor-view-tabs {
    flex-shrink: 0;
  }
}
</style>

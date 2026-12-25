<template>
  <div class="monitor-view rightbar">
    <div class="titlebar flex items-center">
      <h1>{{ $t('monitor.title') }}</h1>
    </div>
    <div class="monitor-view-tabs">
      <el-tabs v-model="activeTab" @tab-click="handleTabClick">
        <el-tab-pane :label="$t('monitor.tabDashboard')" name="MonitorDashboard"></el-tab-pane>
        <el-tab-pane :label="$t('monitor.tabProducer')" name="MonitorProducer"></el-tab-pane>
      </el-tabs>
    </div>
    <router-view></router-view>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Watch } from 'vue-property-decorator'

enum MonitorTab {
  Dashboard = 'MonitorDashboard',
  Producer = 'MonitorProducer',
}

@Component
export default class Monitor extends Vue {
  private activeTab = MonitorTab.Dashboard

  @Watch('$route.name')
  private setDefaultTab() {
    const name = this.$route.name as MonitorTab
    if (name === MonitorTab.Dashboard || name === MonitorTab.Producer) {
      this.activeTab = name
    }
  }

  created() {
    this.setDefaultTab()
  }

  private handleTabClick(tab: { name: MonitorTab }) {
    if (this.$route.name !== tab.name) {
      this.$router.push({ name: tab.name }).catch(() => {})
    }
  }
}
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

<template>
  <div class="viewer-view rightbar">
    <div class="titlebar flex items-center">
      <h1>{{ $t('viewer.viewer') }}</h1>
      <el-tag class="ml-2" size="small" type="info">Beta</el-tag>
    </div>
    <div class="viewer-view-tabs">
      <el-tabs v-model="activeTab" @tab-click="handleTabClick">
        <el-tab-pane :label="$t('viewer.topicsTree')" name="TopicTree"></el-tab-pane>
        <el-tab-pane :label="$t('viewer.dashboard')" name="Dashboard"></el-tab-pane>
        <el-tab-pane :label="$t('viewer.trafficMonitor')" name="TrafficMonitor"></el-tab-pane>
        <el-tab-pane :label="$t('viewer.payloadInspector')" name="PayloadInspector"></el-tab-pane>
      </el-tabs>
    </div>
    <router-view></router-view>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'

enum ViewerTab {
  TopicTree = 'TopicTree',
  Dashboard = 'Dashboard',
  TrafficMonitor = 'TrafficMonitor',
  PayloadInspector = 'PayloadInspector',
}

export default defineComponent({
  name: 'Viewer',
  data() {
    return {
      activeTab: ViewerTab.TopicTree as ViewerTab,
    }
  },
  watch: {
    '$route.name'() {
      this.setDefaultTab()
    },
  },
  created() {
    this.setDefaultTab()
  },
  methods: {
    setDefaultTab() {
      this.activeTab = this.$route.name as ViewerTab
    },
    handleTabClick(tab: { paneName?: string | number; props?: { name?: string | number }; name?: ViewerTab }) {
      const name = (tab.paneName ?? tab.props?.name ?? tab.name) as ViewerTab
      this.$router.push({ name })
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/mixins.scss';

.viewer-view {
  position: relative;
  padding: 0 16px;
}
</style>

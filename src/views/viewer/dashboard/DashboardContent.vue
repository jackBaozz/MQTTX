<template>
  <div class="dashboards-view" :class="{ 'full-height': isAddingWidget }" :style="{ marginLeft: detailLeftValue }">
    <template v-if="loadingState.initializing">
      <el-skeleton class="dashboard-skeleton-page" :row="8" animated />
    </template>
    <template v-else>
      <template v-if="isAddingWidget">
        <WidgetConfig
          :initial-widget="editingWidget"
          :class="{ 'with-list': showDashboardsList }"
          @cancel="cancelAddWidget"
          @save="handleSaveWidgetConfig"
        />
      </template>
      <template v-else>
        <div v-if="isEmpty" class="dashboard-empty">
          <el-icon class="el-icon-s-grid"><el-icon-s-grid /></el-icon>
          <h2>{{ $t('viewer.noDashboards') }}</h2>
          <p>{{ $t('viewer.createDashboardToGetStarted') }}</p>
          <el-button type="primary" icon="el-icon-plus" @click="$emit('create-dashboard')">
            {{ $t('viewer.createDashboard') }}
          </el-button>
        </div>
        <template v-else>
          <template v-if="loadingState.widgets">
            <el-skeleton class="widget-skeleton-page" :row="6" animated />
          </template>
          <template v-else-if="selectedDashboardHasWidgets">
            <DashboardView
              :widgets="dashboardWidgets"
              :time-range="timeRange"
              :time-range-type="timeRangeType"
              :duration="duration"
              @layout-changed="$emit('layout-changed', $event)"
              @edit-widget="$emit('edit-widget', $event)"
              @remove-widget="$emit('remove-widget', $event)"
            />
          </template>
          <div v-else class="dashboard-empty">
            <el-icon class="el-icon-s-data"><el-icon-s-data /></el-icon>
            <h2>{{ $t('viewer.noWidgetsTitle') }}</h2>
            <p>{{ $t('viewer.noWidgetsHint') }}</p>
            <el-button type="primary" icon="el-icon-plus" @click="$emit('add-visualization')">
              {{ $t('viewer.addVisualization') }}
            </el-button>
          </div>
        </template>
      </template>
    </template>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import DashboardView from './DashboardView.vue'
import WidgetConfig from './WidgetConfig.vue'
import useServices from '@/database/useServices'

export default defineComponent({
  name: 'DashboardContent',
  components: {
    DashboardView,
    WidgetConfig,
  },
  props: {
    loadingState: {
      type: Object as PropType<{ initializing: boolean; widgets: boolean }>,
      required: true,
    },
    showDashboardsList: {
      type: Boolean,
      required: true,
    },
    listOffset: {
      type: Number,
      required: true,
    },
    selectedDashboardId: {
      type: String as PropType<string | null>,
      default: null,
    },
    dashboardWidgets: {
      type: Array as PropType<WidgetModel[]>,
      required: true,
    },
    timeRange: {
      type: Array as unknown as PropType<[string, string]>,
      required: true,
    },
    timeRangeType: {
      type: String as PropType<'live' | 'static'>,
      required: true,
    },
    duration: {
      type: Number,
      required: true,
    },
    isEmpty: {
      type: Boolean,
      required: true,
    },
    selectedDashboardHasWidgets: {
      type: Boolean,
      required: true,
    },
    isAddingWidget: {
      type: Boolean,
      default: false,
    },
    editingWidget: {
      type: Object as PropType<WidgetModel | null>,
      default: null,
    },
  },
  emits: [
    'create-dashboard',
    'add-visualization',
    'layout-changed',
    'edit-widget',
    'remove-widget',
    'refresh-widgets',
    'create-widget',
    'cancel-add',
  ],
  computed: {
    detailLeftValue(): string {
      return this.showDashboardsList ? `${this.listOffset}px` : '0px'
    },
  },
  methods: {
    cancelAddWidget(): void {
      this.$emit('cancel-add')
    },
    async handleSaveWidgetConfig(payload: Partial<WidgetModel>): Promise<void> {
      if (this.editingWidget?.id) {
        const { widgetService } = useServices()
        await widgetService.update(this.editingWidget.id, payload)
        this.$message.success(String(this.$t('common.saveSuccess') || 'Saved'))
        this.$emit('refresh-widgets')
      } else {
        this.$emit('create-widget', payload)
      }
      this.$emit('cancel-add')
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/variable.scss';
@import '@/assets/scss/mixins.scss';

.dashboards-view {
  height: calc(100% - 48px);
  margin-top: 48px;
  overflow: auto;
  transition: all 0.3s ease-in-out;
}
.full-height {
  height: 100%;
  margin-top: 0;
}

.dashboard-skeleton-page,
.widget-skeleton-page {
  margin: 12px; // Match the widget grid inset.
  overflow-x: hidden;
}

.dashboard-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 24px;
  text-align: center;
  color: var(--color-text-default);

  > .el-icon,
  > i {
    font-size: 32px;
    color: var(--color-text-light);
    margin-bottom: 12px;
  }

  h2 {
    margin: 0 0 8px;
    font-size: 15px;
    font-weight: 600;
    color: var(--color-text-title);
  }

  p {
    margin: 0 0 16px;
    max-width: 420px;
    font-size: 13px;
    color: var(--color-text-light);
  }

  .el-button--primary {
    height: 32px;
    padding: 0 16px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 500;
  }
}
</style>

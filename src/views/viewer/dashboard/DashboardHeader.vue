<template>
  <div v-if="!isAddingWidget" class="dashboard-header" :style="{ left: leftValue }">
    <div class="header-container">
      <div
        v-if="!showDashboardsList"
        class="sidebar-toggle-button"
        :title="$t('viewer.dashboards')"
        @click="$emit('toggle-list', true)"
      >
        <i class="iconfont icon-show-connections"></i>
      </div>
      <div class="header-main-content">
        <transition name="el-zoom-in-top" mode="out-in">
          <div v-if="editingInTopbar" key="edit" class="dashboard-edit-form">
            <el-input
              ref="editNameInput"
              v-model="editDashboard.name"
              size="small"
              class="name-input"
              :placeholder="$t('connections.name')"
              @keyup.enter="handleSaveDashboardEdit"
              @keyup.esc="cancelEditTopbar"
            />
            <el-input
              v-model="editDashboard.description"
              size="small"
              class="description-input"
              :placeholder="$t('viewer.description')"
              @keyup.enter="handleSaveDashboardEdit"
              @keyup.esc="cancelEditTopbar"
            />
            <el-button size="small" type="primary" @click="handleSaveDashboardEdit">
              {{ $t('common.save') }}
            </el-button>
            <el-button size="small" class="cancel-button" @click="cancelEditTopbar">
              {{ $t('common.cancel') }}
            </el-button>
          </div>
          <div v-else key="default" class="dashboard-view-section">
            <!-- With the list open, its selected row already names the dashboard -->
            <template v-if="!showDashboardsList">
              <el-select
                :model-value="selectedDashboardId"
                size="small"
                :placeholder="$t('viewer.dashboard')"
                style="width: 180px"
                @change="$emit('dashboard-selected', $event)"
              >
                <el-option
                  v-for="dashboard in dashboards"
                  :key="dashboard.id"
                  :label="dashboard.name"
                  :value="dashboard.id"
                />
              </el-select>
              <a
                v-if="selectedDashboard"
                href="javascript:;"
                class="dashboard-edit-icon"
                :title="$t('common.edit')"
                @click="toEditDashboard"
              >
                <el-icon class="el-icon-edit"><el-icon-edit /></el-icon>
              </a>
            </template>
            <TimeRangeSelect
              v-if="selectedDashboard"
              :model-value="timeRangeModel"
              size="small"
              compact
              :time-range-type="timeRangeType"
              :duration="duration"
              @range-relative="$emit('time-range-select', $event)"
            />
            <div class="flex-spacer"></div>
            <el-button
              v-if="selectedDashboard"
              size="small"
              class="add-widget-button"
              icon="el-icon-plus"
              @click="$emit('add-visualization')"
            >
              {{ $t('viewer.addWidget') }}
            </el-button>
          </div>
        </transition>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import TimeRangeSelect from '@/components/TimeRangeSelect.vue'

export default defineComponent({
  name: 'DashboardHeader',
  components: {
    TimeRangeSelect,
  },
  props: {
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
    dashboards: {
      type: Array as PropType<DashboardModel[]>,
      required: true,
    },
    selectedDashboard: {
      type: Object as PropType<DashboardModel | null>,
      default: null,
    },
    timeRangeModel: {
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
    isAddingWidget: {
      type: Boolean,
      required: true,
    },
  },
  emits: ['toggle-list', 'dashboard-selected', 'time-range-select', 'add-visualization', 'save-dashboard'],
  data() {
    return {
      editingInTopbar: false,
      editDashboard: { name: '', description: '' } as Partial<DashboardModel>,
    }
  },
  computed: {
    leftValue(): string {
      return this.showDashboardsList ? `${this.listOffset}px` : '0px'
    },
  },
  methods: {
    toEditDashboard(): void {
      if (!this.selectedDashboard) return
      this.editingInTopbar = true
      this.editDashboard = {
        name: this.selectedDashboard.name,
        description: this.selectedDashboard.description,
      }
      this.$nextTick(() => {
        const input = this.$refs.editNameInput as unknown as { focus(): void }
        input?.focus?.()
      })
    },
    async handleSaveDashboardEdit(): Promise<void> {
      if (!this.selectedDashboard?.id) return
      const updates = {
        id: this.selectedDashboard.id,
        ...this.editDashboard,
      }
      this.$emit('save-dashboard', updates)
      this.cancelEditTopbar()
    },
    cancelEditTopbar(): void {
      this.editingInTopbar = false
      this.editDashboard = { name: '', description: '' }
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/variable.scss';
@import '@/assets/scss/mixins.scss';

.dashboard-header {
  position: absolute;
  height: 48px;
  top: 0;
  right: 0;
  z-index: 999;
  transition: all 0.3s ease-in-out;

  .header-container {
    display: flex;
    align-items: center;
    height: 100%;
    // Lines up with the 12px inset of the widgets below
    padding: 0 12px;

    .sidebar-toggle-button {
      margin-right: 16px;

      .icon-show-connections {
        font-size: 18px;
        cursor: pointer;
        color: var(--color-text-default);
        &:hover {
          color: var(--color-main-green);
        }
      }
    }

    .header-main-content {
      display: flex;
      align-items: center;
      flex: 1;
      width: 100%;
      .flex-spacer {
        flex: 1;
      }

      .dashboard-view-section,
      .dashboard-edit-form {
        display: flex;
        align-items: center;
        width: 100%;
        gap: 8px;
      }

      // Same 32px height as the toolbar controls; the gap does the spacing.
      .dashboard-edit-form {
        .name-input {
          width: 200px;
        }
        .description-input {
          flex: 0 1 280px;
          min-width: 120px;
        }
        .el-button {
          height: 32px;
          padding: 0 12px;
          border-radius: 6px;
          font-size: 13px;
        }
        .el-button + .el-button {
          margin-left: 0;
        }
      }

      // Renaming is a secondary action: the pencil is only revealed while the
      // dashboard switcher is hovered or the pencil is focused.
      .dashboard-edit-icon {
        display: inline-flex;
        align-items: center;
        margin-left: 4px;
        color: var(--color-text-light);
        opacity: 0;
        transition:
          opacity 0.15s ease,
          color 0.15s ease;

        &:hover,
        &:focus {
          color: var(--color-main-green);
          opacity: 1;
        }

        .el-icon-edit {
          font-size: 15px;
        }
      }
      // Hovering the dashboard switcher reveals it.
      .dashboard-view-section > .el-select:hover + .dashboard-edit-icon {
        opacity: 1;
      }

      // Element's small button (1px border, 32px) with the theme's colours.
      .add-widget-button.el-button,
      .cancel-button.el-button {
        flex-shrink: 0;
        height: 32px;
        padding: 0 12px;
        line-height: 30px;
        border: 1px solid var(--color-border-default);
        border-radius: 6px;
        background: var(--color-bg-normal);
        color: var(--color-text-title);
        font-size: 13px;
        font-weight: 500;
        transition:
          color 0.15s ease,
          border-color 0.15s ease;

        i,
        .el-icon {
          font-size: 14px;
        }

        &:hover,
        &:focus {
          border-color: var(--color-main-green);
          background: var(--color-bg-normal);
          color: var(--color-main-green);
        }
      }
    }
  }
}
</style>

<template>
  <div class="widget-config card-form" :class="{ 'is-wide': isWide }">
    <div class="topbar">
      <div class="topbar-left">
        <a href="javascript:;" @click="$emit('cancel')">
          <el-icon class="el-icon-arrow-left"><el-icon-arrow-left /></el-icon>{{ $t('common.back') }}
        </a>
      </div>
      <div class="topbar-center">
        <h2>{{ $t('viewer.addVisualization') }}</h2>
      </div>
      <div class="topbar-right">
        <a href="javascript:;" class="connect-btn" @click="handleSave">{{ $t('common.save') }}</a>
      </div>
    </div>

    <div ref="body" class="widget-config-body">
      <div class="widget-config-content">
        <!-- Preview: left column when wide, first block when narrow -->
        <div class="preview-column">
          <section class="config-section">
            <div class="config-section-head">
              <h3 class="config-section-title">{{ $t('viewer.preview') }}</h3>
              <el-tooltip :content="$t('viewer.refreshPreview')" placement="top">
                <a href="javascript:;" class="icon-oper" @click="refreshPreview">
                  <el-icon class="el-icon-refresh-right"><el-icon-refresh-right /></el-icon>
                </a>
              </el-tooltip>
            </div>
            <div class="preview-card">
              <div class="preview-card-header">
                <span class="preview-card-title">{{ previewTitle }}</span>
              </div>
              <div class="preview-body">
                <div v-if="!formModel.type" class="preview-placeholder">{{ $t('common.noData') }}</div>
                <div v-else-if="previewWidget" class="preview-widget">
                  <WidgetRenderer
                    :key="`preview-${previewRefreshKey}`"
                    :widget="previewWidget"
                    :data="previewData || undefined"
                    style="width: 100%; height: 100%"
                  />
                </div>
              </div>
            </div>
          </section>
        </div>

        <el-form ref="form" class="widget-form" label-position="top" :model="formModel" :rules="rules">
          <!-- General Settings -->
          <section class="config-section">
            <div class="config-section-head">
              <h3 class="config-section-title">{{ $t('viewer.general') }}</h3>
            </div>
            <el-card shadow="never" class="item-card">
              <el-form-item :label="$t('viewer.type')" prop="type">
                <el-select v-model="formModel.type" size="small">
                  <el-option
                    v-for="type in availableTypes"
                    :key="type"
                    :label="type.charAt(0).toUpperCase() + type.slice(1)"
                    :value="type"
                  />
                </el-select>
              </el-form-item>
              <el-form-item :label="$t('viewer.title')" prop="title">
                <el-input v-model="formModel.title" size="small" />
              </el-form-item>
            </el-card>
          </section>

          <!-- Type-Specific Options -->
          <section v-if="formModel.type" class="config-section">
            <div class="config-section-head">
              <h3 class="config-section-title">{{ formModel.type }} {{ $t('viewer.options') }}</h3>
            </div>
            <component :is="optionsComponent" v-model:options="widgetOptionsModel" />
          </section>

          <!-- Threshold Configuration -->
          <section class="config-section">
            <div class="config-section-head">
              <h3 class="config-section-title">{{ $t('viewer.thresholds') }}</h3>
            </div>
            <el-card shadow="never" class="item-card">
              <ThresholdEditor v-model="thresholds" v-model:thresholds-type="thresholdsType" />
            </el-card>
          </section>

          <!-- Data Source -->
          <section class="config-section">
            <div class="config-section-head">
              <h3 class="config-section-title">{{ $t('viewer.dataSource') }}</h3>
            </div>
            <el-card shadow="never" class="item-card">
              <el-form-item :label="$t('viewer.connection')" prop="connectionId">
                <ConnectionSelect v-model="formModel.connectionId" width="100%" size="small" />
              </el-form-item>
              <el-form-item :label="$t('viewer.topicPattern')" prop="topicPattern">
                <TopicSelect
                  v-model="formModel.topicPattern"
                  :connection-id="formModel.connectionId || ''"
                  width="100%"
                  size="small"
                />
              </el-form-item>
              <el-form-item :label="$t('viewer.valueField')" title="JSON path or field name for data extraction">
                <el-input v-model="formModel.valueField" size="small" placeholder="$.temp or temp" />
              </el-form-item>
            </el-card>
          </section>

          <!-- Schema -->
          <section class="config-section">
            <div class="config-section-head">
              <h3 class="config-section-title">{{ $t('script.schemaTab') }}</h3>
            </div>
            <el-card shadow="never" class="item-card">
              <!-- Schema Validation Warning -->
              <div v-if="formModel.schemaValidationState === 'invalid'" class="schema-warning">
                <el-alert
                  :title="formModel.schemaValidationError || 'Schema validation is failing'"
                  type="warning"
                  :closable="false"
                  show-icon
                />
              </div>

              <el-form-item :label="$t('script.schemaType')">
                <el-select v-model="formModel.schemaType" size="small">
                  <el-option label="None" :value="undefined" />
                  <el-option label="Protobuf" value="protobuf" />
                  <el-option label="Avro" value="avro" />
                </el-select>
              </el-form-item>
              <el-form-item :label="$t('script.schemaName')" title="Select stored schema">
                <el-select
                  v-model="formModel.schemaId"
                  size="small"
                  :disabled="!formModel.schemaType"
                  @change="handleSchemaChange"
                >
                  <el-option
                    v-for="schema in availableSchemas"
                    :key="schema.id"
                    :value="schema.id"
                    :label="schema.name"
                  />
                </el-select>
              </el-form-item>
              <el-form-item
                v-if="formModel.schemaType === 'protobuf'"
                :label="$t('viewer.messageName')"
                title="Protobuf message name"
              >
                <el-input v-model="formModel.schemaMessageName" size="small" placeholder="MyMessage" />
              </el-form-item>
              <el-form-item>
                <template #label>
                  <span class="label-with-hint">
                    {{ $t('viewer.fallbackValue') }}
                    <el-tooltip :content="$t('viewer.fallbackValueTip')" placement="top">
                      <el-icon class="el-icon-warning-outline icon-oper"><el-icon-warning-outline /></el-icon>
                    </el-tooltip>
                  </span>
                </template>
                <el-input v-model.number="formModel.fallbackValue" type="number" size="small" placeholder="0" />
              </el-form-item>
            </el-card>
          </section>
        </el-form>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import BigNumberConfig from '@/components/widget-configs/BigNumberConfig.vue'
import GaugeConfig from '@/components/widget-configs/GaugeConfig.vue'
import LineConfig from '@/components/widget-configs/LineConfig.vue'
import ConnectionSelect from '@/components/ConnectionSelect.vue'
import TopicSelect from '@/components/TopicSelect.vue'
import ThresholdEditor from '@/components/ThresholdEditor.vue'
import { widgetRegistry } from '@/widgets/widgetRegistry'
import WidgetRenderer from '@/widgets/WidgetRenderer.vue'
import useServices from '@/database/useServices'

// Schema file extension per schema type (used to filter the schema picker).
const SCHEMA_EXTENSIONS: Record<string, string> = { protobuf: 'proto', avro: 'avsc' }

function createBaseFormModel(): Partial<WidgetModel> {
  return {
    type: 'Big Number' as WidgetType,
    title: '',
    x: 0,
    y: 0,
    w: 4,
    h: 6,
    static: false,
    connectionId: '',
    topicPattern: '',
    valueField: '',
    fallbackValue: 0,
    schemaType: undefined,
    schemaId: '',
    schemaMessageName: '',
    widgetOptions: {},
  }
}

export default defineComponent({
  name: 'WidgetConfig',
  components: {
    ConnectionSelect,
    TopicSelect,
    WidgetRenderer,
    BigNumberConfig,
    GaugeConfig,
    LineConfig,
    ThresholdEditor,
  },
  props: {
    initialWidget: {
      type: Object as PropType<Partial<WidgetModel> | null>,
      default: null,
    },
  },
  emits: ['cancel', 'save'],
  data() {
    return {
      // Schema management (following UseScript pattern)
      availableSchemas: [] as ScriptModel[],
      formModel: createBaseFormModel(),
      // Threshold configuration (shared across all types)
      thresholds: [] as any[],
      thresholdsType: 'Absolute' as 'Absolute' | 'Percentage',
      // Preview refresh key to force re-rendering
      previewRefreshKey: 0,
      // Flag to track initialization to prevent clearing schema values during setup
      isInitializing: true,
      // === LAYOUT WIDTH ===
      isWide: false,
      widthObserver: null as ResizeObserver | null,
    }
  },
  computed: {
    availableTypes() {
      return widgetRegistry.getAvailableTypes()
    },
    previewWidget(): WidgetModel | null {
      if (!this.formModel.type) return null
      const defaults = widgetRegistry.getDefaultOptions(this.formModel.type)

      const previewOptions = {
        ...defaults,
        ...this.formModel.widgetOptions,
        color: this.formModel.widgetOptions?.color || '#00B572',
      }

      return {
        id: 'preview-widget',
        dashboardId: 'preview',
        type: this.formModel.type,
        title: this.formModel.title || 'Sample Widget',
        schemaType: this.formModel.schemaType,
        schemaId: this.formModel.schemaId || '',
        schemaMessageName: this.formModel.schemaMessageName || '',
        fallbackValue: this.formModel.fallbackValue || 0,
        widgetOptions: previewOptions,
        x: this.formModel.x ?? 0,
        y: this.formModel.y ?? 0,
        w: this.formModel.w ?? 4,
        h: this.formModel.h ?? 4,
        static: this.formModel.static ?? false,
        connectionId: this.formModel.connectionId || '',
        topicPattern: this.formModel.topicPattern || '',
        valueField: this.formModel.valueField || '',
      } as WidgetModel
    },
    /**
     * Title shown in the preview card header: the widget title when set, else the
     * type name, matching how the dashboard card header reads.
     */
    previewTitle(): string {
      return this.formModel.title || this.formModel.type || ''
    },
    rules() {
      return {
        type: [{ required: true, message: this.$t('common.inputRequired') }],
        connectionId: [
          {
            required: true,
            message: this.$t('common.inputRequired'),
            validator: (rule: any, value: any, callback: any) => {
              if (!this.formModel.connectionId) {
                callback(new Error(String(this.$t('common.inputRequired'))))
              } else {
                callback()
              }
            },
          },
        ],
        topicPattern: [
          {
            required: true,
            message: this.$t('common.inputRequired'),
            validator: (rule: any, value: any, callback: any) => {
              if (!this.formModel.topicPattern) {
                callback(new Error(String(this.$t('common.inputRequired'))))
              } else {
                callback()
              }
            },
          },
        ],
      }
    },
    defaultTitle(): string {
      return this.formModel.title || 'New Widget'
    },
    previewValue() {
      if (!this.formModel.type) return null
      const seed = this.previewRefreshKey * 1000 + this.formModel.type.length
      switch (this.formModel.type) {
        case 'Big Number':
          return Math.round((75 + Math.sin(seed) * 10) * 10) / 10
        case 'Gauge':
          return Math.round((68 + Math.cos(seed) * 15) * 10) / 10
        default:
          return null
      }
    },
    previewChartData() {
      if (!this.formModel.type) return null
      const seed = this.previewRefreshKey * 1000 + this.formModel.type.length

      const now = new Date()
      const xData: string[] = []
      const seriesData: number[] = []

      for (let i = 29; i >= 0; i--) {
        const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000)
        xData.push(date.toISOString().split('T')[0])

        let value: number
        const randomSeed = (seed + i) * 0.1
        switch (this.formModel.type) {
          case 'Big Number':
            value = 20 + Math.sin(randomSeed) * 5 + Math.sin(i * 0.2 + seed) * 3
            break
          case 'Line': {
            // Create more dramatic variations to make smooth/rough difference visible
            const baseValue = 50
            const wave1 = Math.sin(i * 0.4 + seed) * 25 // Primary wave
            const wave2 = Math.sin(i * 0.8 + seed * 0.5) * 15 // Secondary wave
            const wave3 = Math.sin(i * 1.5 + seed * 0.3) * 8 // High frequency wave
            const noise = (Math.random() - 0.5) * 10 // Random noise

            // Add some sharp transitions to make the difference more visible
            const sharpTransition = i % 8 === 0 ? (Math.random() - 0.5) * 30 : 0

            value = baseValue + wave1 + wave2 + wave3 + noise + sharpTransition
            break
          }
          default:
            value = 50 + Math.sin(randomSeed) * 30
        }
        seriesData.push(Math.round(value * 100) / 100)
      }

      return {
        xData,
        seriesData: [
          {
            name: 'value',
            data: seriesData,
          },
        ],
      }
    },
    previewData() {
      if (!this.formModel.type) return null

      const chartData = this.previewChartData
      const value = this.previewValue

      switch (this.formModel.type) {
        case 'Big Number':
          return {
            value,
            fieldName: this.formModel.valueField || 'temperature',
            chartData: chartData || { xData: [], seriesData: [{ name: 'value', data: [] }] },
          } as BigNumberData
        case 'Gauge':
          return {
            value,
          } as GaugeData
        case 'Line':
          return {
            chartData: chartData || { xData: [], seriesData: [{ name: 'value', data: [] }] },
          } as LineData
        default:
          return null
      }
    },
    vueForm(): VueForm {
      return this.$refs.form as VueForm
    },
    optionsComponent() {
      switch (this.formModel.type) {
        case 'Big Number':
          return BigNumberConfig
        case 'Gauge':
          return GaugeConfig
        case 'Line':
          return LineConfig
        default:
          return null
      }
    },
    widgetOptionsModel: {
      get(): GaugeWidgetOptions | BigNumberWidgetOptions | LineWidgetOptions {
        return this.formModel.widgetOptions || {}
      },
      set(val: GaugeWidgetOptions | BigNumberWidgetOptions | LineWidgetOptions) {
        this.formModel.widgetOptions = val
      },
    },
  },
  watch: {
    'formModel.type'(newType: WidgetType, oldType: WidgetType) {
      if (!newType || this.isInitializing) return

      // Only apply defaults if switching to a type without existing options
      if (!this.formModel.widgetOptions || oldType !== newType) {
        const defaults = widgetRegistry.getDefaultOptions(newType)
        this.formModel.widgetOptions = {
          ...defaults,
          // Preserve thresholds across type changes
          thresholds: this.formModel.widgetOptions?.thresholds || [],
          thresholdsType: this.formModel.widgetOptions?.thresholdsType || 'Absolute',
        }
      }
    },
    initialWidget: {
      immediate: false,
      async handler() {
        await this.initializeComponent()
      },
    },
    async 'formModel.schemaType'(newType: string, oldType: string) {
      await this.loadSchemas()

      // Only clear if user actively changed schema type (not during initialization)
      if (!this.isInitializing && newType !== oldType) {
        this.formModel.schemaId = ''
        this.formModel.schemaMessageName = ''
      }
    },
    thresholds: {
      deep: true,
      handler() {
        this.updateThresholds(this.thresholds, this.thresholdsType)
      },
    },
    thresholdsType() {
      this.updateThresholds(this.thresholds, this.thresholdsType)
    },
  },
  async created() {
    await this.initializeComponent()
  },
  mounted() {
    this.setupWidthObserver()
  },
  beforeUnmount() {
    this.widthObserver?.disconnect()
    this.widthObserver = null
  },
  methods: {
    // === INITIALIZATION METHODS ===
    getBaseFormModel(): Partial<WidgetModel> {
      return createBaseFormModel()
    },
    resetFormModel() {
      this.formModel = this.getBaseFormModel()
      this.thresholds = []
      this.thresholdsType = 'Absolute'
    },
    initializeFormModel(widget?: Partial<WidgetModel>) {
      this.resetFormModel()

      if (widget) {
        this.applyWidgetData(widget)
      } else {
        this.applyDefaults()
      }

      this.initializeDerivedState()
    },
    applyWidgetData(widget: Partial<WidgetModel>) {
      this.formModel = {
        ...this.getBaseFormModel(),
        ...widget,
        widgetOptions: widget.widgetOptions ? { ...widget.widgetOptions } : undefined,
      }
    },
    applyDefaults() {
      const defaultType = 'Big Number' as WidgetType
      this.formModel = {
        ...this.getBaseFormModel(),
        type: defaultType,
        widgetOptions: { ...widgetRegistry.getDefaultOptions(defaultType) },
      }
    },
    initializeDerivedState() {
      // Initialize thresholds from widget options
      if (this.formModel.widgetOptions) {
        this.thresholds = [...(this.formModel.widgetOptions.thresholds || [])]
        this.thresholdsType = this.formModel.widgetOptions.thresholdsType || 'Absolute'
      }
    },
    // === THRESHOLD MANAGEMENT ===
    updateThresholds(thresholds: any[], type: 'Absolute' | 'Percentage') {
      if (!this.formModel.widgetOptions) {
        this.formModel.widgetOptions = {}
      }
      this.formModel.widgetOptions.thresholds = [...thresholds]
      this.formModel.widgetOptions.thresholdsType = type
    },
    /**
     * Two columns from 880px of body width (see `.is-wide`). Use a
     * ResizeObserver instead of container queries to preserve layout parity.
     */
    setupWidthObserver(): void {
      const body = this.$refs.body as HTMLElement | undefined
      if (!body) return

      // 8px wider body than the 880px rule, so the switch needs 888.
      const update = (width: number) => (this.isWide = width >= 888)
      this.widthObserver = new ResizeObserver(([entry]) => update(entry.contentRect.width))
      this.widthObserver.observe(body)
      update(body.clientWidth)
    },
    async initializeComponent() {
      this.isInitializing = true

      try {
        // 1. Initialize form model (also seeds the derived threshold state)
        this.initializeFormModel(this.initialWidget || undefined)

        // 2. Load external data
        await this.loadSchemas()
      } finally {
        this.isInitializing = false
      }
    },
    // === SCHEMA METHODS ===
    async loadSchemas() {
      const { scriptService } = useServices()
      const schemas: ScriptModel[] = (await scriptService.getAllSchema()) ?? []

      const extension = this.formModel.schemaType ? SCHEMA_EXTENSIONS[this.formModel.schemaType] : undefined
      if (!extension) {
        this.availableSchemas = []
        return
      }

      this.availableSchemas = schemas.filter((s) => s.name.endsWith(extension))
    },
    handleSchemaChange() {
      this.formModel.schemaMessageName = ''
    },
    // === PREVIEW METHODS ===
    refreshPreview() {
      this.previewRefreshKey++
    },
    // === SAVE METHODS ===
    handleSave() {
      this.vueForm.validate((valid: boolean) => {
        if (!valid) {
          this.$message.warning(String(this.$t('viewer.inputValidationFailed')))
          return
        }

        try {
          if (!this.formModel.type) {
            throw new Error(String(this.$t('viewer.widgetTypeRequired')))
          }

          if (!this.formModel.connectionId) {
            throw new Error(String(this.$t('viewer.connectionRequired')))
          }

          if (!this.formModel.topicPattern) {
            throw new Error(String(this.$t('viewer.topicPatternRequired')))
          }

          this.formModel.schemaValidationState = undefined
          this.formModel.schemaValidationError = undefined

          const payload: Partial<WidgetModel> = {
            ...this.formModel,
            title: this.defaultTitle,
          }

          this.$emit('save', payload)
        } catch (error) {
          this.$log?.error?.(`[WIDGET_CONFIG] Save error: ${(error as Error).toString()}`)
          this.$message.error(`Configuration error: ${(error as Error).message}`)
        }
      })
    },
  },
})
</script>

<style lang="scss" scoped>
.widget-config {
  display: flex;
  flex-direction: column;
  height: 100%;
  // Same 12px inset as the canvas cards.
  padding: 0 12px;

  .topbar {
    -webkit-app-region: drag;
    position: sticky;
    top: 0;
    z-index: 1000;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    // 48px bar + 1px: the divider continues the list panel's top border.
    height: 49px;
    background-color: var(--color-bg-primary);
    border-bottom: 1px solid var(--color-border-default);
    // With the list open the divider starts one inset left; see `.with-list`.
    margin: 0;
    padding: 0;

    a {
      -webkit-app-region: no-drag;
    }

    .topbar-center h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--color-text-title);
    }

    .connect-btn {
      font-size: 13px;
      font-weight: 500;
    }
  }

  &.with-list .topbar {
    margin-left: -12px;
    padding-left: 12px;
  }

  .widget-config-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 16px 0 40px;
  }

  .widget-config-content {
    max-width: 1200px;
  }

  // Narrow (default): one column, preview first, not sticky.
  .preview-column {
    margin-bottom: 20px;

    .config-section {
      margin-bottom: 0;
    }
  }

  // Wide: preview on the left and sticky, all form groups on the right.
  &.is-wide .widget-config-content {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(360px, 440px);
    column-gap: 16px;
    align-items: start;
  }

  &.is-wide .preview-column {
    position: sticky;
    top: 0;
    margin-bottom: 0;
  }

  .config-section {
    margin-bottom: 20px;

    &:last-child {
      margin-bottom: 0;
    }
  }

  .config-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    // Fixed height: the refresh icon's line box would add 1px.
    height: 20px;
    margin-bottom: 8px;

    .config-section-title {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--color-text-title);
    }
  }

  // Card styling shared by every group. `> .el-card__body` adds a step so this
  // beats `.card-form .item-card .el-card__body` (padding 10px 20px) in base.scss.
  .item-card {
    margin: 0;
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    background: var(--color-bg-normal);
    box-shadow: none;

    :deep(> .el-card__body) {
      padding: 16px;
    }
  }

  // The colour swatch row should be as tall as the other controls.
  :deep(.color-picker-item .el-form-item__content) {
    height: 32px !important;
  }

  .icon-oper {
    color: var(--color-text-light);
    transition: 0.2s color ease;

    &:hover {
      color: var(--color-main-green);
    }

    .el-icon-refresh-right {
      font-size: 15px;
    }
  }

  // Preview card mirrors a dashboard widget card.
  .preview-card {
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    background: var(--color-bg-normal);
    overflow: hidden;

    .preview-card-header {
      display: flex;
      align-items: center;
      height: 40px;
      padding: 0 16px;
    }

    .preview-card-title {
      min-width: 0;
      font-size: 13px;
      font-weight: 500;
      color: var(--color-text-title);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .preview-body {
      width: 100%;
      height: 260px;
      display: flex;
      align-items: center;
      justify-content: center;
      // No padding so the Big Number sparkline can reach the card edges.
      padding: 0;

      .preview-placeholder {
        color: var(--color-text-light);
        font-size: 13px;
      }

      .preview-widget {
        width: 100%;
        height: 100%;
      }
    }
  }

  // Labels above the controls, full-width controls.
  // Prefixed with `.widget-config-content` so these outrank the `.card-form
  // .el-form .el-form-item*` rules in base.scss (label height/line-height 43px,
  // item margin 0) instead of relying on style injection order.
  :deep(.widget-config-content .widget-form) {
    min-width: 0;

    .el-form-item {
      margin-bottom: 16px;

      &:last-child {
        margin-bottom: 0;
      }
    }

    // Paired fields sit in their own columns, where each item is a last child
    .el-row:not(:last-child) .el-form-item {
      margin-bottom: 16px;
    }

    .el-form-item .el-form-item__label {
      display: block;
      float: none;
      width: auto;
      height: auto;
      padding: 0 0 6px;
      margin: 0;
      line-height: 1.4;
      font-size: 13px;
      font-weight: 500;
      color: var(--color-text-default);
    }

    .el-form-item .el-form-item__content {
      width: 100%;
      margin-left: 0;
      line-height: normal;
    }

    .el-input,
    .el-select,
    .el-autocomplete {
      width: 100%;
    }
  }

  // Form items rendered by the type-specific config components.
  :deep(.widget-config-section .item-card) {
    margin: 0;
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    background: var(--color-bg-normal);
    box-shadow: none;

    > .el-card__body {
      padding: 16px;
    }
  }

  .el-color-picker__trigger {
    border-color: var(--color-border-default) !important;
    background-color: var(--color-bg-normal) !important;
  }

  .el-select .el-input .el-select__caret {
    color: var(--color-text-default);
  }

  // Hint icon next to a form label (same pattern as the settings page).
  .label-with-hint {
    display: inline-flex;
    align-items: center;
    gap: 4px;

    .icon-oper {
      font-size: 13px;
    }
  }

  .schema-warning {
    margin-bottom: 16px;
  }
}

.el-input input[type='number'] {
  -moz-appearance: textfield;
  appearance: textfield;
}
.el-input input[type='number']::-webkit-inner-spin-button,
.el-input input[type='number']::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.btn-props-plus,
.btn-delete {
  color: var(--color-main-green);
  &:hover {
    color: var(--color-minor-green);
  }
}

:deep(.el-form-item__error) {
  display: none;
}
</style>

<style lang="scss">
body.dark,
body.night {
  .el-select-dropdown {
    background-color: var(--color-bg-messagebox) !important;
    border-color: var(--color-border-default) !important;

    .el-select-dropdown__item {
      color: var(--color-text-default) !important;

      &:hover {
        background-color: var(--color-bg-item) !important;
      }

      &.selected {
        color: var(--color-main-green) !important;
        background-color: var(--color-bg-item) !important;
      }
    }
  }

  .el-color-dropdown {
    background-color: var(--color-bg-messagebox) !important;
    border-color: var(--color-border-default) !important;

    .el-color-dropdown__value,
    .el-color-picker__btns {
      background-color: var(--color-bg-normal) !important;

      .el-button {
        background-color: var(--color-bg-normal) !important;
        border-color: var(--color-border-default) !important;
        color: var(--color-text-default) !important;

        &:hover {
          background-color: var(--color-bg-item) !important;
          border-color: var(--color-main-green) !important;
          color: var(--color-main-green) !important;
        }
      }
    }
  }
}
</style>

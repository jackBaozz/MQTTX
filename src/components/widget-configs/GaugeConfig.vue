<template>
  <div class="widget-config-section">
    <el-card shadow="never" class="item-card">
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item :label="$t('viewer.min')">
            <el-input v-model="localMin" type="number" size="small" step="1" :placeholder="$t('viewer.auto')" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item :label="$t('viewer.max')">
            <el-input v-model="localMax" type="number" size="small" step="1" :placeholder="$t('viewer.auto')" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item :label="$t('viewer.decimals')">
            <el-input v-model="localDecimals" type="number" size="small" :min="0" :max="6" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item :label="$t('viewer.unit')">
            <el-input v-model="localUnit" size="small" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item :label="$t('viewer.color')" class="color-picker-item">
        <el-color-picker v-model="localColor" size="small" color-format="hex" :predefine="predefineColors" />
      </el-form-item>
    </el-card>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { defineColors } from '@/utils/colors'

export default defineComponent({
  name: 'GaugeConfig',
  props: {
    options: {
      type: Object as PropType<GaugeWidgetOptions>,
      required: true,
    },
  },
  emits: ['update:options'],
  data() {
    return {
      localMin: '',
      localMax: '',
      localDecimals: '1',
      localUnit: '',
      localColor: '#00B572',
      isUpdatingFromProps: false,
    }
  },
  computed: {
    predefineColors(): string[] {
      return defineColors
    },
  },
  watch: {
    options: {
      deep: true,
      handler() {
        this.syncFromProps()
      },
    },
    localMin() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
    localMax() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
    localDecimals() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
    localUnit() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
    localColor() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
  },
  mounted() {
    this.syncFromProps()
  },
  methods: {
    syncFromProps() {
      this.isUpdatingFromProps = true

      const o = this.options || {}
      this.localMin = o.min !== undefined ? String(o.min) : ''
      this.localMax = o.max !== undefined ? String(o.max) : ''
      this.localDecimals = o.decimals !== undefined ? String(o.decimals) : '1'
      this.localUnit = o.unit || ''
      this.localColor = o.color || '#00B572'

      // Reset flag after Vue's next tick to allow normal updates
      this.$nextTick(() => {
        this.isUpdatingFromProps = false
      })
    },
    emitOptions() {
      const minNum = Number(this.localMin)
      const maxNum = Number(this.localMax)
      const decNum = Number(this.localDecimals)
      const next: GaugeWidgetOptions = {
        ...this.options,
        min: this.localMin === '' || isNaN(minNum) ? undefined : minNum,
        max: this.localMax === '' || isNaN(maxNum) ? undefined : maxNum,
        decimals: isNaN(decNum) ? 1 : Math.min(Math.max(decNum, 0), 6),
        unit: this.localUnit || '',
        color: this.localColor || '#00B572',
      }
      this.$emit('update:options', next)
    },
  },
})
</script>

<style lang="scss" scoped>
@import '@/assets/scss/mixins';

@include color-picker-item;
</style>

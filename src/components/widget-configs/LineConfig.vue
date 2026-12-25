<template>
  <div class="widget-config-section">
    <el-card shadow="never" class="item-card">
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item :label="$t('viewer.smoothLines')">
            <el-switch v-model="localSmooth" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item :label="$t('viewer.areaFill')">
            <el-switch v-model="localArea" />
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
  name: 'LineConfig',
  props: {
    options: {
      type: Object as PropType<LineWidgetOptions>,
      required: true,
    },
  },
  emits: ['update:options'],
  data() {
    return {
      localColor: '#00B572',
      localSmooth: true,
      localArea: true,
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
    localColor() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
    localSmooth() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
    localArea() {
      if (!this.isUpdatingFromProps) this.emitOptions()
    },
  },
  mounted() {
    this.syncFromProps()
  },
  methods: {
    syncFromProps() {
      // Set flag to prevent watchers from emitting during sync
      this.isUpdatingFromProps = true

      const o = this.options || {}
      this.localColor = o.color || '#00B572'
      this.localSmooth = o.smooth !== undefined ? o.smooth : true
      this.localArea = o.area !== undefined ? o.area : true

      // Reset flag after Vue's next tick to allow normal updates
      this.$nextTick(() => {
        this.isUpdatingFromProps = false
      })
    },
    emitOptions() {
      const next: LineWidgetOptions = {
        ...this.options,
        color: this.localColor || '#00B572',
        smooth: this.localSmooth,
        area: this.localArea,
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

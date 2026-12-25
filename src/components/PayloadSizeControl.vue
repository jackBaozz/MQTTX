<template>
  <div class="payload-size-control">
    <el-slider
      v-model="sliderValue"
      class="payload-size-slider"
      :min="min"
      :max="max"
      :step="step"
      :format-tooltip="formatTooltip"
      @input="handleSliderInput"
      @change="handleSliderChange"
    ></el-slider>
    <div class="payload-size-input">
      <el-select
        v-model="inputValue"
        class="payload-size-input-value"
        size="small"
        filterable
        allow-create
        default-first-option
        @change="handleInputChange"
      >
        <el-option
          v-for="(option, index) in inputOptions"
          :key="`option-${index}`"
          :label="formatInputOptionLabel(option)"
          :value="option"
        >
        </el-option>
      </el-select>
      <el-select v-model="unit" class="payload-size-input-unit" size="small" @change="handleUnitChange">
        <el-option v-for="option in unitOptions" :key="option" :label="option" :value="option"></el-option>
      </el-select>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import debounce from 'lodash/debounce'
import throttle from 'lodash/throttle'
import { formatBytes } from '@/utils/formatter'

export default defineComponent({
  name: 'PayloadSizeControl',
  props: {
    value: {
      type: Number,
      required: true,
    },
    min: {
      type: Number,
      required: true,
    },
    max: {
      type: Number,
      required: true,
    },
    step: {
      type: Number,
      required: true,
    },
    presets: {
      type: Array as PropType<number[]>,
      default: () => [],
    },
  },
  emits: ['change'],
  data() {
    return {
      sliderValue: 0,
      inputValue: 0 as number | string,
      unit: 'KB' as 'KB' | 'MB',
      unitOptions: ['KB', 'MB'] as Array<'KB' | 'MB'>,
      throttledSyncFromSlider: null as unknown as ReturnType<typeof throttle>,
      debouncedEmitChange: null as unknown as ReturnType<typeof debounce>,
    }
  },
  computed: {
    inputOptions(): number[] {
      const presets = this.presets.length ? this.presets : [this.min, this.min * 2, this.min * 4, this.min * 8]
      const unitValue = this.getUnitValue(this.unit)
      const options = presets
        .filter((preset) => preset >= this.min && preset <= this.max)
        .map((preset) => Number((preset / unitValue).toFixed(this.unit === 'MB' ? 2 : 0)))
        .filter((option) => option > 0 && Number.isFinite(option))
      return Array.from(new Set(options))
    },
  },
  watch: {
    value(newValue: number) {
      this.syncFromBytes(newValue)
    },
  },
  created() {
    this.throttledSyncFromSlider = throttle((value: number) => {
      this.syncFromBytes(value)
    }, 100)
    this.debouncedEmitChange = debounce((value: number) => {
      this.$emit('change', value)
    }, 300)
    this.syncFromBytes(this.value)
  },
  beforeUnmount() {
    this.throttledSyncFromSlider?.cancel()
    this.debouncedEmitChange?.cancel()
  },
  methods: {
    formatTooltip(value: number): string {
      return formatBytes(value)
    },
    formatInputOptionLabel(value: number): string {
      return this.unit === 'MB' ? value.toFixed(2) : Math.round(value).toString()
    },
    getUnitValue(unit: 'KB' | 'MB'): number {
      return unit === 'MB' ? 1024 * 1024 : 1024
    },
    getBestUnit(bytes: number): 'KB' | 'MB' {
      return bytes >= 1024 * 1024 ? 'MB' : 'KB'
    },
    syncFromBytes(bytes: number) {
      const safeValue = Number.isFinite(bytes) ? bytes : this.min
      this.sliderValue = safeValue
      this.unit = this.getBestUnit(safeValue)
      const unitValue = this.getUnitValue(this.unit)
      const precision = this.unit === 'MB' ? 2 : 0
      this.inputValue = Number((safeValue / unitValue).toFixed(precision))
    },
    parseInputValue(value: number | string): { value: number; unit?: 'KB' | 'MB' } | null {
      if (typeof value === 'number') {
        return Number.isFinite(value) ? { value } : null
      }
      const trimmedValue = value.trim()
      if (!trimmedValue) {
        return null
      }
      const match = trimmedValue.match(/^([0-9]+(?:\.[0-9]+)?)\s*(kb|mb)?$/i)
      if (!match) {
        return null
      }
      const numericValue = Number(match[1])
      if (!Number.isFinite(numericValue)) {
        return null
      }
      const unit = match[2] ? (match[2].toUpperCase() as 'KB' | 'MB') : undefined
      return { value: numericValue, unit }
    },
    handleSliderInput(value: number) {
      this.sliderValue = value
      this.throttledSyncFromSlider(value)
    },
    handleSliderChange(value: number) {
      this.sliderValue = value
      this.syncFromBytes(value)
      this.debouncedEmitChange(value)
    },
    handleInputChange(value: number | string) {
      if (value === '' || value === null || value === undefined) {
        return
      }
      const parsed = this.parseInputValue(value)
      if (!parsed) {
        this.syncFromBytes(this.sliderValue)
        return
      }
      if (parsed.unit) {
        this.unit = parsed.unit
      }
      const bytes = Math.round(parsed.value * this.getUnitValue(this.unit))
      this.syncFromBytes(bytes)
      this.$emit('change', bytes)
    },
    handleUnitChange() {
      this.handleInputChange(this.inputValue)
    },
  },
})
</script>

<style lang="scss" scoped>
.payload-size-control {
  display: flex;
  align-items: center;
  gap: 8px;
}

.payload-size-slider {
  width: 200px;
}

.payload-size-input {
  display: flex;
  align-items: center;
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  overflow: hidden;
  background: var(--color-bg-normal);
  height: 28px;
  margin-left: 8px;
}

.payload-size-input-value,
.payload-size-input-unit {
  &.el-select {
    height: 28px;
  }
}

.payload-size-input-value {
  &.el-select {
    width: 88px;
  }
}

.payload-size-input-unit {
  &.el-select {
    width: 60px;
  }
}

:deep(.payload-size-input .el-input__inner) {
  border: none;
  background: transparent;
  box-shadow: none;
  height: 28px;
  line-height: 28px;
  padding: 0 8px;
  text-align: center;
}

:deep(.payload-size-input-unit .el-input__inner) {
  border-left: 1px solid var(--color-border-default);
  border-radius: 0;
  text-transform: uppercase;
}

:deep(.payload-size-input .el-input__suffix) {
  right: 6px;
}

:deep(.payload-size-input-value .el-input__inner) {
  padding-right: 22px;
}

:deep(.payload-size-input-unit .el-input__inner) {
  padding-right: 22px;
}
</style>

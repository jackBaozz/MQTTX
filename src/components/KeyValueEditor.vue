<template>
  <div class="key-value-editor">
    <div class="editor-header">
      <span class="editor-title">{{ title }}</span>
      <el-button v-if="!disabled" icon="el-icon-plus" class="btn-props-plus" link @click="addItem" />
    </div>
    <div class="editor-row" :style="{ 'max-height': maxHeight }">
      <div v-for="(item, index) in dataList" class="editor-row" :key="index">
        <el-input
          :ref="`KeyRef${index}`"
          placeholder="Key"
          size="small"
          type="textarea"
          resize="none"
          :autosize="{ minRows: 1, maxRows: 3 }"
          :disabled="disabled"
          v-model="item.key"
          class="input-prop user-prop-key"
          @input="handleInputChange"
        />
        <el-input
          :ref="`ValueRef${index}`"
          placeholder="Value"
          size="small"
          type="textarea"
          resize="none"
          :autosize="{ minRows: 1, maxRows: 3 }"
          :disabled="disabled"
          v-model="item.value"
          class="input-prop user-prop-value"
          @input="handleInputChange"
        />
        <el-button v-if="!disabled" icon="el-icon-delete" class="btn-delete" link @click="deleteItem(index)" />
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { userPropertiesToPairs } from '@/utils/mqtt5Properties'
import isEmpty from 'lodash/isEmpty'

interface KeyValueObj {
  key: string
  value: string
}

export default defineComponent({
  name: 'KeyValueEditor',
  props: {
    title: {
      type: String,
      required: false,
      default: '',
    },
    maxHeight: {
      type: String,
      required: false,
      default: '100%',
    },
    disabled: {
      type: Boolean,
      required: false,
      default: false,
    },
    modelValue: {
      type: Object as PropType<ClientPropertiesModel['userProperties'] | null>,
      default: null,
    },
  },
  emits: ['update:modelValue', 'change'],
  data() {
    return {
      dataList: [] as KeyValueObj[],
    }
  },
  watch: {
    modelValue(val: ClientPropertiesModel['userProperties'], oldVal: ClientPropertiesModel['userProperties']) {
      if (oldVal !== val) {
        this.processObjToArry()
      }
    },
  },
  created() {
    this.processObjToArry()
    window.addEventListener('resize', this.resizeInput)
  },
  beforeUnmount() {
    window.removeEventListener('resize', this.resizeInput)
  },
  methods: {
    handleInputChange() {
      if (this.dataList.length === 0) {
        this.$emit('update:modelValue', null)
        this.$emit('change', null)
        return
      }
      const objData: NonNullable<ClientPropertiesModel['userProperties']> = Object.create(null)
      this.dataList.forEach(({ key, value }) => {
        if (key === '') return
        const objValue = objData[key]
        objData[key] = objValue === undefined ? value : [...(Array.isArray(objValue) ? objValue : [objValue]), value]
      })
      this.$emit('update:modelValue', objData)
      this.$emit('change', objData)
    },
    addItem() {
      this.dataList.push({ key: '', value: '' })
    },
    deleteItem(index: number) {
      if (this.dataList.length > 1) {
        this.dataList.splice(index, 1)
        this.handleInputChange()
      } else if (this.dataList.length === 1) {
        this.dataList = [{ key: '', value: '' }]
        this.$emit('update:modelValue', null)
        this.$emit('change', null)
      }
    },
    processObjToArry() {
      if (isEmpty(this.modelValue)) {
        this.dataList = [{ key: '', value: '' }]
        return
      }
      this.dataList = userPropertiesToPairs(this.modelValue)
    },
    resizeInput() {
      interface ResizeTextarea {
        resizeTextarea: () => void
      }
      this.dataList.forEach((_, i) => {
        if (this.$refs[`ValueRef${i}`]) {
          const valueRef = this.$refs[`ValueRef${i}`]
          if (Array.isArray(valueRef)) {
            ;(valueRef[0] as unknown as ResizeTextarea).resizeTextarea()
          }
        }
        if (this.$refs[`KeyRef${i}`]) {
          const keyRef = this.$refs[`KeyRef${i}`]
          if (Array.isArray(keyRef)) {
            ;(keyRef[0] as unknown as ResizeTextarea).resizeTextarea()
          }
        }
      })
    },
  },
})
</script>

<style lang="scss">
.key-value-editor {
  .editor-header {
    min-height: 36px;
    margin-bottom: 2px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    .editor-title {
      color: var(--color-text-default);
    }
  }
  .btn-props-plus,
  .btn-delete {
    width: 24px;
    height: 24px;
    padding: 0;
    margin: 0;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
  }
  .editor-row {
    overflow-y: auto;
    overflow-x: hidden;
    white-space: nowrap;
    .editor-row {
      overflow: hidden;
      display: flex;
      align-items: center;
      &:not(:last-child) {
        margin-bottom: 10px;
      }
      .input-prop {
        padding: 0px;
        margin-right: 10px;
        textarea {
          padding: 4px 15px;
          background: transparent;
          border-radius: 4px;
        }
      }
    }
  }
}
</style>

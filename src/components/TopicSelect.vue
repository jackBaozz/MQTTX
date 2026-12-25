<template>
  <el-select
    v-model="localValue"
    class="topic-select"
    v-bind="$attrs"
    :style="{ width }"
    popper-class="topic-select__popper"
    filterable
    allow-create
    default-first-option
    :placeholder="$t('connections.selectTopic')"
  >
    <el-option v-for="topic in topics" :key="topic" :label="topic" :value="topic">
      <span style="float: left">{{ topic }}</span>
    </el-option>
  </el-select>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import useServices from '@/database/useServices'

export default defineComponent({
  name: 'TopicSelect',
  props: {
    modelValue: {
      type: String,
      default: '',
    },
    width: {
      type: String,
      default: '300px',
    },
    connectionId: {
      type: String,
      required: true,
    },
  },
  emits: ['update:modelValue', 'change'],
  data() {
    return {
      topics: [] as string[],
      localValue: this.modelValue,
    }
  },
  watch: {
    modelValue(newVal: string) {
      this.localValue = newVal
    },
    localValue(newVal: string) {
      this.$emit('update:modelValue', newVal)
      this.$emit('change', newVal)
    },
    async connectionId(newVal: string) {
      if (newVal) {
        await this.loadTopics()
      } else {
        this.topics = []
      }
    },
  },
  async created() {
    if (this.connectionId) {
      await this.loadTopics()
    }
  },
  methods: {
    async loadTopics() {
      if (!this.connectionId) {
        this.topics = []
        return
      }

      const { messageService } = useServices()
      try {
        this.topics = (await messageService.getAllTopicsFromConnection(this.connectionId)) ?? []
      } catch (error) {
        this.$log.error(`TopicSelect: load topics failed: ${error}`)
        this.topics = []
      }
    },
  },
})
</script>

<style lang="scss">
.topic-select {
  -webkit-app-region: no-drag;
}
</style>

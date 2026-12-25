<template>
  <div class="welcome">
    <div class="mark">
      <agent-icon :size="34" colored />
    </div>
    <h2>{{ $t('agent.welcomeTitle') }}</h2>
    <p>{{ $t('agent.welcomeIntro') }}</p>
    <div class="suggestions">
      <button v-for="s in suggestions" :key="s.skill" class="suggestion" @click="$emit('suggest', message(s))">
        <el-icon v-if="skillIcons[s.skill].startsWith('el-icon-')" class="s-ico" :class="skillIcons[s.skill]">
          <component :is="skillIcons[s.skill]" />
        </el-icon>
        <i v-else class="s-ico" :class="skillIcons[s.skill]"></i>
        <span
          >{{ $t(s.titleKey) }}<small>{{ hint(s) }}</small></span
        >
      </button>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import AgentIcon from './AgentIcon.vue'
import type { OutgoingMessage } from '@/utils/ai/agent/attachments'
import { AgentSkillName, SKILL_ICONS } from '@/utils/ai/agent/skills'

interface Suggestion {
  titleKey: string
  prompt: string
  /** Sent with the Skill attached, as if picked from the `/` menu */
  skill: AgentSkillName
}

export default defineComponent({
  name: 'AgentWelcome',
  components: { AgentIcon },
  emits: ['suggest'],
  data() {
    return {
      /** The icon of the Skill, so a card and the `/` menu show the same glyph */
      skillIcons: SKILL_ICONS,
      suggestions: [
        {
          titleKey: 'agent.suggestions.zeroEmqx',
          prompt: 'Create a free Zero EMQX Cloud broker, connect to it and subscribe to demo/#',
          skill: 'zero_emqx',
        },
        {
          titleKey: 'agent.suggestions.cli',
          prompt: 'Give me the MQTTX CLI command to subscribe with my current connection',
          skill: 'mqttx_cli',
        },
        {
          titleKey: 'agent.suggestions.diagnose',
          prompt: 'Find out why my connection fails to connect',
          skill: 'mqttx_diagnostics',
        },
        {
          titleKey: 'agent.suggestions.clientCode',
          prompt: 'Write Python client code for my current connection',
          skill: 'client_code',
        },
      ] as Suggestion[],
    }
  },
  methods: {
    hint(s: Suggestion): string {
      return `${this.$t('agent.suggestions.skill')} · ${this.$t(`agent.skills.${s.skill}.name`)}`
    },
    message(s: Suggestion): OutgoingMessage {
      return { content: s.prompt, attachments: [], skill: { skill: s.skill } }
    },
  },
})
</script>

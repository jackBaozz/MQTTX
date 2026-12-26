<template>
  <section
    :class="[
      'accordion-card',
      `is-theme-${theme || 'light'}`,
      modelValue ? 'is-expanded' : 'is-collapsed',
      { 'is-chevron-up': chevronDirection === 'up', 'no-animation': disableAnimation },
    ]"
  >
    <div
      class="accordion-header"
      role="button"
      tabindex="0"
      :aria-expanded="modelValue"
      @click="toggle"
      @keydown.enter.prevent="toggle"
      @keydown.space.prevent="toggle"
    >
      <div class="accordion-title-wrap">
        <div v-if="$slots.icon" class="accordion-icon">
          <slot name="icon" />
        </div>
        <div class="accordion-heading">
          <div class="accordion-title">
            <slot name="title" />
          </div>
          <div v-if="$slots.subtitle" class="accordion-subtitle">
            <slot name="subtitle" />
          </div>
        </div>
      </div>

      <div class="accordion-header-right">
        <div v-if="$slots.actions" class="accordion-actions" @click.stop @keydown.stop>
          <slot name="actions" />
        </div>
        <span class="accordion-indicator">
          <span v-if="indicatorLabel" class="accordion-indicator-label">{{ indicatorLabel }}</span>
          <svg
            class="accordion-chevron"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M4 6L8 10L12 6" />
          </svg>
        </span>
      </div>
    </div>

    <div class="accordion-collapse" :aria-hidden="!modelValue" @transitionend="handleTransitionEnd">
      <div class="accordion-collapse-inner">
        <div class="accordion-body">
          <slot />
        </div>
      </div>
    </div>
  </section>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'

export default defineComponent({
  name: 'AccordionCard',
  props: {
    modelValue: {
      type: Boolean,
      default: true,
    },
    expandLabel: {
      type: String,
      default: '',
    },
    collapseLabel: {
      type: String,
      default: '',
    },
    theme: {
      type: String,
      default: 'light',
    },
    disableAnimation: {
      type: Boolean,
      default: false,
    },
    chevronDirection: {
      type: String as PropType<'down' | 'up'>,
      default: 'down',
    },
  },
  emits: ['update:modelValue', 'change', 'after-enter'],
  computed: {
    indicatorLabel(): string {
      return this.modelValue ? this.collapseLabel : this.expandLabel
    },
  },
  methods: {
    toggle() {
      const next = !this.modelValue
      this.$emit('update:modelValue', next)
      this.$emit('change', next)
    },
    handleTransitionEnd(event: TransitionEvent) {
      if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows' && this.modelValue) {
        this.$emit('after-enter')
      }
    },
  },
})
</script>

<style lang="scss" scoped>
.accordion-card {
  --acc-header-hover: rgba(15, 23, 42, 0.03);
  --acc-header-active-bg: rgba(15, 23, 42, 0.05);
  --acc-pill-bg: rgba(15, 23, 42, 0.045);
  --acc-pill-hover-bg: rgba(43, 130, 255, 0.1);
  --acc-pill-border: rgba(15, 23, 42, 0.08);
  --acc-divider: rgba(15, 23, 42, 0.07);
  --acc-hover-border: rgba(43, 130, 255, 0.35);

  border: 1px solid var(--color-border-default);
  border-radius: 10px;
  background: var(--color-bg-normal);
  overflow: hidden;
  transition: border-color 0.2s ease;

  &.is-theme-dark {
    --acc-header-hover: rgba(255, 255, 255, 0.035);
    --acc-header-active-bg: rgba(255, 255, 255, 0.06);
    --acc-pill-bg: rgba(255, 255, 255, 0.07);
    --acc-pill-hover-bg: rgba(102, 168, 255, 0.16);
    --acc-pill-border: rgba(255, 255, 255, 0.1);
    --acc-divider: rgba(255, 255, 255, 0.08);
    --acc-hover-border: rgba(102, 168, 255, 0.36);
  }

  &.is-theme-night {
    --acc-header-hover: rgba(255, 255, 255, 0.04);
    --acc-header-active-bg: rgba(255, 255, 255, 0.065);
    --acc-pill-bg: rgba(255, 255, 255, 0.075);
    --acc-pill-hover-bg: rgba(102, 168, 255, 0.18);
    --acc-pill-border: rgba(255, 255, 255, 0.11);
    --acc-divider: rgba(255, 255, 255, 0.08);
    --acc-hover-border: rgba(102, 168, 255, 0.38);
  }

  &:has(> .accordion-header:hover) {
    border-color: var(--acc-hover-border);
  }
}

.accordion-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  cursor: pointer;
  user-select: none;
  outline: none;
  transition: background-color 0.18s ease;

  &:hover {
    background: var(--acc-header-hover);

    .accordion-indicator {
      background: var(--acc-pill-hover-bg);
      color: var(--color-text-title);
      border-color: var(--acc-hover-border);
    }
  }

  &:active {
    background: var(--acc-header-active-bg);
  }

  &:focus-visible {
    box-shadow: inset 0 0 0 2px var(--acc-hover-border);
  }
}

.accordion-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.accordion-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.accordion-heading {
  min-width: 0;
  flex: 1;
}

.accordion-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-title);
  line-height: 1.3;
}

.accordion-subtitle {
  margin-top: 2px;
  min-width: 0;
}

.accordion-header-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.accordion-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.accordion-indicator {
  height: 28px;
  padding: 0 9px 0 11px;
  border-radius: 999px;
  border: 1px solid var(--acc-pill-border);
  background: var(--acc-pill-bg);
  color: var(--color-text-default);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease;
}

.accordion-chevron {
  flex-shrink: 0;
  transform: rotate(0deg);
  transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}

.accordion-card.is-expanded .accordion-chevron {
  transform: rotate(180deg);
}

.accordion-card.is-chevron-up .accordion-chevron {
  transform: rotate(180deg);
}

.accordion-card.is-chevron-up.is-expanded .accordion-chevron {
  transform: rotate(0deg);
}

.accordion-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 0.24s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.2s ease;
}

.accordion-card.is-expanded .accordion-collapse {
  grid-template-rows: 1fr;
  opacity: 1;
}

.accordion-collapse-inner {
  overflow: hidden;
  min-height: 0;
}

.accordion-body {
  border-top: 1px solid var(--acc-divider);
  padding: 12px 14px;
}

.accordion-card.no-animation {
  .accordion-collapse,
  .accordion-chevron {
    transition: none;
  }
}
</style>

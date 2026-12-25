<template>
  <transition name="el-zoom-in-top">
    <el-card v-if="visible" class="contextmenu" :style="menuStyle" v-click-outside="handleClickoutside">
      <slot></slot>
    </el-card>
  </transition>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import ClickOutside from '@/directives/clickOutside'
import getContextmenuPosition from '@/utils/getContextmenuPosition'

export default defineComponent({
  name: 'Contextmenu',
  directives: {
    ClickOutside,
  },
  props: {
    top: {
      type: Number,
      default: 0,
    },
    left: {
      type: Number,
      default: 0,
    },
    visible: {
      type: Boolean,
      required: true,
    },
    /** The button the menu hangs off; without it, `top`/`left` place the menu. */
    anchor: {
      type: Object as PropType<DOMRect | null>,
      default: null,
    },
  },
  emits: ['update:visible'],
  data() {
    return {
      anchorPlacement: null as { top: number; left: number } | null,
    }
  },
  computed: {
    menuStyle(): { top: string; left: string } {
      const { top, left } = this.anchorPlacement || { top: this.top, left: this.left }
      return { top: `${top}px`, left: `${left}px` }
    },
  },
  watch: {
    visible() {
      this.onAnchorOrVisibilityChanged()
    },
    anchor() {
      this.onAnchorOrVisibilityChanged()
    },
  },
  mounted() {
    this.placeAtAnchor()
  },
  methods: {
    onAnchorOrVisibilityChanged() {
      if (!this.visible || !this.anchor) {
        this.anchorPlacement = null
        return
      }
      this.placeAtAnchor()
    },
    /** Content-sized menu: measure it after render, before paint. */
    placeAtAnchor(): void {
      if (!this.visible || !this.anchor) return

      this.$nextTick(() => {
        const anchor = this.anchor
        const el = this.$el as HTMLElement | undefined
        if (!this.visible || !anchor || !el || !el.offsetWidth) return

        const { x, y } = getContextmenuPosition(
          { clientX: anchor.right - el.offsetWidth, clientY: anchor.bottom + 4 } as MouseEvent,
          el.offsetWidth,
          el.offsetHeight,
        )
        this.anchorPlacement = { top: y, left: x }
      })
    },
    handleClickoutside() {
      if (this.visible) {
        this.$emit('update:visible', false)
      }
    },
  },
})
</script>

<style lang="scss">
// Beat element-reset's .el-card background.
.el-card.contextmenu {
  position: fixed;
  z-index: 10000;
  background: var(--color-bg-messagebox);
  .el-card__body {
    padding: 8px 0px;
    .context-menu__item {
      &.disabled {
        cursor: not-allowed;
        color: var(--color-text-light);
        &:hover {
          color: var(--color-text-light);
        }
      }
      padding: 4px 12px;
      display: flex;
      align-items: center;
      .iconfont {
        font-size: 18px;
      }
      &:hover {
        color: var(--color-main-green);
        background: var(--color-light-green);
      }
      &.connect {
        color: var(--color-main-green);
        &:hover {
          color: var(--color-main-green);
          background: var(--color-light-green);
        }
      }
      &.danger {
        color: var(--color-minor-red);
        &:hover {
          color: var(--color-minor-red);
          background: var(--color-light-red);
        }
      }
    }
    i {
      margin-right: 5px;
    }
    .icon-delete {
      margin-right: 4px;
    }
    [class^='el-icon-'],
    [class*=' el-icon-'] {
      font-weight: 500;
      font-size: 18px;
    }
  }
}
</style>

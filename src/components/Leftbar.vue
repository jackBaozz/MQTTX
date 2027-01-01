<template>
  <div class="leftbar">
    <div class="app-logo leftbar-top leftbar-item">
      <a :href="siteLink" target="_blank" rel="noopener noreferrer">
        <img src="@/assets/images/app-logo.png" alt="app-logo" />
      </a>
    </div>
    <section v-if="!isNewWindow" class="leftbar-center">
      <div v-for="item in menuItems" :key="item.path" :class="['leftbar-item', { active: isActive(item) }]">
        <a
          href="javascript:;"
          :title="item.path === '/history' ? String($t('connections.historyCenter.title')) : undefined"
          @click="routeToPage(item.path, item.query)"
        >
          <i :class="['iconfont', item.icon]"></i>
        </a>
      </div>
    </section>
    <section v-if="!isNewWindow" class="leftbar-bottom">
      <div
        class="leftbar-item pin-window-item"
        :class="{ pinned: isAlwaysOnTop, 'anim-pin': pinAnim === 'pin', 'anim-unpin': pinAnim === 'unpin' }"
      >
        <el-tooltip
          :content="isAlwaysOnTop ? $t('common.unpinWindow') : $t('common.pinWindow')"
          placement="right"
          :show-after="350"
        >
          <button
            type="button"
            class="pin-window-btn"
            :class="{ 'is-pinned': isAlwaysOnTop }"
            :aria-pressed="isAlwaysOnTop ? 'true' : 'false'"
            :aria-label="isAlwaysOnTop ? String($t('common.unpinWindow')) : String($t('common.pinWindow'))"
            @click="toggleAlwaysOnTop"
          >
            <span class="pin-ripple" aria-hidden="true"></span>
            <span class="pin-sparks" aria-hidden="true">
              <i class="spark spark-1"></i>
              <i class="spark spark-2"></i>
              <i class="spark spark-3"></i>
              <i class="spark spark-4"></i>
              <i class="spark spark-5"></i>
              <i class="spark spark-6"></i>
            </span>
            <svg class="pin-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <!-- Classic Material push_pin (📌) shape: cap, post, flange and needle -->
              <path
                class="pin-body"
                d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"
                :fill="isAlwaysOnTop ? 'currentColor' : 'none'"
                stroke="currentColor"
                :stroke-width="isAlwaysOnTop ? '0.8' : '1.8'"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        </el-tooltip>
      </div>
      <div v-for="item in bottomItems" :key="item.path" :class="['leftbar-item', { active: isActive(item) }]">
        <a href="javascript:;" @click="routeToPage(item.path)">
          <i :class="['iconfont', item.icon]"></i>
        </a>
      </div>
    </section>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import { ipcRenderer } from 'electron'
import gaCustomLinks from '@/utils/gaCustomLinks'

interface MenuItem {
  path: string
  icon: string
  name?: string
  query?: { [key: string]: string }
}

export default defineComponent({
  name: 'Leftbar',
  data() {
    return {
      menuItems: [
        { path: '/recent_connections', icon: 'icon-connections', name: 'Connections' },
        { path: '/recent_connections/0', icon: 'icon-new', query: { oper: 'create' }, name: 'ConnectionDetails' },
        { path: '/history', icon: 'icon-timed-message' },
        { path: '/viewer', icon: 'icon-tree-view' },
        { path: '/monitor', icon: 'icon-server' },
        { path: '/log', icon: 'icon-log' },
      ] as MenuItem[],
      bottomItems: [
        { path: '/settings', icon: 'icon-settings' },
        { path: '/about', icon: 'icon-about' },
      ] as MenuItem[],
      isAlwaysOnTop: false,
      pinAnim: '' as '' | 'pin' | 'unpin',
      pinAnimTimer: null as ReturnType<typeof setTimeout> | null,
      pinReqSeq: 0,
    }
  },
  computed: {
    ...mapGetters({
      getterLang: 'currentLang',
    }),
    siteLink(): string {
      return gaCustomLinks(this.getterLang).leftBarLogo
    },
    isNewWindow(): boolean {
      return this.$route.name === 'newWindow'
    },
  },
  mounted() {
    if (!this.isNewWindow) {
      this.syncAlwaysOnTopState()
      ipcRenderer.on('window:alwaysOnTopChanged', this.onAlwaysOnTopChanged)
    }
  },
  beforeUnmount() {
    if (!this.isNewWindow) {
      ipcRenderer.removeListener('window:alwaysOnTopChanged', this.onAlwaysOnTopChanged)
    }
    if (this.pinAnimTimer) clearTimeout(this.pinAnimTimer)
  },
  methods: {
    async syncAlwaysOnTopState() {
      try {
        const value = await ipcRenderer.invoke('window:getAlwaysOnTop')
        this.isAlwaysOnTop = Boolean(value)
      } catch {
        // Ignore when IPC unavailable (e.g., pure browser preview).
      }
    },
    onAlwaysOnTopChanged(_event: unknown, pinned: boolean) {
      this.isAlwaysOnTop = Boolean(pinned)
    },
    async toggleAlwaysOnTop() {
      const next = !this.isAlwaysOnTop
      const seq = (this.pinReqSeq += 1)
      this.isAlwaysOnTop = next
      this.playPinAnimation(next ? 'pin' : 'unpin')
      try {
        const confirmed = await ipcRenderer.invoke('window:setAlwaysOnTop', next)
        if (seq === this.pinReqSeq && typeof confirmed === 'boolean' && confirmed !== next) {
          this.isAlwaysOnTop = confirmed
        }
      } catch {
        if (seq === this.pinReqSeq) {
          this.isAlwaysOnTop = !next
        }
      }
    },
    playPinAnimation(kind: 'pin' | 'unpin') {
      if (this.pinAnimTimer) clearTimeout(this.pinAnimTimer)
      // Reset to retrigger CSS keyframes reliably on rapid clicks.
      this.pinAnim = ''
      if (this.$el instanceof HTMLElement) {
        void this.$el.offsetWidth
      }
      this.pinAnim = kind
      this.pinAnimTimer = setTimeout(() => {
        this.pinAnim = ''
      }, 700)
    },
    isActive(item: MenuItem): boolean {
      if (item.name === 'Connections' || item.name === 'ConnectionDetails') {
        return (
          ['Connections', 'ConnectionDetails'].includes(String(this.$route.name || '')) &&
          (item.name === 'Connections' ? this.$route.query.oper !== 'create' : this.$route.query.oper === 'create')
        )
      }
      if (item.path === '/viewer') {
        return this.$route.path.startsWith('/viewer')
      }
      if (item.path === '/monitor') {
        return this.$route.path.startsWith('/monitor')
      }
      return this.$route.path === item.path
    },
    routeToPage(path: string, query?: { [key: string]: string }) {
      this.$router.push({ path, query }).catch(() => {})
    },
  },
})
</script>

<style lang="scss">
@import '@/assets/scss/variable.scss';

.leftbar {
  position: fixed;
  width: 76px;
  top: 0;
  bottom: 0;
  background: linear-gradient(180deg, var(--color-bg-leftbar_top) 0%, var(--color-bg-leftbar_bottom) 100%);
  padding: 40px 0 24px;
  z-index: 1001;
  display: flex;
  flex-direction: column;
  -webkit-app-region: drag;
  border-right: 1px solid rgba(255, 255, 255, 0.05);
  a {
    -webkit-app-region: no-drag;
  }
  & > .leftbar-top {
    flex: 1;
  }
  & > .leftbar-center {
    flex: 4;
  }
  & > .leftbar-bottom {
    flex: 0;
  }
  .leftbar-item {
    text-align: center;
    margin-bottom: 12px;
    position: relative;
    a {
      height: 44px;
      width: 44px;
      line-height: 44px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 12px;
      transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      position: relative;
      &::before {
        content: '';
        position: absolute;
        left: -12px;
        top: 50%;
        transform: translateY(-50%) scaleY(0);
        width: 3px;
        height: 20px;
        background: var(--color-leftbar-active);
        border-radius: 0 2px 2px 0;
        transition: transform 0.2s ease;
      }
    }
    &.active a {
      background: linear-gradient(
        135deg,
        var(--color-bg-leftbar_item) 0%,
        color-mix(in srgb, var(--color-leftbar-active) 15%, transparent) 100%
      );
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      &::before {
        transform: translateY(-50%) scaleY(1);
      }
      .iconfont {
        color: var(--color-leftbar-active);
      }
    }
    a:hover {
      background: var(--color-bg-leftbar_item);
      transform: scale(1.05);
      .iconfont {
        color: var(--color-main-white);
      }
    }
    &:last-child {
      margin-bottom: 0px;
    }
  }
  .app-logo {
    margin-bottom: 16px;
    a {
      &:hover {
        background: transparent;
        transform: none;
      }
    }
    img {
      width: 36px;
      height: 36px;
      transition: transform 0.3s ease;
      &:hover {
        transform: rotate(10deg) scale(1.1);
      }
    }
  }
  .iconfont {
    color: var(--color-text-leftbar_icon);
    transition: color 0.2s ease;
  }
  .leftbar-center .iconfont {
    font-size: 22px;
  }
  .leftbar-bottom .iconfont {
    font-size: 18px;
  }

  /* Window Pin Button */
  .pin-window-item {
    .pin-window-btn {
      -webkit-app-region: no-drag;
      height: 44px;
      width: 44px;
      border: none;
      background: transparent;
      border-radius: 12px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      position: relative;
      outline: none;
      transition:
        background-color 0.2s ease,
        transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);

      .pin-svg {
        position: relative;
        z-index: 2;
        color: var(--color-text-leftbar_icon);
        transform: rotate(-45deg);
        transition:
          transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1),
          color 0.22s ease,
          filter 0.25s ease;
      }

      &:hover {
        background: var(--color-bg-leftbar_item);
        .pin-svg {
          color: var(--color-main-white);
          transform: rotate(-28deg) scale(1.08);
        }
      }

      &.is-pinned {
        background: color-mix(in srgb, var(--color-main-green) 15%, transparent);
        .pin-svg {
          color: var(--color-main-green);
          transform: rotate(0deg) translateY(0);
          filter: drop-shadow(0 2px 6px rgba(88, 202, 165, 0.38));
        }
        &:hover .pin-svg {
          transform: rotate(-22deg) scale(1.08);
          color: var(--color-main-green);
        }
      }
    }

    /* Pin-down (stick) animation */
    &.anim-pin {
      .pin-window-btn {
        animation: pin-btn-pop 0.45s cubic-bezier(0.34, 1.56, 0.64, 1);
        .pin-svg {
          animation: pin-stab-in 0.46s cubic-bezier(0.22, 1.3, 0.36, 1) forwards;
        }
      }
      .pin-ripple {
        position: absolute;
        inset: 4px;
        border-radius: 50%;
        border: 2px solid var(--color-main-green);
        z-index: 1;
        pointer-events: none;
        animation: pin-ring-expand 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      }
      .pin-sparks .spark {
        position: absolute;
        left: 50%;
        top: 50%;
        width: 4px;
        height: 4px;
        margin: -2px 0 0 -2px;
        border-radius: 50%;
        background: var(--color-main-green);
        z-index: 3;
        pointer-events: none;
        animation: pin-spark-burst 0.55s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      }
    }

    /* Unpin (pull-out) animation */
    &.anim-unpin {
      .pin-window-btn {
        animation: pin-btn-release 0.4s cubic-bezier(0.34, 1.4, 0.64, 1);
        .pin-svg {
          animation: pin-pull-out 0.5s cubic-bezier(0.34, 1.4, 0.64, 1) forwards;
        }
      }
      .pin-ripple {
        position: absolute;
        left: 50%;
        top: 50%;
        width: 34px;
        height: 34px;
        margin: -17px 0 0 -17px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--color-main-green) 20%, transparent);
        z-index: 1;
        pointer-events: none;
        animation: pin-fade-out 0.45s ease-out forwards;
      }
    }
  }
}

@keyframes pin-btn-pop {
  0% {
    transform: scale(1);
  }
  35% {
    transform: scale(0.86);
  }
  70% {
    transform: scale(1.08);
  }
  100% {
    transform: scale(1);
  }
}

@keyframes pin-stab-in {
  0% {
    transform: rotate(-45deg) translateY(-8px) scale(1.15);
    color: var(--color-text-leftbar_icon);
  }
  45% {
    transform: rotate(8deg) translateY(2px) scale(0.92);
    color: var(--color-main-green);
  }
  70% {
    transform: rotate(-4deg) translateY(-1px) scale(1.06);
  }
  100% {
    transform: rotate(0deg) translateY(0) scale(1);
    color: var(--color-main-green);
  }
}

@keyframes pin-ring-expand {
  0% {
    transform: scale(0.6);
    opacity: 0.9;
  }
  100% {
    transform: scale(1.75);
    opacity: 0;
  }
}

@keyframes pin-spark-burst {
  0% {
    transform: translate(0, 0) scale(0.4);
    opacity: 1;
  }
  100% {
    transform: translate(var(--dx, 18px), var(--dy, -18px)) scale(1);
    opacity: 0;
  }
}

.pin-sparks {
  .spark-1 {
    --dx: 18px;
    --dy: -16px;
  }
  .spark-2 {
    --dx: -20px;
    --dy: -12px;
  }
  .spark-3 {
    --dx: 20px;
    --dy: 14px;
  }
  .spark-4 {
    --dx: -18px;
    --dy: 17px;
  }
  .spark-5 {
    --dx: 2px;
    --dy: -23px;
  }
  .spark-6 {
    --dx: -2px;
    --dy: 23px;
  }
}

@keyframes pin-btn-release {
  0% {
    transform: scale(1);
  }
  40% {
    transform: scale(1.06) translateY(-2px);
  }
  100% {
    transform: scale(1) translateY(0);
  }
}

@keyframes pin-pull-out {
  0% {
    transform: rotate(0deg) translateY(0) scale(1);
    color: var(--color-main-green);
  }
  35% {
    transform: rotate(-22deg) translateY(-9px) scale(1.16);
    color: var(--color-main-green);
  }
  70% {
    transform: rotate(-36deg) translateY(-2px) scale(0.94);
  }
  100% {
    transform: rotate(-45deg) translateY(0) scale(1);
    color: var(--color-text-leftbar_icon);
  }
}

@keyframes pin-fade-out {
  0% {
    transform: scale(1);
    opacity: 0.8;
  }
  100% {
    transform: scale(1.4);
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .leftbar .pin-window-item .pin-window-btn,
  .leftbar .pin-window-item .pin-svg,
  .leftbar .pin-window-item .pin-ripple,
  .leftbar .pin-window-item .pin-sparks .spark {
    animation: none !important;
    transition: none !important;
  }
}
</style>

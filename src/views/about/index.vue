<template>
  <div class="about-view rightbar">
    <div class="about-topbar">
      <h1 class="titlebar">{{ $t('about.about') }}</h1>
    </div>
    <div class="about-container" :class="{ 'is-light': getterTheme === 'light' }">
      <!-- Background Grid Effect -->
      <div class="grid-background">
        <div class="grid-lines"></div>
        <div class="gradient-orb gradient-orb--1"></div>
        <div class="gradient-orb gradient-orb--2"></div>
      </div>

      <!-- Main Content - Two Column Layout -->
      <div class="about-main">
        <!-- Left: Logo Section -->
        <div class="about-left">
          <div class="logo-section">
            <div class="logo-glow"></div>
            <img :src="mqttxLogoSrc" alt="mqttx-app-logo" class="app-logo" />
          </div>
        </div>

        <!-- Right: Content Section -->
        <div class="about-right">
          <!-- Header: Version & Quick Actions -->
          <div class="about-header">
            <div class="version-badge">
              <span class="version-label">{{ $t('common.version') }}</span>
              <span class="version-number">v{{ version }}</span>
            </div>
            <div class="quick-actions">
              <a class="action-link" href="javascript:;" @click.prevent.stop="checkUpdate">
                <el-icon class="el-icon-refresh" :class="{ 'is-rotating': isCheckingUpdate }">
                  <el-icon-refresh />
                </el-icon>
                <span>{{ $t('about.update') }}</span>
              </a>
              <span class="action-divider"></span>
              <a class="action-link" :href="releasesLink" target="_blank" rel="noopener noreferrer">
                <el-icon class="el-icon-document"><el-icon-document /></el-icon>
                <span>{{ $t('about.releases') }}</span>
              </a>
              <span class="action-divider"></span>
              <a
                class="action-link"
                href="https://github.com/emqx/MQTTX/issues"
                target="_blank"
                rel="noopener noreferrer"
              >
                <el-icon class="el-icon-service"><el-icon-service /></el-icon>
                <span>{{ $t('about.support') }}</span>
              </a>
            </div>
          </div>

          <!-- Description -->
          <div class="description-card">
            <p>{{ $t('about.mqttxDesc') }}</p>
          </div>

          <!-- Link Buttons -->
          <div class="link-buttons">
            <button type="button" class="link-btn" @click="goToLink('https://github.com/emqx/MQTTX')">
              <i class="iconfont icon-github"></i>
              <span>GitHub</span>
              <svg class="arrow-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path d="M7 17L17 7M17 7H7M17 7V17" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <button type="button" class="link-btn" @click="goToLink(mqttxWebsite)">
              <i class="iconfont icon-website"></i>
              <span>{{ $t('about.web') }}</span>
              <svg class="arrow-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path d="M7 17L17 7M17 7H7M17 7V17" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <button type="button" class="link-btn" @click="goToLink(faqLink)">
              <i class="iconfont icon-faq"></i>
              <span>FAQ</span>
              <svg class="arrow-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path d="M7 17L17 7M17 7H7M17 7V17" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>

          <!-- Footer -->
          <div class="about-footer">
            <div class="footer-brand">
              <img :src="emqLogoSrc" alt="emqx" class="emq-logo" />
              <span class="copyright">
                &copy;{{ fullYear }}
                <a :href="emqWebsite" target="_blank" rel="noopener noreferrer">EMQ</a>
                Technologies Inc.
              </span>
            </div>
            <div class="footer-social">
              <a
                target="_blank"
                rel="noopener noreferrer"
                class="social-link"
                href="https://twitter.com/EMQTech"
                title="X (Twitter)"
              >
                <i class="iconfont icon-x"></i>
              </a>
              <a
                target="_blank"
                rel="noopener noreferrer"
                class="social-link"
                href="https://discord.gg/xYGf3fQnES"
                title="Discord"
              >
                <i class="iconfont icon-discord"></i>
              </a>
              <a
                target="_blank"
                rel="noopener noreferrer"
                class="social-link"
                href="https://slack-invite.emqx.io/"
                title="Slack"
              >
                <i class="iconfont icon-slack"></i>
              </a>
              <el-popover v-if="getterLang === 'zh'" placement="top-start" :width="30" trigger="click">
                <img class="emqx-wechat" src="@/assets/images/wx_qr_code.png" alt="wechat" />
                <template #reference>
                  <span class="social-link" title="WeChat">
                    <i class="iconfont icon-wechat"></i>
                  </span>
                </template>
              </el-popover>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { mapGetters } from 'vuex'
import { ipcRenderer } from 'electron'
import version from '@/version'
import gaCustomLinks from '@/utils/gaCustomLinks'
import mqttxDarkLogo from '@/assets/images/mqttx-dark.png'
import mqttxLightLogo from '@/assets/images/mqttx-light.png'
import emqDarkLogo from '@/assets/images/emq-logo-dark.png'
import emqLightLogo from '@/assets/images/emq-logo-light.png'

export default defineComponent({
  name: 'About',
  data() {
    return {
      isCheckingUpdate: false,
    }
  },
  computed: {
    ...mapGetters({
      getterTheme: 'currentTheme',
      getterLang: 'currentLang',
    }),
    version(): string {
      return version
    },
    fullYear(): number {
      return new Date().getFullYear()
    },
    mqttxLogoSrc(): string {
      if (this.getterTheme === 'light') {
        return mqttxDarkLogo
      }
      return mqttxLightLogo
    },
    emqLogoSrc(): string {
      if (this.getterTheme === 'light') {
        return emqDarkLogo
      }
      return emqLightLogo
    },
    emqWebsite(): string {
      return gaCustomLinks(this.getterLang as Language).about.EMQ
    },
    mqttxWebsite(): string {
      return gaCustomLinks(this.getterLang as Language).about.MQTTX
    },
    releasesLink(): string {
      return gaCustomLinks(this.getterLang as Language).about.releases
    },
    faqLink(): string {
      return gaCustomLinks(this.getterLang as Language).about.faq
    },
  },
  methods: {
    checkUpdate(): void {
      this.isCheckingUpdate = true
      ipcRenderer.send('clickUpdate')
      setTimeout(() => {
        this.isCheckingUpdate = false
      }, 2000)
    },
    goToLink(url: string) {
      const windowUrl = window.open(url)
      if (windowUrl) {
        windowUrl.opener = null
      }
    },
  },
})
</script>

<style lang="scss" scoped>
.about-view {
  position: relative;
  padding: 0 16px;
  overflow: hidden;
}

.about-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  // The whole strip drags the window. The h1 inside is a flex item that
  // shrinks to its text, so relying on `.titlebar` alone left everything
  // right of the title undraggable.
  -webkit-app-region: drag;

  .titlebar {
    margin: 0;
  }
}

.about-container {
  position: relative;
  height: calc(100% - 60px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

/* Background Effects */
.grid-background {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.grid-lines {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(var(--color-border-default) 1px, transparent 1px),
    linear-gradient(90deg, var(--color-border-default) 1px, transparent 1px);
  background-size: 60px 60px;
  opacity: 0.3;
  mask-image: radial-gradient(ellipse at center, black 0%, transparent 70%);
  -webkit-mask-image: radial-gradient(ellipse at center, black 0%, transparent 70%);
}

/*
 * The orbs are a flat color blurred by 100px, i.e. a soft falloff from the center
 * out to ~100px past the edge. A radial gradient draws exactly that falloff without
 * a Gaussian blur, which the CPU rasterizer recomputes on every animated frame.
 * Each orb is enlarged by the blur diameter so the fade covers the same area the
 * blur used to spill into.
 */
.gradient-orb {
  position: absolute;
  border-radius: 50%;
  opacity: 0.12;
  animation: float 8s ease-in-out infinite;
}

.gradient-orb--1 {
  --orb-size: 350px;
  width: calc(var(--orb-size) + 200px);
  height: calc(var(--orb-size) + 200px);
  // Solid across the original disc (175px), fading out over the 100px blur radius.
  background: radial-gradient(circle, var(--color-main-green) 0, var(--color-main-green) 175px, transparent 275px);
  // Anchored by top/left: shift back by the blur radius to keep the center in place.
  margin: -100px 0 0 -100px;
  top: 10%;
  left: 20%;
  animation-delay: 0s;
}

.gradient-orb--2 {
  --orb-size: 280px;
  width: calc(var(--orb-size) + 200px);
  height: calc(var(--orb-size) + 200px);
  background: radial-gradient(circle, var(--color-minor-green) 0, var(--color-minor-green) 140px, transparent 240px);
  // Anchored by bottom/right: the same recentering in the opposite direction.
  margin: 0 -100px -100px 0;
  bottom: 20%;
  right: 15%;
  animation-delay: -4s;
}

.about-container.is-light {
  .gradient-orb {
    display: none;
  }

  .logo-glow {
    display: none;
  }

  .grid-lines {
    opacity: 0.5;
    background-image:
      linear-gradient(#d0d5dd 1px, transparent 1px), linear-gradient(90deg, #d0d5dd 1px, transparent 1px);
  }

  .action-link {
    color: var(--color-text-default);

    i,
    .el-icon {
      color: var(--color-text-default);
    }
  }

  .version-badge {
    background: #fff;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
  }

  .description-card {
    background: #fff;
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.06);
  }

  .link-btn {
    background: #fff;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);

    &:hover {
      background: linear-gradient(135deg, #f0fdf6 0%, #f5f7ff 100%);
      box-shadow: 0 8px 24px color-mix(in srgb, var(--color-main-green) 15%, transparent);
    }
  }

  .social-link {
    &:hover {
      background: #f5f7fa;
    }
  }
}

@keyframes float {
  0%,
  100% {
    transform: translate(0, 0) scale(1);
  }
  25% {
    transform: translate(20px, -20px) scale(1.05);
  }
  50% {
    transform: translate(0, 20px) scale(1);
  }
  75% {
    transform: translate(-20px, -10px) scale(0.95);
  }
}

/* Main Content - Two Column */
.about-main {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 96px;
  max-width: 960px;
  width: 100%;
}

/* Left Column - Logo */
.about-left {
  flex-shrink: 0;
}

.logo-section {
  position: relative;
  width: 160px;
  height: 160px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.logo-glow {
  position: absolute;
  width: 140px;
  height: 140px;
  // Already a soft falloff; the gradient now reaches the edge so it reads the
  // same without a 30px blur filter running under the breathe animation.
  background: radial-gradient(circle, var(--color-main-green) 0%, transparent 100%);
  border-radius: 50%;
  opacity: 0.3;
  animation: breathe 4s ease-in-out infinite;
}

@keyframes breathe {
  0%,
  100% {
    transform: scale(1);
    opacity: 0.3;
  }
  50% {
    transform: scale(1.15);
    opacity: 0.2;
  }
}

.app-logo {
  position: relative;
  z-index: 1;
  width: 140px;
  height: auto;
  transition: transform 0.3s ease;
}

.logo-section:hover .app-logo {
  transform: scale(1.05);
}

/* Right Column - Content */
.about-right {
  flex: 1;
  min-width: 0;
  padding: 20px 0;
}

/* Header */
.about-header {
  display: flex;
  align-items: center;
  gap: 20px;
  margin-bottom: 24px;
}

.version-badge {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 16px;
  background: var(--color-bg-card-gradient);
  border-radius: 100px;
}

.version-label {
  font-size: 13px;
  color: var(--color-text-light);
  font-weight: 500;
}

.version-number {
  font-size: 14px;
  color: var(--color-main-green);
  font-weight: 600;
  font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', monospace;
}

/* Quick Actions */
.quick-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.action-link {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  color: var(--color-text-light);
  font-size: 13px;
  text-decoration: none;
  border-radius: 6px;
  transition: all 0.2s ease;

  i,
  .el-icon {
    font-size: 14px;
    transition: transform 0.3s ease;

    &.is-rotating {
      animation: spin 1s linear infinite;
      color: var(--color-main-green);
    }
  }

  &:hover {
    color: var(--color-main-green);
    background: var(--color-bg-card-normal);
  }
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.action-divider {
  width: 1px;
  height: 14px;
  background: var(--color-border-default);
}

/* Description Card */
.description-card {
  background: var(--color-bg-card-gradient);
  border-radius: 12px;
  padding: 16px 20px;
  margin-bottom: 24px;

  p {
    color: var(--color-text-default);
    font-size: 14px;
    line-height: 1.7;
    margin: 0;
  }
}

/* Link Buttons */
.link-buttons {
  display: flex;
  gap: 12px;
  margin-bottom: 28px;
}

.link-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  background: var(--color-bg-card-gradient);
  border: none;
  border-radius: 10px;
  color: var(--color-text-default);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.25s ease;

  .iconfont {
    font-size: 18px;
    color: var(--color-text-card_icon);
  }

  .arrow-icon {
    width: 14px;
    height: 14px;
    opacity: 0;
    transform: translateX(-4px);
    transition: all 0.25s ease;
  }

  &:hover {
    transform: translateY(-2px);
    box-shadow: 0 8px 24px var(--color-shadow-card);

    .arrow-icon {
      opacity: 1;
      transform: translateX(0);
    }
  }

  &:active {
    transform: translateY(0);
  }
}

/* Footer */
.about-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: 16px;
}

.footer-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.emq-logo {
  width: 32px;
  height: auto;
  opacity: 0.8;
  transition: opacity 0.2s ease;

  &:hover {
    opacity: 1;
  }
}

.copyright {
  font-size: 12px;
  color: var(--color-text-light);

  a {
    color: var(--color-text-default);
    text-decoration: none;
    transition: color 0.2s ease;

    &:hover {
      color: var(--color-main-green);
    }
  }
}

.footer-social {
  display: flex;
  align-items: center;
  gap: 4px;
}

.social-link {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 6px;
  color: var(--color-text-light);
  background: transparent;
  transition: all 0.2s ease;
  cursor: pointer;

  .iconfont {
    font-size: 16px;
  }

  &:hover {
    color: var(--color-main-green);
    background: var(--color-bg-card-normal);
  }
}

.emqx-wechat {
  width: 150px;
  height: auto;
}
</style>

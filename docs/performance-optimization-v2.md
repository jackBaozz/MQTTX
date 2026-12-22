# MQTTX 桌面端性能优化方案 V2（无 GPU / 服务器 / 远程桌面专项）

> 前置基础：本方案建立在 [performance-optimization.md](./performance-optimization.md) 已落地的 P0/P1 优化（commit `aa328153`）之上，聚焦解决**“个人电脑（带 GPU）较流畅，但在无 GPU 服务器 / 云主机 / 虚拟机 / 远程桌面（RDP/VNC/X11）下依然卡顿”**的专项问题。
> 使用方式：每完成一项任务，将对应 `- [ ]` 勾选为 `- [x]`，并在「验证结果」处记录证据。
> 影响等级：🔴 高（无 GPU 下直接感知） 🟠 中（特定操作/页面感知） 🟡 低（长期/边缘场景）
> 文中路径与行号均基于当前 `v1.13.3-plus` 分支核验，相对仓库根目录。

---

## 1. 总体诊断：为什么服务器比个人电脑卡？

在已经消除主要 JS/DB 热路径瓶颈之后，服务器与个人电脑的体验落差来自**软件渲染开销**与**服务器环境特征**的叠加：

```mermaid
flowchart LR
    subgraph 无GPU服务器环境
        APP[Electron 39 / Chromium]
        SW[SwiftShader / llvmpipe<br/>CPU 模拟 GPU 合成]
        RASTER[纯 CPU 软件光栅化<br/>模糊/阴影/布局过渡/平滑滚动]
        CPU[低单核主频 vCPU<br/>+ 单线程 JS/MQTT/SQLite]
        RDP[远程桌面帧编码<br/>RDP / VNC / X11]
    end
    APP -->|默认开启硬件加速| SW
    SW -->|跨进程纹理回读 + CPU着色器| CPU
    APP -->|关闭硬件加速后| RASTER
    RASTER -->|与业务抢同核| CPU
    RASTER -->|大量脏矩形重绘| RDP
```

1. **最大陷阱：默认开启硬件加速，在无 GPU 环境下落入“假 GPU（CPU 模拟）”模式**
   - [src/utils/settings.ts:7-11](../src/utils/settings.ts) 默认 `enableHardwareAcceleration = true`，仅当用户手动关闭时 [src/background.ts:50-55](../src/background.ts) 才调用 `app.disableHardwareAcceleration()`。
   - 在无物理 GPU 的云主机、虚拟机、Windows Server 或无核显 Linux 桌面下，Chromium 往往会落入 **SwiftShader（CPU 模拟 Vulkan/OpenGL/WebGL）**、**Mesa llvmpipe** 或 **Microsoft Basic Render Driver**——既占一个 GPU 进程用 CPU 模拟着色器，又要做跨进程纹理拷贝/readback，**经常比纯软件光栅化更卡**。
2. **软件光栅化放大了原本在 GPU 上廉价的视觉特效**
   - 有 GPU 时，`transition: all`、`box-shadow`、`filter: blur(100px)`、无限 CSS 动画、Monaco `smoothScrolling` 与阴影由 GPU 合成器在 < 1ms 内完成；
   - 无 GPU 时，每一帧都要由 CPU 逐像素重排、光栅化与高斯模糊，直接与 MQTT 收发、Vue 更新、SQLite 事务竞争同一颗 CPU。
3. **服务器硬件与远程桌面放大效应**
   - **单核弱、多核闲**：服务器常见 2.0~2.5GHz Xeon/EPYC vCPU（叠加虚拟化 CPU Steal），单核性能常只有个人电脑（Apple Silicon / 高频桌面 CPU）的 1/3~1/2，单线程渲染进程体验直接减半；
   - **远程桌面帧编码放大**：RDP / VNC / ToDesk / X11 下，光标定时闪烁、无限呼吸动画、平滑滚动、布局渐变会产生持续脏矩形，触发远端不断抓屏编码与网络传输；
   - **后台不节流**：[src/background.ts:284](../src/background.ts) 与 [src/main/newWindow.ts:30](../src/main/newWindow.ts) 为保 MQTT 连接不断开了 `backgroundThrottling: false`，窗口在后台时动画与渲染仍持续消耗服务器 CPU。

---

## 2. 问题清单（按无 GPU 体感影响排序）

### 🔴 G-01 无 GPU 环境不会自动识别与降级（易陷在 SwiftShader / llvmpipe）

- **现象**：用户在新服务器首次打开 MQTTX 时默认 `enableHardwareAcceleration = true`，页面拖动、滚动、输入明显粘滞，任务管理器可见 GPU 进程 CPU 偏高或反复重启。
- **位置**：[src/background.ts:41-55](../src/background.ts)、[src/utils/settings.ts:7-11](../src/utils/settings.ts)、[src/views/settings/index.vue:499-522](../src/views/settings/index.vue)。
- **根因**：目前既没有在主进程探测当前是否落入软件 GPU（`app.getGPUFeatureStatus()` / `app.getGPUInfo('basic')`），也没有在用户关闭硬件加速或处于软件渲染时联动关闭高开销视觉特效（精简渲染模式）。

### 🔴 G-02 布局属性上的 `transition: all` 触发整窗逐帧重排与软件重绘

- **现象**：折叠/展开连接列表、展开/收起顶部连接信息、拖拽调整底部发布框高度时，界面明显掉帧卡顿（拖尾 0.4~0.5 秒）。
- **位置**：
  - [src/views/connections/ConnectionsDetail.vue:2798](../src/views/connections/ConnectionsDetail.vue)（`.connections-detail-main`：`transition: all 0.5s`，过渡 `padding-top` / `padding-bottom` / `margin-left`）；
  - [src/views/connections/ConnectionsDetail.vue:2809](../src/views/connections/ConnectionsDetail.vue)（`.filter-bar`：`transition: all 0.4s`，过渡 `top` / `left`）；
  - [src/views/connections/ConnectionsDetail.vue:2876](../src/views/connections/ConnectionsDetail.vue)（`.connections-footer`：`transition: all 0.4s ease`，过渡 `margin-left`）；
  - [src/components/MsgPublish.vue:904](../src/components/MsgPublish.vue)（`.msg-publish`：`transition: 0.3s height`，拖拽调整高度时也会滞后并触发多帧重排与 Monaco 反复 layout）；
  - [src/assets/scss/connections.scss:13](../src/assets/scss/connections.scss)、`:39`（侧边栏 `transition: all 0.3s`）；
  - [src/views/Home.vue:121](../src/views/Home.vue)（`.right-topbar`：`transition: all 0.3s`）；
  - [src/components/Leftbar.vue:174](../src/components/Leftbar.vue)、[src/components/SubscriptionsList.vue:836](../src/components/SubscriptionsList.vue)、`:867` 等全仓 20+ 处 `transition: all`。

### 🔴 G-03 消息滚动区缺少绘制隔离 + 每条气泡带 `box-shadow`

- **现象**：滚动消息列表或持续有新消息流入时，CPU 占用明显升高、滚动发涩。
- **位置**：
  - [src/components/MsgLeftItem.vue:339](../src/components/MsgLeftItem.vue)（`box-shadow: 0 1px 3px var(--color-shadow-message)`）；
  - [src/components/MsgRightItem.vue:172](../src/components/MsgRightItem.vue)（`box-shadow: 0 1px 3px var(--color-shadow-sendbtn)`）；
  - [src/assets/scss/connections.scss:3](../src/assets/scss/connections.scss)（`.left-list` 大范围 `box-shadow: 1px 0px 8px`）；
  - [src/components/MessageList.vue:147](../src/components/MessageList.vue) 与气泡项缺少 `contain: layout style paint`，软件光栅化下每次新消息插入或滚动容易扩大脏绘边界。

### 🔴 G-04 Monaco 编辑器在无 GPU / 远程桌面下的平滑滚动、阴影与光标重绘

- **现象**：在底部发布框或日志页滚动文本、输入 JSON 时发粘，在远程桌面下滚动发糊或静止时仍有周期性帧刷新。
- **位置**：
  - [src/components/Editor.vue:198](../src/components/Editor.vue)：固定开启 `smoothScrolling: true`（纯 CPU 下滚轮每次滚动强制插值渲染数十个中间帧）；
  - [src/components/MsgPublish.vue:289](../src/components/MsgPublish.vue)：传入 `:useShadows="true"`（顶部/左侧滚动阴影每帧混合）；
  - [src/components/Editor.vue:174-200](../src/components/Editor.vue)：未配置 `cursorBlinking`，默认 `'blink'` 每 500ms 触发一次重绘（远程桌面静止画面也会持续触发编码）。

### 🟠 G-05 大半径高斯模糊与无限循环 CSS 动画（静止也在烧 CPU）

- **现象**：停留在空状态页、深色/夜间主题的 About 页、加载骨架屏或 Agent 等待状态时，即便无任何操作，渲染进程 CPU 仍持续偏高。
- **位置**：
  - [src/views/about/index.vue:255-279](../src/views/about/index.vue)、`:372-380`：深色/夜间主题下存在两个 350px/280px 的 `.gradient-orb`（`filter: blur(100px)` + `animation: float 8s ease-in-out infinite`）与 `.logo-glow`（`filter: blur(30px)` + `animation: breathe 4s infinite`），纯 CPU 每帧算 100px 模糊代价极高（浅色主题已在 `:281-288` 隐藏）；
  - [src/components/EmptyPage.vue:185-199](../src/components/EmptyPage.vue)：SVG 轨道 `animation: empty-page-orbit 6s linear infinite` 与 `10s reverse infinite` 永不停止；
  - [src/assets/scss/element/element-reset.scss:386](../src/assets/scss/element/element-reset.scss)：骨架屏 `el-skeleton-loading 1.4s ease infinite`；
  - [src/assets/scss/agent.scss:964](../src/assets/scss/agent.scss)、`:1048`、`:1310`、`:1523`：Agent 无限 `agent-pulse` / `agent-shimmer` 动画。

### 🟠 G-06 部分 ECharts 图表仍开启动画（Canvas 逐帧软件重绘）

- **现象**：在无 GPU 服务器打开 TopicTree 可视化树、TrafficMonitor 或 Dashboard 的 Gauge 仪表盘时，更新或缩放明显掉帧。
- **位置**：
  - [src/components/charts/TreeVisual.vue:67-68](../src/components/charts/TreeVisual.vue)（显式设置了 `animationDuration: 550`、`animationDurationUpdate: 750`）；
  - [src/components/charts/Gauge.vue:14-18](../src/components/charts/Gauge.vue)、[src/components/charts/LineChartExtent.vue:11-23](../src/components/charts/LineChartExtent.vue)（未像 `BigNumber.vue:195`、`LineChart.vue:252` 那样在轻量模式或默认配置关闭 `animation`）。

### 🟠 G-07 单核弱 + `backgroundThrottling: false` + 进程未拆分（服务器多核无法利用）

- **现象**：高流量 MQTT 接收 + 频繁写 SQLite 时，服务器虽然有 8~32 个 vCPU，但只有一个核被打满到 100%，界面卡顿而其余核心闲置；最小化窗口后仍占较高 CPU。
- **位置**：
  - [src/background.ts:284](../src/background.ts) & [src/main/newWindow.ts:30](../src/main/newWindow.ts)：`backgroundThrottling: false`；
  - SQLite 与 MQTT 编解码仍在渲染进程主线程（对应 V1 架构项 `T19` / `T20`）。

---

## 3. 先诊断再动手：服务器 1 分钟定位卡因

在服务器实际落改动前，建议先按以下 3 步确认主要瓶颈占比（绿色绘制 vs 黄色脚本 vs 远程桌面）：

1. **硬件加速对比测试**：进入「设置 → 硬件加速」，**关闭后重启 MQTTX**，对比同一操作流畅度：
   - 若关闭后**立刻明显顺滑** → 说明之前陷在 SwiftShader / llvmpipe 假 GPU 模拟层（优先落地 `V2-T01`）；
   - 若关闭后**仍略发粘** → 进入第 2 步看是软件绘制还是单核 JS/SQLite。
2. **查看 GPU 诊断信息**：在 DevTools Console 或主进程日志检查 `app.getGPUFeatureStatus()`（重点看 `gpu_compositing`、`rasterization`、`webgl` 是否为 `disabled_software` / `unavailable_software`）及系统任务管理器中 **GPU 进程 vs Renderer 进程** 的 CPU 占比。
3. **录制 5 秒 DevTools Performance**：
   - **绿色（Painting / Composite Layers / Rasterize）占比高** → 属于软件渲染瓶颈，落地 `V2-T01` ~ `V2-T07` 即可大幅改善；
   - **黄色（Scripting / SQLite）占比高**，且日志出现 [perfMonitor.ts:32](../src/utils/perfMonitor.ts) 的 `Long task on the main thread` → 需推进 `V2-T10`（DB 移入 `utilityProcess` 利用服务器多核）。

---

## 4. 优化任务清单（可勾选跟踪）

优先级说明：
- **P0（1~2 天，无 GPU 体感最直接）**：自动识别软件渲染 + `low-graphics` 轻量渲染模式 + 去布局过渡动画 + Monaco/消息区软件光栅化优化；
- **P1（2~3 天，全页面一致性优化）**：消除无限模糊/动画、ECharts 无动画适配、Linux/Windows 服务器启动参数加固、用户可控设置项；
- **P2（1~2 周，释放服务器多核算力）**：SQLite / MQTT 进程拆分 + 恢复后台渲染节流。

### P0 立即见效（无 GPU 渲染降级核心）

#### - [x] V2-T01 建立软件渲染探测与 `low-graphics` 模式机制（对应 G-01）

- **改动**：
  - [src/background.ts](../src/background.ts)：
    - 应用启动 `ready` 后，通过 `app.getGPUFeatureStatus()` 与 `await app.getGPUInfo('basic')` 探测当前是否处于软件渲染状态：
      - 判定条件：`!enableHardwareAccelerationBySetting`，或 `gpu_compositing` 为 `disabled_software`/`unavailable_software`，或显卡描述命中 `/swiftshader|llvmpipe|softpipe|basic render driver|vmware svga|virtualbox|qxl|cirrus/i`，或显式传入环境变量 `MQTTX_LOW_GRAPHICS=1`；
    - 将检测结果 `isSoftwareRendering: boolean`（以及最终生效的 `lowGraphicsMode: boolean`）随 `global.sharedData` 透传给渲染进程（涵盖主窗口与 [src/main/newWindow.ts](../src/main/newWindow.ts)）。
  - **关键实现细节（防覆盖坑）**：[src/views/Home.vue:67](../src/views/Home.vue) 目前执行 `bodyTag.className = currentTheme` 会覆盖 `<body>` 上的其他 class。因此轻量模式标记应挂在 **`document.documentElement.dataset.lowGraphics = 'true'`**（对应 CSS 选择器 `:root[data-low-graphics='true']`），或同时将 `Home.vue:67` 改为 `classList` 精准切换主题类名，确保切换主题时轻量模式不会丢失！
  - Vuex `src/store/modules/app.ts` 暴露 `lowGraphicsMode` getter，供 Monaco、ECharts 等 JS 组件按需读取。
- **涉及文件**：`src/background.ts`、`src/utils/settings.ts`、`src/store/modules/app.ts`、`src/views/Home.vue`、`src/types/global.d.ts`
- **验收标准**：
  - 在无 GPU Linux/Windows 虚拟机或关闭硬件加速启动时，`document.documentElement.dataset.lowGraphics === 'true'` 自动生效；
  - 切换 Light / Dark / Night 主题后 `data-low-graphics` 标记不丢失；
  - 带独立/集成 GPU 的个人电脑上默认仍为 `'false'`，视觉无变化。
- **预估**：0.5 天

#### - [x] V2-T02 消除无 GPU 下的布局 `transition: all` 与全局动画开销（对应 G-02）

- **改动**：
  - **默认全局代码直接修复（有/无 GPU 都受益）**：
    - [src/views/connections/ConnectionsDetail.vue:2798,2809,2876](../src/views/connections/ConnectionsDetail.vue)：去掉 `.connections-detail-main`、`.filter-bar`、`.connections-footer` 的 `transition: all 0.4s~0.5s`（或收窄为极短的 `opacity` / 无布局属性过渡）；
    - [src/components/MsgPublish.vue:904](../src/components/MsgPublish.vue)：去掉 `.msg-publish` 的 `transition: 0.3s height`（防止拖拽调整发布框高度时连续 18 帧重排 + Monaco 重绘）；
    - [src/assets/scss/connections.scss:13,39](../src/assets/scss/connections.scss) & [src/views/Home.vue:121](../src/views/Home.vue)：将 `transition: all` 收窄为具体合成属性（如 `transform` / `opacity`），不再对 `left`/`width`/`margin` 过渡。
  - **轻量模式全局兜底规则**（新增至 [src/assets/scss/base.scss](../src/assets/scss/base.scss)）：
    ```scss
    :root[data-low-graphics='true'] {
      *,
      *::before,
      *::after {
        transition-duration: 0.01ms !important;
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        scroll-behavior: auto !important;
      }
    }
    ```
    *(注：使用 `0.01ms` 而非 `0s` 可保留依赖 `transitionend`/`animationend` 事件的 Vue `<transition>` / Element 弹窗正常结束，不会卡住弹窗销毁！)*
- **涉及文件**：`src/assets/scss/base.scss`、`src/views/connections/ConnectionsDetail.vue`、`src/components/MsgPublish.vue`、`src/assets/scss/connections.scss`、`src/views/Home.vue`
- **验收标准**：
  - 轻量模式下切换侧边栏、折叠连接信息、拖拽发布框高度时瞬时响应无掉帧；
  - Element UI Dialog / Dropdown / Popover / AgentPanel 开关与销毁回调全部正常（无因 `transitionend` 不触发导致的残留遮罩）。
- **预估**：0.5 天

#### - [x] V2-T03 消息区绘制隔离（CSS Containment）与阴影降级（对应 G-03）

- **改动**：
  - [src/components/MessageList.vue:147](../src/components/MessageList.vue)：为 `.message-list` 增加 `contain: strict;`（固定高度滚动容器，完全隔离内部重排/重绘不扩散到外层）；
  - [src/components/MsgLeftItem.vue:318](../src/components/MsgLeftItem.vue) & [src/components/MsgRightItem.vue:164](../src/components/MsgRightItem.vue)：为单条消息容器增加 `contain: layout style;`（注意保留 `overflow` 允许左侧 `.topic-color` 或气泡外边界正常显示，不裁剪阴影或浮动元素）；
  - [src/assets/scss/base.scss](../src/assets/scss/base.scss)：在 `:root[data-low-graphics='true']` 下将高频/大面积 `box-shadow`（`.left-payload`、`.right-payload`、`.left-list`、`.msg-publish`、`.filter-bar`、`.topics-item`）降级为 `box-shadow: none` + 清晰 1px `border: 1px solid var(--color-border-default)`，避免纯 CPU 每帧计算高斯模糊阴影。
- **涉及文件**：`src/components/MessageList.vue`、`src/components/MsgLeftItem.vue`、`src/components/MsgRightItem.vue`、`src/assets/scss/base.scss`
- **验收标准**：
  - 40 条消息高频刷新与滚动时，DevTools Paint Flashing 确认仅脏消息区重绘，Painting 耗时显著下降；
  - 轻量模式下深色/浅色/夜间三种主题消息气泡边界依然清晰美观。
- **预估**：0.5 天

#### - [x] V2-T04 Monaco 编辑器无 GPU 轻量参数适配（对应 G-04）

- **改动**：
  - [src/components/Editor.vue:174-200](../src/components/Editor.vue)：读取 Vuex getter `lowGraphicsMode`（或根据 prop 自动适配），轻量模式下：
    - `smoothScrolling: false`（原 `:198` 固定 `true`）；
    - `scrollbar.useShadows: false`（覆盖 [src/components/MsgPublish.vue:289](../src/components/MsgPublish.vue) 的 `:useShadows="true"`）；
    - `cursorBlinking: 'solid'`（消除静止时每 500ms 一次的 CPU 重绘与远程桌面帧同步）；
    - `cursorSmoothCaretAnimation: false`、`renderWhitespace: 'none'`、`occurrencesHighlight: false`（减少输入选字时的装饰器重绘）；
    - 监听 `lowGraphicsMode` 变化时直接 `editor.updateOptions(...)` 实时生效，无需重建实例。
- **涉及文件**：`src/components/Editor.vue`
- **验收标准**：
  - 无 GPU / 远程桌面下，在发布框与日志页滚动大段 JSON 无残影卡顿；静止聚焦编辑器时 CPU 趋近 0%。
- **预估**：0.25 天

---

### P1 全页面一致性与服务器开箱体验

#### - [x] V2-T05 消除 About 页大半径高斯模糊与各处无限循环动画（对应 G-05）

- **改动**：
  - [src/views/about/index.vue:255-288](../src/views/about/index.vue)、`:372-380`：
    - 在 `:root[data-low-graphics='true']` 或 `@media (prefers-reduced-motion: reduce)` 下直接 `display: none` 隐藏 `.gradient-orb`（`filter: blur(100px)`）与 `.logo-glow`（`filter: blur(30px)`）；即便在有 GPU 环境下，也可将 `filter: blur(100px)` 改为径向渐变 `background: radial-gradient(...)`（零模糊滤镜开销、视觉几乎一致！）。
  - [src/components/EmptyPage.vue:185-199](../src/components/EmptyPage.vue)、[src/assets/scss/element/element-reset.scss:386](../src/assets/scss/element/element-reset.scss)、[src/assets/scss/agent.scss:964,1048,1310,1523](../src/assets/scss/agent.scss)：补充 `@media (prefers-reduced-motion: reduce)` 与 `:root[data-low-graphics='true']` 静态降级样式（避免静止等待时无限重绘）。
- **涉及文件**：`src/views/about/index.vue`、`src/components/EmptyPage.vue`、`src/assets/scss/element/element-reset.scss`、`src/assets/scss/agent.scss`
- **验收标准**：
  - 暗色主题下打开 About 页、EmptyPage 时，纯 CPU 环境渲染进程 CPU 占用从持续飙高降为 ~0%。
- **预估**：0.5 天

#### - [x] V2-T06 ECharts 图表轻量模式禁用动画（对应 G-06）

- **改动**：
  - [src/components/charts/TreeVisual.vue:67-68](../src/components/charts/TreeVisual.vue)、[src/components/charts/Gauge.vue](../src/components/charts/Gauge.vue)、[src/components/charts/LineChartExtent.vue](../src/components/charts/LineChartExtent.vue)：在 `lowGraphicsMode` 下将 ECharts option 的 `animation: false`、`animationDuration: 0`、`animationDurationUpdate: 0`，避免无 GPU 时 Canvas 连续 60fps 补间重绘。
- **涉及文件**：`src/components/charts/TreeVisual.vue`、`src/components/charts/Gauge.vue`、`src/components/charts/LineChartExtent.vue`
- **验收标准**：
  - 无 GPU 环境下展开大型 TopicTree 可视化树、实时刷新 Gauge/TrafficMonitor 折线图时不掉帧。
- **预估**：0.5 天

#### - [x] V2-T07 服务器/无 GPU 启动参数加固与“硬件加速 / 精简渲染”设置联动（对应 G-01）

- **改动**：
  - **命令行/环境变量支持**（方便运维在 Linux/Windows 服务器通过启动脚本一键配置）：支持 `--disable-gpu` / `--low-graphics` 或环境变量 `MQTTX_DISABLE_GPU=1` / `MQTTX_LOW_GRAPHICS=1`，在 [src/background.ts:45-55](../src/background.ts) `app.ready` 前生效。
  - **避免 SwiftShader/GPU 进程空转**：当 `enableHardwareAcceleration === false`（或命中上述无 GPU 标志）时，除 `app.disableHardwareAcceleration()` 外，按需追加 `app.commandLine.appendSwitch('disable-gpu-compositing')`；在 Linux 无共享内存空间容器/服务器环境可评估按需提示或支持 `--disable-dev-shm-usage`。
  - **设置页暴露可控开关**（[src/views/settings/index.vue:499-522](../src/views/settings/index.vue)）：
    - 在现有「硬件加速」开关旁增加说明提示（无 GPU 服务器/虚拟机建议关闭）；
    - 新增「精简视觉效果 / 低性能模式（Reduce Motion / Low-Graphics Mode）」选项：`Auto（自动随硬件加速/软件 GPU 判定）` / `On` / `Off`（无需重启即刻生效，持久化至 `electron-store`）。
- **涉及文件**：`src/background.ts`、`src/utils/settings.ts`、`src/store/modules/app.ts`、`src/views/settings/index.vue`、`src/lang/settings.ts`
- **验收标准**：
  - 关闭硬件加速重启后，任务管理器不再出现高 CPU 占用的 GPU/SwiftShader 进程；
  - 设置页切换「精简视觉效果」无需重启立即生效，跨窗口同步。
- **预估**：1 天

#### - [x] V2-T08 远程桌面高帧率滚动与消息列表渲染节流调优（对应 G-03、G-07）

- **改动**：
  - [src/views/connections/ConnectionsDetail.vue](../src/views/connections/ConnectionsDetail.vue) & [src/utils/constant.ts](../src/utils/constant.ts)：在 `lowGraphicsMode` 下，可适度收紧高频流量缓冲阈值与刷新周期（例如在软件渲染下将非缓冲阈值 `MESSAGE_RATE_THRESHOLD` 从 30 条/s 降至 10~15 条/s，或对高频连续渲染合并至 rAF / 150ms~300ms 批量刷新），显著减少纯 CPU 重绘次数与远程桌面带宽占用；
  - [src/components/MessageList.vue:110-129](../src/components/MessageList.vue)：`isScrolling` 状态仅用于滚动条样式显隐，滚动开始/结束会触发 `MessageList` 整组件 re-render，轻量模式下可直接改纯 CSS `:hover` 或去掉 `isScrolling` 类切换，消除每次滚动的额外 Vue patch。
- **涉及文件**：`src/utils/constant.ts`、`src/views/connections/ConnectionsDetail.vue`、`src/components/MessageList.vue`
- **验收标准**：
  - 无 GPU 服务器下 20 条/s 持续接收消息时，CPU 占用比优化前明显下降，操作按钮与滚动条不卡顿。
- **预估**：0.5 天

---

### P2 释放服务器多核算力（配合 V1 架构升级）

#### - [x] V2-T09 窗口不可见/最小化时降低渲染开销（对应 G-07）

- **改动**：
  - 当前 [src/background.ts:284](../src/background.ts) 设 `backgroundThrottling: false` 是为了防止窗口隐藏时 MQTT 心跳与接收定时器被节流；
  - 在完成 `V2-T10`（MQTT/DB 移出渲染进程）之前，可通过监听 `document.visibilitychange`（`document.hidden === true`）主动暂停所有非必要 UI 更新（`MessageList` 延迟渲染仅累计计数，等窗口恢复可见时一次性同步最新 40 条；停止图表刷新），避免最小化后继续白耗服务器 CPU；
  - 在完成 `V2-T10`（对应 V1 `T19`+`T20`）后，即可安全恢复 `backgroundThrottling: true`。
- **涉及文件**：`src/views/connections/ConnectionsDetail.vue`、`src/views/viewer/dashboard/DashboardView.vue`、`src/views/viewer/TrafficMonitor.vue`、`src/background.ts`
- **验收标准**：
  - 最小化窗口时高流量收消息不丢包、不断连，但渲染进程 CPU 占比大幅下降；恢复窗口时立刻呈现最新消息。
- **预估**：0.5~1 天（前置可见性暂停方案）

#### - [x] V2-T10 DB 与 MQTT 移入 `utilityProcess`（承接 V1 `T19` / `T20`，利用服务器多核）

- **说明**：服务器硬件的典型特点是**“单核主频不如个人电脑，但 CPU 核数充裕（8~64 核）”**。目前 SQLite 写事务、MQTT 编解码、GZIP 解压、Vue 渲染全挤在单核渲染主线程，无法发挥服务器多核优势。
- **改动**：按 [performance-optimization.md](./performance-optimization.md) 中 `T19`（TypeORM + SQLite 迁入 Electron `utilityProcess`）与 `T20`（MQTT client 与解码管线迁出渲染进程）分阶段推进，使「UI 软件光栅化」「MQTT 编解码」「SQLite 事务」分布在 3 个独立进程/CPU 核上并行运行。
- **验收标准**：10 万+ 消息库 + 高频流量下，低主频无 GPU 服务器 UI 交互依然无长任务阻塞。
- **落地记录**：
- ✅ **阶段一（已完成）**：主进程成为唯一的 TypeORM 连接持有者。渲染进程的 `useServices()` 改为返回 IPC 代理（`db:call`），**所有调用点零改动**；渲染进程不再 `ConnectionInit`，消除了「主进程 + 每个窗口各开一个 SQLite 连接抢同一个文件」的问题。主进程内部调用（导出、更新检查）保持直连。IPC 往返实测约 0.7ms/次。
- ⏳ **阶段二（未做）**：MQTT client 与解码管线移出渲染进程（对应 V1 `T20`）。它依赖 `connectionBridge` 与页面组件的耦合，需要单独一轮。

**预估**：2~3 周（与 V1 `T19` / `T20` 合并排期）

---

## 5. 推荐落地顺序

```mermaid
flowchart LR
    S1["1. 服务器实测<br/>关硬件加速 + Performance"] --> S2["2. P0 快赢 (1.5天)<br/>V2-T01 ~ V2-T04<br/>自动降级+去过渡+阴影/Monaco"]
    S2 --> S3["3. P1 补全 (2天)<br/>V2-T05 ~ V2-T08<br/>去blur/无限动画/ECharts/设置项"]
    S3 --> S4["4. P2 多核拆分 (按需)<br/>V2-T09 + V2-T10<br/>隐藏停绘 + DB/MQTT 进程化"]
```

**最小闭环（1~2 天即可在无 GPU 服务器看到质变）**：先落地 **V2-T01 + V2-T02 + V2-T03 + V2-T04**，外加在服务器关闭「硬件加速」（或通过 `V2-T07` 自动禁掉 SwiftShader）。

---

## 6. 验证与回归清单

| 验证项 | 验证方法 |
|---|---|
| 软件渲染自动触发 | 关闭「硬件加速」重启，或在 Linux/Windows 无 GPU 虚拟机启动，确认 `document.documentElement.dataset.lowGraphics === 'true'`，且任务管理器无高占用的 GPU/SwiftShader 进程 |
| 主题切换兼容 | 在 `low-graphics` 模式下依次切换 Light / Dark / Night，确认 `data-low-graphics` 不丢失、气泡边框清晰 |
| 弹窗/过渡回调 | 在 `low-graphics` 模式下测试 Dialog、Dropdown、Tooltip、AgentPanel 打开与关闭，确认无遮罩残留或回调丢失 |
| 帧率与 CPU 对比 | 无 GPU 服务器上对比优化前后：① 折叠侧边栏/拖拽发布框；② 40 条消息滚动与 20 条/s 持续接收；③ Monaco 发布框编辑与滚动；④ 暗色主题打开 About 页的 CPU 占用与 DevTools Painting 耗时 |
| 常规质量门禁 | `yarn typecheck`、`yarn lint:check`、`yarn test:unit`、`yarn build` 全部通过 |

## 7. 风险与注意事项

1. **`transition-duration: 0s` 可能破坏 Vue/Element 回调**（V2-T02）：全局禁用动画时必须用 `0.01ms` 而非 `0s`，否则依赖 `transitionend` 的过渡钩子不会触发。
2. **`Home.vue:67` 覆盖 `body.className`**（V2-T01）：切勿直接往 `document.body.className` 追加 class 而不改 `setTheme()`，推荐统一挂 `document.documentElement.dataset.lowGraphics`。
3. **无物理 GPU 时 `app.getGPUInfo` 的时序**（V2-T01）：`app.disableHardwareAcceleration()` 必须在 `app.ready` **之前**调用，而 `app.getGPUInfo('basic')` / `app.getGPUFeatureStatus()` 在 `app.ready` **之后**才准确。因此：
   - **首次冷启动若发现软件 GPU**：可立即激活 `low-graphics`（渲染层无须重启即可生效），并写入提示/建议下次启动自动或引导关闭硬件加速（避免强行自动重启循环）；
   - **已关闭硬件加速**：直接跳过 GPU 进程并同步开启 `low-graphics`。
4. **个人电脑有 GPU 体验不回退**：`low-graphics` 仅在无硬件加速、命中软件 GPU 或用户主动开启时生效，有独立/集成 GPU 的个人电脑保持原有动画与视觉效果。

<template>
  <canvas ref="canvas" class="cloud-wire" :style="{ width: `${width}px`, height: `${height}px` }" aria-hidden="true" />
</template>

<script lang="ts">
import { defineComponent } from 'vue'

/** One message travelling between MQTTX and EMQX Cloud. */
interface Dot {
  /** Travelling towards Cloud; otherwise back towards MQTTX. */
  out: boolean
  y0: number
  y1: number
  r: number
  life: number
  t: number
}

interface WireState {
  dots: Dot[]
  frame: number
  last: number
  wait: number
  context: CanvasRenderingContext2D | null
}

const wireStates = new WeakMap<object, WireState>()
const rand = (a: number, b: number) => a + Math.random() * (b - a)

export default defineComponent({
  name: 'CloudWire',
  data() {
    return {
      width: 180,
      height: 64,
    }
  },
  mounted(): void {
    const state: WireState = {
      dots: [],
      frame: 0,
      last: 0,
      wait: 0,
      context: null,
    }
    wireStates.set(this, state)
    const canvas = this.$refs.canvas as HTMLCanvasElement | undefined
    // getContext throws where canvas is unavailable (jsdom, a blocked GPU); the page works without the animation.
    try {
      state.context = canvas?.getContext('2d') || null
    } catch {
      state.context = null
    }
    if (!canvas || !state.context) return
    const ratio = window.devicePixelRatio || 1
    canvas.width = this.width * ratio
    canvas.height = this.height * ratio
    state.context.scale(ratio, ratio)
    for (let n = 0; n < 16; n++) {
      this.spawn()
      state.dots[n].t = Math.random() * state.dots[n].life
    }
    // A still frame carries the same meaning without motion.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.draw()
      return
    }
    state.last = performance.now()
    state.frame = requestAnimationFrame(this.tick)
  },
  beforeUnmount(): void {
    const state = wireStates.get(this)
    if (state?.frame) cancelAnimationFrame(state.frame)
    wireStates.delete(this)
  },
  methods: {
    spawn(): void {
      const state = wireStates.get(this)
      if (!state) return
      state.dots.push({
        out: Math.random() < 0.55,
        y0: rand(8, this.height - 8),
        y1: rand(8, this.height - 8),
        // Squared so most messages are small and a few stand out.
        r: 1 + Math.random() ** 2 * 4,
        life: rand(1.1, 2.6),
        t: 0,
      })
    },
    tick(now: number): void {
      const state = wireStates.get(this)
      if (!state) return
      // Clamp so a backgrounded window does not fast-forward the whole flight on return.
      const delta = Math.min((now - state.last) / 1000, 0.05)
      state.last = now
      state.wait -= delta
      if (state.wait <= 0) {
        this.spawn()
        state.wait = rand(0.03, 0.16)
      }
      for (const dot of state.dots) dot.t += delta
      state.dots = state.dots.filter((dot) => dot.t < dot.life)
      this.draw()
      state.frame = requestAnimationFrame(this.tick)
    },
    draw(): void {
      const state = wireStates.get(this)
      const ctx = state?.context
      if (!state || !ctx) return
      ctx.clearRect(0, 0, this.width, this.height)
      const style = getComputedStyle(document.body)
      const green = style.getPropertyValue('--color-main-green').trim()
      const accent = style.getPropertyValue('--color-emqx').trim()
      for (const dot of state.dots) {
        const k = dot.t / dot.life
        const eased = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2
        const x = dot.out ? eased * this.width : (1 - eased) * this.width
        const y = dot.y0 + (dot.y1 - dot.y0) * eased
        ctx.beginPath()
        // Grow in and shrink out, so dots appear and leave without fading.
        ctx.arc(x, y, dot.r * Math.sin(Math.PI * k), 0, Math.PI * 2)
        ctx.fillStyle = dot.r > 3 ? accent : green
        ctx.fill()
      }
    },
  },
})
</script>

<style scoped lang="scss">
.cloud-wire {
  display: block;
  flex-shrink: 0;
}
</style>

import type { VNode, ComponentPublicInstance } from 'vue'

declare global {
  namespace JSX {
    type Element = VNode
    type ElementClass = ComponentPublicInstance
    interface IntrinsicElements {
      [elem: string]: any
    }
  }
}

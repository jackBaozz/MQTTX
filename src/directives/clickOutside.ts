import type { Directive, DirectiveBinding } from 'vue'

type ClickOutsideHandler = (event: MouseEvent) => void

interface ClickOutsideElement extends HTMLElement {
  __clickOutsideHandler__?: ClickOutsideHandler
}

const clickOutside: Directive<ClickOutsideElement, ClickOutsideHandler> = {
  beforeMount(el, binding: DirectiveBinding<ClickOutsideHandler>) {
    if (typeof binding.value !== 'function') {
      return
    }
    const handler: ClickOutsideHandler = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target || el === target || el.contains(target)) {
        return
      }
      if (typeof binding.value === 'function') {
        binding.value(event)
      }
    }
    el.__clickOutsideHandler__ = handler
    document.addEventListener('click', handler, true)
  },
  updated(el, binding: DirectiveBinding<ClickOutsideHandler>) {
    if (el.__clickOutsideHandler__) {
      document.removeEventListener('click', el.__clickOutsideHandler__, true)
      delete el.__clickOutsideHandler__
    }
    if (typeof binding.value !== 'function') {
      return
    }
    const handler: ClickOutsideHandler = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target || el === target || el.contains(target)) {
        return
      }
      if (typeof binding.value === 'function') {
        binding.value(event)
      }
    }
    el.__clickOutsideHandler__ = handler
    document.addEventListener('click', handler, true)
  },
  unmounted(el) {
    if (el.__clickOutsideHandler__) {
      document.removeEventListener('click', el.__clickOutsideHandler__, true)
      delete el.__clickOutsideHandler__
    }
  },
}

export default clickOutside

import 'reflect-metadata'
import { config } from '@vue/test-utils'

if (typeof document !== 'undefined') {
  if (typeof document.queryCommandSupported !== 'function') {
    document.queryCommandSupported = () => true
  }
  if (typeof document.execCommand !== 'function') {
    document.execCommand = () => true
  }
}

// Minimal global stubs/mocks for Vue 3 component tests using Element Plus / plugins
config.global.stubs = {
  ...config.global.stubs,
  transition: false,
  'transition-group': false,
}

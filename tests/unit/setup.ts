import 'reflect-metadata'
import Module from 'module'
import { config } from '@vue/test-utils'
// @ts-expect-error untyped CommonJS test mock
import MockStore from './mocks/electron-store.js'

// Route CommonJS require('electron-store') (e.g. src/store/modules/app.ts) to the same mock
// instance used by Vite's resolve.alias so unit tests never touch user preferences.
const moduleLoader = Module as typeof Module & {
  _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown
}
const originalLoad = moduleLoader._load
moduleLoader._load = function (request: string, parent: NodeModule | null, isMain: boolean) {
  if (request === 'electron-store') return MockStore
  return originalLoad.call(this, request, parent, isMain)
}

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

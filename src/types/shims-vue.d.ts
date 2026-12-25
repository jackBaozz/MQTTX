declare module 'uuid'

declare module 'uuid/v5' {
  export default function uuidV5(value: string, namespace: string): string
}

declare module 'monaco-proto-lint'
declare module 'markdown-it'
declare module 'crypto-js'

declare module '*.css'
declare module '*.scss'

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, any>, Record<string, any>, any>
  export default component
}

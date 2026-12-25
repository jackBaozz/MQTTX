import type { ElLoading, ElMessage, ElMessageBox, ElNotification } from 'element-plus'
import type { Store } from 'vuex'
import type { Router, RouteLocationNormalizedLoaded } from 'vue-router'
import type { CopyTextResult } from '@/plugins/clipboard'

declare module 'vue' {
  interface ComponentCustomProperties {
    $message: typeof ElMessage
    $notify: typeof ElNotification
    $confirm: typeof ElMessageBox.confirm
    $loading: typeof ElLoading.service
    $copyText: (text: string, container?: HTMLElement) => Promise<CopyTextResult>
    $store: Store<State>
    $router: Router
    $route: RouteLocationNormalizedLoaded
  }
}

// 对话状态桥接（渲染进程侧）
//
// 设计要点（依据 MASTER-PLAN §2.7 / P1-T5）：
// - chat store 的 sending 状态在渲染进程，主进程无法直接感知
// - 本 store watch chatStore.sending 变化，通过 eventa invoke 通知主进程
// - 通道名与 main/chat-state/eventa.ts 一致，不跨包导入
// - 初始化在 createWorldStateContext 首次调用时触发（与 world-state store 同模式）

import { defineInvoke, defineInvokeEventa } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { defineStore } from 'pinia'
import { watch } from 'vue'

import { useChatStore } from '../chat'

// 通道名与 main/chat-state/eventa.ts 一致
const chatSetSending = defineInvokeEventa<void, { sending: boolean }>('eventa:invoke:chat:sending:set')

/**
 * 对话状态桥接 store。
 *
 * watch useChatStore 的 sending 变化，通过 eventa invoke 通知主进程。
 * 主进程的 AutonomousScheduler 据此暂停/恢复自主循环。
 */
export const useChatStateBridge = defineStore('chat-state-bridge', () => {
  const chatStore = useChatStore()
  let initialized = false

  /** 懒获取 eventa renderer context */
  function getContext(): ReturnType<typeof createContext>['context'] | null {
    if (typeof window === 'undefined') {
      return null
    }
    const win = window as { electron?: { ipcRenderer?: unknown } }
    if (!win.electron?.ipcRenderer) {
      return null
    }
    return createContext(win.electron.ipcRenderer as Parameters<typeof createContext>[0]).context
  }

  /**
   * 初始化：立即推送一次当前状态 + watch 后续变化。
   * 幂等，重复调用安全。
   */
  async function initialize(): Promise<void> {
    if (initialized) {
      return
    }
    const context = getContext()
    if (!context) {
      return
    }

    // 立即推送一次当前状态
    try {
      await defineInvoke(context, chatSetSending)({ sending: chatStore.sending })
    }
    catch {
      // 推送失败不阻塞：后续 watch 会继续尝试
    }

    // 监听 sending 变化
    watch(() => chatStore.sending, (val) => {
      defineInvoke(context, chatSetSending)({ sending: val }).catch(() => {})
    })

    initialized = true
  }

  return { initialize }
})

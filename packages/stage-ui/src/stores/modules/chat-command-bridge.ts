// 对话指令桥接（P1-T13）
//
// 设计要点（依据 MASTER-PLAN §2.7 / P1-T13）：
// - 注册 onBeforeMessageComposed 钩子，在用户消息发送前把消息发到主进程
// - fire-and-forget：不 await 主进程响应，不阻塞消息发送
// - 主进程收到消息后走 ExecutionAI → WorldEngine 执行链路
// - 通道名与 main/chat-command/eventa.ts 一致，不跨包导入

import { defineInvoke, defineInvokeEventa } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { defineStore } from 'pinia'

import { useChatStore } from '../chat'

interface ChatCommandRequest { message: string }
interface ChatCommandResponse { handled: boolean, message: string }

const chatCommandExecute = defineInvokeEventa<ChatCommandResponse, ChatCommandRequest>(
  'eventa:invoke:chat:command:execute',
)

export const useChatCommandBridge = defineStore('chat-command-bridge', () => {
  const chatStore = useChatStore()
  let initialized = false

  function getContext(): ReturnType<typeof createContext>['context'] | null {
    if (typeof window === 'undefined')
      return null
    const win = window as { electron?: { ipcRenderer?: unknown } }
    if (!win.electron?.ipcRenderer)
      return null
    return createContext(win.electron.ipcRenderer as Parameters<typeof createContext>[0]).context
  }

  /**
   * 初始化：注册 onBeforeMessageComposed 钩子。
   * 幂等，重复调用安全。
   */
  function initialize(): void {
    if (initialized)
      return
    const context = getContext()
    if (!context)
      return

    // 用户消息发送前 → fire-and-forget 通知主进程
    chatStore.onBeforeMessageComposed((message) => {
      void defineInvoke(context, chatCommandExecute)({ message }).catch(() => {})
      return Promise.resolve()
    })

    initialized = true
  }

  return { initialize }
})

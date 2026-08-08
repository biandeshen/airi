// 对话状态服务（主进程侧）
//
// 设计要点（依据 MASTER-PLAN §2.7 / P1-T5）：
// - 渲染进程的 chat store 持有 sending 状态（用户是否正在对话）
// - 渲染进程通过 eventa invoke 通知主进程 sending 变化
// - 主进程维护一个布尔值，供 AutonomousScheduler 的 chatSendingProvider 查询
// - 纯逻辑 + eventa handler，与 world-state 的 Electron 接线层模式一致

import type { createContext } from '@moeru/eventa/adapters/electron/main'

import { defineInvokeHandler } from '@moeru/eventa'

import { chatSetSending } from './eventa'

/** eventa 主进程上下文类型 */
type MainContext = ReturnType<typeof createContext>['context']

/** 对话状态查询接口——供 AutonomousScheduler 使用 */
export interface ChatStateService {
  /** 用户是否正在对话（true 时暂停自主循环） */
  isSending: () => boolean
}

/**
 * 创建对话状态服务（主进程侧）。
 *
 * 注册 invoke handler 接收渲染进程的 sending 通知，
 * 返回 ChatStateService 供 AutonomousScheduler 查询。
 */
export function createChatStateService(context: MainContext): ChatStateService {
  let sending = false

  defineInvokeHandler(context, chatSetSending, ({ sending: value }) => {
    sending = value
  })

  return {
    isSending: () => sending,
  }
}

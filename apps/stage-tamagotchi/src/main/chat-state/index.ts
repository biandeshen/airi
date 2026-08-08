// 对话状态服务（主进程侧）
//
// 设计要点（依据 MASTER-PLAN §2.7 / P1-T5 / P1-T6）：
// - 渲染进程的 chat store 持有 sending 状态（用户是否正在对话）
// - 渲染进程通过 eventa invoke 通知主进程 sending 变化
// - 主进程维护一个布尔值，供 AutonomousScheduler 的 chatSendingProvider 查询
// - P1-T6：sending 变 true 时，如果桌宠正在活动中，立即中断（取消延时产出、恢复空闲）
// - 纯逻辑 + eventa handler，与 world-state 的 Electron 接线层模式一致

import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { WorldEngine } from '../world-engine/index'
import type { WorldStateService } from '../world-state/index'

import { defineInvokeHandler } from '@moeru/eventa'

import { chatSetSending } from './eventa'

/** eventa 主进程上下文类型 */
type MainContext = ReturnType<typeof createContext>['context']

/** 对话状态查询接口——供 AutonomousScheduler 使用 */
export interface ChatStateService {
  /** 用户是否正在对话（true 时暂停自主循环） */
  isSending: () => boolean
}

/** createChatStateService 依赖参数（P1-T6 注入 worldState + worldEngine） */
export interface ChatStateServiceOptions {
  /** 世界状态服务，用于查询桌宠是否正在活动中 */
  worldState: WorldStateService
  /** 世界引擎，用于中断当前活动 */
  worldEngine: WorldEngine
}

/**
 * 创建对话状态服务（主进程侧）。
 *
 * 注册 invoke handler 接收渲染进程的 sending 通知：
 * - 维护 sending 布尔值供 AutonomousScheduler 查询
 * - sending 变 true 且桌宠正在活动中时，调 worldEngine.interruptActivity() 中断
 *
 * 返回 ChatStateService 供 AutonomousScheduler 查询。
 */
export function createChatStateService(context: MainContext, options: ChatStateServiceOptions): ChatStateService {
  let sending = false
  const { worldState, worldEngine } = options

  defineInvokeHandler(context, chatSetSending, ({ sending: value }) => {
    sending = value
    // P1-T6：用户开始对话时，如果桌宠正在活动中，立即中断
    // interruptActivity 会：取消活动定时器、取消延时产出、恢复空闲、记中断日志
    if (value && worldState.getState().pet.activity != null) {
      worldEngine.interruptActivity()
    }
  })

  return {
    isSending: () => sending,
  }
}

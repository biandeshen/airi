// 对话指令服务（P1-T13）
//
// 设计要点（依据 MASTER-PLAN §2.7 / P1-T13）：
// - 用户消息通过 eventa 到达主进程后，直接当作指令传给 ExecutionAI
// - 跳过 DecisionAI.decide（用户已给了明确意图，不需要主 AI 再决策）
// - ExecutionAI 推断执行计划 → WorldEngine 应用计划
// - 如果 ExecutionAI 拒绝（如指令不合理），返回 handled: false
// - 纯逻辑 + eventa handler，不阻塞渲染进程消息发送（fire-and-forget in renderer）

import type { WorldStateService } from '../world-state/index'
import type { ExecutionAI } from '../execution-ai/index'
import type { WorldEngine } from '../world-engine/index'
import type { createContext } from '@moeru/eventa/adapters/electron/main'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'

import { chatCommandExecute } from './eventa'

type MainContext = ReturnType<typeof createContext>['context']

export interface ChatCommandServiceOptions {
  worldState: WorldStateService
  executionAI: ExecutionAI
  worldEngine: WorldEngine
}

/**
 * 创建对话指令服务——注册 eventa handler，处理用户消息中的指令。
 *
 * @returns cleanup 函数，注销 handler
 */
export function createChatCommandService(
  context: MainContext,
  options: ChatCommandServiceOptions,
): () => void {
  const { worldState, executionAI, worldEngine } = options
  const log = useLogg('main/chat-command').useGlobalConfig()

  const cleanup = defineInvokeHandler(context, chatCommandExecute, async ({ message }) => {
    try {
      const state = worldState.getCurrentWorldState()

      // 桌宠正在活动中 → 先中断当前活动
      if (state.pet.activity != null) {
        worldEngine.interruptActivity()
      }

      // 用户消息直接当作指令传给 ExecutionAI
      const result = await executionAI.execute(message, state)

      if (result.status === 'rejected') {
        log.withFields({ message, reason: result.reason }).log('Command rejected by execution AI')
        return { handled: false, message: result.reason }
      }

      // 世界引擎应用执行计划
      const applyResult = await worldEngine.applyPlan(result)
      if (!applyResult.success) {
        log.warn(`Apply plan failed: ${applyResult.message}`)
        return { handled: false, message: applyResult.message }
      }

      log.withFields({ message, action: result.action }).log('Command executed')
      return { handled: true, message: applyResult.message }
    }
    catch (error) {
      log.withError(error).warn('Command execution failed')
      return { handled: false, message: `指令执行失败: ${error}` }
    }
  })

  return cleanup
}

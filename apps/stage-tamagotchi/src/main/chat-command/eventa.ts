// 对话指令 eventa 契约（P1-T13）
//
// 设计要点（依据 MASTER-PLAN §2.7 / P1-T13）：
// - 用户对话消息发送前，通过 onBeforeMessageComposed 钩子把消息发到主进程
// - 主进程将用户消息直接当作指令传给 ExecutionAI 推断执行计划
// - 跳过 DecisionAI（用户已给了明确意图），走 ExecutionAI → WorldEngine 链路
// - 通道名是跨进程契约，渲染进程侧（stage-ui）用相同通道名重新 define

import { defineInvokeEventa } from '@moeru/eventa'

/** 渲染进程 → 主进程的请求参数 */
export interface ChatCommandRequest {
  /** 用户消息原文 */
  message: string
}

/** 主进程 → 渲染进程的响应 */
export interface ChatCommandResponse {
  /** 是否成功识别并执行了指令 */
  handled: boolean
  /** 执行结果描述或拒绝原因 */
  message: string
}

/** 对话指令执行契约 */
export const chatCommandExecute = defineInvokeEventa<ChatCommandResponse, ChatCommandRequest>(
  'eventa:invoke:chat:command:execute',
)

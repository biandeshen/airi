// 世界状态 context provider——把世界状态摘要注入主 AI 对话上下文
//
// 设计要点（依据 MASTER-PLAN §2.2 / P1-T2）：
// - 主 AI 决策「干什么」前需要感知世界状态（有哪些物品、在哪、多少）
// - 本 provider 每次对话发送前被同步调用，从 useWorldStateStore 读缓存摘要
// - strategy: ReplaceSelf，每轮用最新状态覆盖上一轮，避免历史状态堆积
// - 尚无数据时返回 null，跳过注入（首次拉取未完成时不阻塞对话）

import type { ContextMessage } from '../../../types/chat'

import { ContextUpdateStrategy } from '@proj-airi/server-sdk'
import { nanoid } from 'nanoid'

import { useWorldStateStore } from '../../modules/world-state'
import { useChatStateBridge } from '../../modules/chat-state-bridge'
import { useChatCommandBridge } from '../../modules/chat-command-bridge'

const WORLD_STATE_CONTEXT_ID = 'system:world-state'

/**
 * 构造世界状态 context message。
 *
 * 每次对话发送前由 chat-orchestrator-runtime 同步调用。
 * 返回的 text 会被格式化进最后一条 user message：
 *   [Context]
 *   - system:world-state: <摘要>
 */
export function createWorldStateContext(): ContextMessage | null {
  const store = useWorldStateStore()
  store.initialize()

  // 初始化对话状态桥接（首次调用时触发，后续幂等）
  void useChatStateBridge().initialize()

  // 初始化对话指令桥接（P1-T13，首次调用时触发，后续幂等）
  void useChatCommandBridge().initialize()

  const text = store.summary
  if (!text)
    return null

  return {
    id: nanoid(),
    contextId: WORLD_STATE_CONTEXT_ID,
    strategy: ContextUpdateStrategy.ReplaceSelf,
    text: `桌宠当前所在世界的状态摘要（主 AI 据此决定接下来干什么，但不能直接修改世界）:\n${text}`,
    createdAt: Date.now(),
  }
}

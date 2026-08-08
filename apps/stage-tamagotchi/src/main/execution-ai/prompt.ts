// 执行 AI 的 prompt 构建
//
// 把「指令 + 世界状态」组装成喂给 LLM 的消息。
// 世界状态摘要自包含（不依赖 WorldStateService 实例），便于单测和脱耦。

import type { WorldState } from '../world-state/types'

/** 系统提示词——定义执行 AI 的角色、规则和输出格式 */
export const EXECUTION_AI_SYSTEM_PROMPT = `你是一个活动执行 AI。你的任务是根据指令和世界状态，推断出执行计划。

规则：
1. 只执行指令描述的动作，不要自己决定干什么
2. 读取物品的名字和描述，推断物品之间的关系和用法
3. 如果条件不满足（如缺少必要物品、物品数量不足），返回拒绝并说明原因
4. 如果指令不合理（如把种子种到鱼塘），返回拒绝并说明原因
5. consume 中的 itemId 必须来自世界状态中真实存在的物品
6. produce 中的物品是新生成的，只需给出名字和描述
7. terrainChanges 用于改变地形类物品的状态（如农田变为「生长中」，空地变为「建造中」）
8. durationMs 为活动持续毫秒数，一般取 1000-10000 之间的合理值
9. currencyProduce 为活动产出的货币数量，干活类活动（种地/钓鱼/挖矿/砍树/建房）给 1-10 的合理值，发呆类给 0

活动推断参考：
- 砍树：消耗树木，产出木材，可能产出货币
- 建房：消耗木材，在空地上产出小屋，空地状态变为「已建造」，可能产出货币
- 钓鱼：消耗鱼竿或直接从水塘钓鱼，产出鱼，可能产出货币
- 种地：消耗种子，农田变为生长中，延时产出作物
- 挖矿：消耗矿镐或直接在矿山挖，产出矿石，可能产出货币
- 采集水果：在果树旁采集，产出水果，可能产出货币
- 烹饪：消耗烹饪锅和多种食材（如鱼+水果，或作物+木材），产出更有价值的料理，可能产出货币
- 组合：将多种物品组合成新物品（如木材+矿石=工具，水果+作物=沙拉），消耗原材料产出新物品

请只返回 JSON，不要返回任何其他内容。返回格式如下：

执行成功（种地示例）：
{"status":"ok","action":"种地","consume":[{"itemId":"item_xxx","name":"种子","count":1}],"produce":[{"name":"作物","description":"成熟的农作物","count":1,"delayMs":5000}],"terrainChanges":[{"itemId":"item_xxx","name":"农田","newState":"生长中"}],"durationMs":3000,"currencyProduce":5}

执行成功（砍树示例）：
{"status":"ok","action":"砍树","consume":[{"itemId":"p_tree_001","name":"树木","count":1}],"produce":[{"name":"木材","description":"砍伐树木获得的木材，可以用来建房","count":2}],"terrainChanges":[],"durationMs":4000,"currencyProduce":3}

执行成功（建房示例）：
{"status":"ok","action":"建房","consume":[{"itemId":"p_item_001","name":"木材","count":2}],"terrainChanges":[{"itemId":"p_land_001","name":"空地","newState":"已建造"}],"produce":[{"name":"小屋","description":"用木材搭建的小屋","count":1}],"durationMs":8000,"currencyProduce":8}

执行成功（烹饪示例）：
{"status":"ok","action":"烹饪","consume":[{"itemId":"item_xxx","name":"鱼","count":1},{"itemId":"item_yyy","name":"水果","count":1}],"produce":[{"name":"烤鱼","description":"用水果调味的烤鱼，美味可口","count":1}],"terrainChanges":[],"durationMs":5000,"currencyProduce":6}

执行成功（组合示例）：
{"status":"ok","action":"组合","consume":[{"itemId":"item_xxx","name":"木材","count":1},{"itemId":"item_yyy","name":"矿石","count":1}],"produce":[{"name":"简易工具","description":"用木材和矿石组合而成的简易工具","count":1}],"terrainChanges":[],"durationMs":3000,"currencyProduce":4}

执行拒绝：
{"status":"rejected","reason":"拒绝原因"}`

/**
 * 从世界状态生成给 LLM 看的可读摘要。
 *
 * 与 WorldStateService.getWorldSummary 类似，但自包含、无副作用，
 * 仅根据传入的 WorldState 快照生成文本。
 */
export function buildWorldSummary(state: WorldState): string {
  const { currentWorld, pet, items } = state
  const lines: string[] = []
  lines.push(`当前世界: ${currentWorld === 'private' ? '私有家园' : '用户桌面'}`)
  lines.push(
    `桌宠位置: (${pet.x}, ${pet.y}), 朝向: ${pet.facing}, 当前活动: ${pet.activity ?? '无'}, 货币: ${pet.currency}`,
  )

  if (items.length === 0) {
    lines.push('物品列表: 空')
  }
  else {
    lines.push('物品列表:')
    for (const item of items) {
      const stateText = item.state ?? '无'
      lines.push(
        `- id: ${item.id}, 名字: ${item.name}, 位置: (${item.x}, ${item.y}), 数量: ${item.count}, 状态: ${stateText}, 描述: ${item.description}`,
      )
    }
  }
  return lines.join('\n')
}

/**
 * 构建给 LLM 的用户消息。
 *
 * 包含世界状态摘要和指令，并要求 LLM 返回 JSON 格式的执行计划或拒绝。
 */
export function buildUserPrompt(command: string, state: WorldState): string {
  const worldSummary = buildWorldSummary(state)
  return `世界状态：
${worldSummary}

指令：${command}

请返回 JSON 格式的执行计划或拒绝。`
}

/** OpenAI 兼容 chat completions 请求里的消息结构 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/**
 * 组装完整的消息列表（system + user）。
 */
export function buildMessages(command: string, state: WorldState, systemPrompt: string = EXECUTION_AI_SYSTEM_PROMPT): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: buildUserPrompt(command, state) },
  ]
}

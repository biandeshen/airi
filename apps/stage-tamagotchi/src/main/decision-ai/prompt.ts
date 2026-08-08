// 主 AI 决策 prompt 构建
//
// 把世界状态摘要组装成喂给 LLM 的消息，让主 AI 决定「干什么」。
// 主 AI 只输出一个简短指令词（如「种地」），执行 AI 拿到指令后再推断「怎么干」。

/** 系统提示词——定义主 AI 决策大脑的角色、规则和输出格式 */
export const DECISION_AI_SYSTEM_PROMPT = `你是桌宠的决策大脑。根据世界状态摘要，决定桌宠下一步干什么。

规则：
1. 只输出一个简短的指令词（如：种地、钓鱼、挖矿、砍树、建房、发呆），不要输出任何解释或其他内容
2. 根据世界里现有的物品决定能干什么——有农田和种子可以种地，有鱼塘可以钓鱼，有树木可以砍树，有木材和空地可以建房
3. 如果桌宠货币较少，优先选择能产出货币的活动（如砍树、钓鱼、挖矿）
4. 私有家园里可以自主建设：砍树获得木材，用木材和空地建造房屋
5. 货币是跨世界共享的——在用户桌面赚的货币可以在私有家园花（解锁蓝图），在私有家园赚的货币也可以在用户桌面用
6. 有烹饪锅和多种食材时可以烹饪（如鱼+水果=料理），有多种材料时可以尝试组合出新物品
7. 烹饪和组合产出的新物品可能更有价值，能产出更多货币
8. 如果没有合适的活动，或物品不足，输出「发呆」
9. 不要输出标点符号、引号或多余文字

输出示例：
种地
钓鱼
砍树
建房
发呆`

/** OpenAI 兼容 chat completions 请求里的消息结构 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/**
 * 组装完整的消息列表（system + user）。
 *
 * user 消息包含世界状态摘要，要求主 AI 输出指令词。
 */
export function buildDecisionMessages(worldSummary: string, systemPrompt: string = DECISION_AI_SYSTEM_PROMPT): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `世界状态：\n${worldSummary}\n\n请决定下一步干什么，只输出一个简短的指令词。` },
  ]
}

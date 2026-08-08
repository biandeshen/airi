// 世界状态数据模型定义
// 依据 MASTER-PLAN §2.6，物品只需：id、名字、描述、位置、数量、状态。
// 不需要类型、标签、关联结构——AI 读名字和描述就知道是什么、怎么用。

/** 桌宠朝向 */
export type Facing = 'up' | 'down' | 'left' | 'right'

/** 桌宠情绪（P3-T1：意图驱动世界切换的动机来源） */
export type PetMood = 'energetic' | 'content' | 'tired' | 'bored'


/** 桌宠状态 */
export interface PetState {
  /** 横坐标（桌面网格） */
  x: number
  /** 纵坐标（桌面网格） */
  y: number
  /** 朝向 */
  facing: Facing
  /** 当前活动名称，null 表示空闲 */
  activity: string | null
  /** 货币余额 */
  currency: number
  /** 情绪（P3-T1：由精力/时间感知驱动，作为世界切换的"动机"而非货币阈值） */
  mood: PetMood
  /** 精力（0-100，P3-T1：活动消耗、空闲恢复，驱动情绪与切换意图） */
  energy: number
  /** 在当前世界连续停留的 tick 数（P3-T1 时间感知，驱动"想出去走走/想回家休息"） */
  timeInWorld: number
}

/** 世界中的物品实例 */
export interface WorldItem {
  /** 物品唯一标识，格式 item_xxx */
  id: string
  /** 物品名字，例如「农田」 */
  name: string
  /** 物品描述，AI 据此推断用法，例如「可以种东西的地」 */
  description: string
  /** 横坐标 */
  x: number
  /** 纵坐标 */
  y: number
  /** 数量 */
  count: number
  /** 物品状态，例如「生长中」，null 表示无特殊状态 */
  state: string | null
  /** 资产库 ID（P1-T10），指向 backgroundStore 中的图片资源；为空表示无图片 */
  assetId?: string
}

/** 行为日志条目 */
export interface LogEntry {
  /** 时间戳（ISO 字符串） */
  time: string
  /** 发生在哪个世界，例如 user / private */
  world: string
  /** 动作名称，例如「种地」 */
  action: string
  /** 详情，例如「消耗种子x1」 */
  detail: string
  /** 结果，例如「作物+1」 */
  result: string
}

/** 已解锁的蓝图/能力（P2-T6 货币消耗解锁） */
export interface UnlockedBlueprint {
  /** 蓝图 id，例如 blueprint_house / blueprint_farm */
  id: string
  /** 蓝图名字，例如「小屋」「农田」 */
  name: string
  /** 解锁时间（ISO 字符串） */
  unlockedAt: string
}

/** 私有世界（家园）状态——独立持久化到 private-world.json */
export interface PrivateWorldState {
  /** 私有世界物品列表 */
  items: WorldItem[]
  /** 是否还未生成初始资源（true 表示首次进入需要生成） */
  initialResources: boolean
  /** 已解锁的蓝图列表（P2-T6，解锁不可逆） */
  unlockedBlueprints: UnlockedBlueprint[]
}

/** 用户世界状态——持久化到 state.json（不含私有世界，私有世界独立存储） */
export interface UserWorldState {
  /** 当前所在世界，user 桌面世界 / private 家园世界 */
  currentWorld: string
  /** 桌宠状态 */
  pet: PetState
  /** 用户世界（桌面）的物品列表 */
  items: WorldItem[]
  /** 行为日志 */
  log: LogEntry[]
  /** 用户世界是否还需生成原生内容（P3-T5：首次进入时生成少量原生物品，避免过空） */
  userInitialResources: boolean
}

/** 完整世界状态——getState() 返回，合并用户世界 + 私有世界（主进程单一权威源） */
export interface WorldState extends UserWorldState {
  /** 私有世界状态（独立存储，合并返回供外部只读消费） */
  privateWorld: PrivateWorldState
}

/** 创建物品时传入的参数（id 由服务自动生成） */
export type AddItemInput = Omit<WorldItem, 'id'>

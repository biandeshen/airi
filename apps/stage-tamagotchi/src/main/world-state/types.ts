// 世界状态数据模型定义
// 依据 MASTER-PLAN §2.6，物品只需：id、名字、描述、位置、数量、状态。
// 不需要类型、标签、关联结构——AI 读名字和描述就知道是什么、怎么用。

/** 桌宠朝向 */
export type Facing = 'up' | 'down' | 'left' | 'right'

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

/** 私有世界（家园）状态 */
export interface PrivateWorldState {
  /** 私有世界物品列表 */
  items: WorldItem[]
  /** 是否还有初始资源 */
  initialResources: boolean
}

/** 完整世界状态——主进程单一权威源 */
export interface WorldState {
  /** 当前所在世界，user 桌面世界 / private 家园世界 */
  currentWorld: string
  /** 桌宠状态 */
  pet: PetState
  /** 当前世界的物品列表 */
  items: WorldItem[]
  /** 私有世界状态 */
  privateWorld: PrivateWorldState
  /** 行为日志 */
  log: LogEntry[]
}

/** 创建物品时传入的参数（id 由服务自动生成） */
export type AddItemInput = Omit<WorldItem, 'id'>

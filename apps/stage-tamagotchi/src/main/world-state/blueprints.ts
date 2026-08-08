// 蓝图目录（P2-T6 货币消耗解锁）
//
// 设计要点（依据 MASTER-PLAN §2.8 第六步 / P2-T6）：
// - 蓝图是私有世界消耗货币解锁的新能力/新物品
// - 解锁不可逆，余额不能为负
// - 每个蓝图定义解锁成本和解锁后添加到私有世界的物品
// - AI 读 getWorldSummary 中的已解锁蓝图列表，知道当前能干什么

import type { AddItemInput } from './types'

/** 蓝图定义 */
export interface Blueprint {
  /** 蓝图 id */
  id: string
  /** 蓝图名字 */
  name: string
  /** 解锁成本（货币） */
  cost: number
  /** 蓝图描述 */
  description: string
  /** 解锁后添加到私有世界的物品列表 */
  grantItems: AddItemInput[]
}

/**
 * 蓝图目录——所有可解锁的蓝图。
 *
 * 解锁后给私有世界添加对应物品，AI 读物品描述推断新活动。
 * 例如解锁「斧头」后，AI 看到斧头描述「用来砍树的工具」+ 树木描述，
 * 就能决策「砍树」。
 */
export const BLUEPRINTS: Blueprint[] = [
  {
    id: 'blueprint_axe',
    name: '斧头',
    cost: 5,
    description: '一把斧头，可以用来砍树获得木材',
    grantItems: [
      {
        name: '斧头',
        description: '用来砍树的工具，砍树消耗斧头耐久，产出木材',
        x: 2,
        y: 6,
        count: 1,
        state: null,
      },
    ],
  },
  {
    id: 'blueprint_fishing_rod',
    name: '鱼竿',
    cost: 8,
    description: '一根鱼竿，可以用来钓鱼',
    grantItems: [
      {
        name: '鱼竿',
        description: '用来钓鱼的工具，在水塘边使用可以钓到鱼',
        x: 11,
        y: 6,
        count: 1,
        state: null,
      },
    ],
  },
  {
    id: 'blueprint_house',
    name: '小屋蓝图',
    cost: 15,
    description: '小屋建造蓝图，解锁后可以在空地上建造小屋',
    grantItems: [],
  },
  {
    id: 'blueprint_pickaxe',
    name: '矿镐',
    cost: 10,
    description: '一把矿镐，可以用来在矿山挖矿获得矿石',
    grantItems: [
      {
        name: '矿镐',
        description: '用来挖矿的工具，在矿山使用可以挖出矿石',
        x: 4,
        y: 10,
        count: 1,
        state: null,
      },
    ],
  },
  {
    id: 'blueprint_fruit_tree',
    name: '果树',
    cost: 6,
    description: '一棵果树，种下后可以采集水果',
    grantItems: [
      {
        name: '果树',
        description: '一棵果树，可以采集水果，水果可以吃或拿去交换',
        x: 8,
        y: 10,
        count: 1,
        state: null,
      },
    ],
  },

  {
    id: 'blueprint_cooking_pot',
    name: '烹饪锅',
    cost: 12,
    description: '一个烹饪锅，可以用来组合食材烹饪出新的食物',
    grantItems: [
      {
        name: '烹饪锅',
        description: '用来烹饪的锅具，可以把鱼、水果、作物等食材组合烹饪成新的食物。烹饪消耗食材，产出更有价值的料理',
        x: 6,
        y: 8,
        count: 1,
        state: null,
      },
    ],
  }
]

/** 根据 id 查找蓝图 */
export function findBlueprint(id: string): Blueprint | undefined {
  return BLUEPRINTS.find(b => b.id === id)
}

/** 获取所有蓝图 id */
export function getBlueprintIds(): string[] {
  return BLUEPRINTS.map(b => b.id)
}

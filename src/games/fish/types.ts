/** 鱼吃鱼的世界状态类型（逻辑层与渲染层共用） */

export type AiMode = 'wander' | 'chase' | 'flee';

export interface AiState {
  mode: AiMode;
  /** 想去的世界坐标 */
  tx: number;
  ty: number;
  /** 距离下次决策还剩多少秒 */
  think: number;
  /** 追击/逃跑的对象 */
  targetId: number;
  /** 反应延迟：刚发现新目标时先愣一下，>0 期间不做新决策（`GM-fish-08`） */
  react: number;
  /** 本次追击还能坚持多久（<=0 就放弃） */
  hold: number;
  /** 放弃追击后的冷却，>0 期间只闲逛 */
  cool: number;
  /** 这个是「游出地图」的目标（`GM-fish-11`）：一路上不再改主意 */
  exiting?: boolean;
}

export interface Fish {
  id: number;
  kind: string;
  isPlayer: boolean;
  level: number;
  x: number;
  y: number;
  /** 朝向（弧度，+x = 右） */
  angle: number;
  /**
   * 左右朝向：1 = 朝右，-1 = 朝左。
   *
   * 渲染层**靠它做垂直镜像**，而不是把整条鱼旋转 180°——
   * 旋转 180° 会让鱼头朝左的同时「肚子朝上」，看起来像翻肚的死鱼（`GM-fish-11`）。
   */
  face: number;
  /** 体半径（世界单位） */
  r: number;
  hp: number;
  maxHp: number;
  /** 单次咬伤害 */
  dmg: number;
  /** 基础巡航速度 */
  speed: number;
  /** 当前等级内的经验（只有玩家会涨） */
  xp: number;
  /** 咬的剩余冷却 */
  biteCd: number;
  /** 张嘴动画剩余时间 */
  biteT: number;
  /** 冲刺强度 0~1 */
  lunge: number;
  /** 本次咬是否已经结算过（一口只结算一次，见 `FishLogic.resolveBite`） */
  biteHit: boolean;
  /** 受击闪白剩余时间 */
  hurt: number;
  /** 击退速度（会指数衰减） */
  knockX: number;
  knockY: number;
  /** 距离上次受伤的时间（回血用） */
  regen: number;
  /** 尾鳍摆动相位（让同屏鱼不同步） */
  phase: number;
  /** 冲刺能量 0~1（只有玩家会用） */
  boost: number;
  /** 本帧是否正在加速 */
  boosting: boolean;
  /** 烧干后的强制冷却剩余时间（>0 时点不着火，`GM-fish-09`） */
  boostCd: number;
  /** 加速视觉强度 0~1（上/下缓冲，避免速度线硬切换） */
  boostT: number;
  /** 携带的导弹数（`GM-fish-11`，只有玩家会捡到） */
  missiles: number;
  /**
   * 正在嚼的肉 id（0 = 没在吃，`GM-fish-12`）。
   *
   * 「咬到」只是开始嚼：只要嘴还贴着这块肉，每满 `MEAT.chew` 秒就咽下一口，
   * 大块肉要好几口才吃得完 —— 这就是「吃肉需要花时间」。
   */
  chewOn: number;
  dead: boolean;
  /** 死亡动画剩余时间（>0 留在场上淡出） */
  deadT: number;
  ai: AiState | null;
}

export type MeatFrom = 'ambient' | 'corpse';

export interface Meat {
  id: number;
  x: number;
  y: number;
  r: number;
  /** 一整块的总经验（**整数**：飘字直接印，不会出现 187.19999999999999） */
  xp: number;
  /** 吃掉后回多少血（受伤时优先消耗这一项，`GM-fish-09`） */
  heal: number;
  /** 这块肉总共分几口（`GM-fish-12`）：环境小肉 1 口，尸体大肉 3~6 口 */
  bites: number;
  /** 还剩几口 */
  bitesLeft: number;
  /** 当前这一口的咀嚼进度（秒，达到 `MEAT.chew` 就咽下一口） */
  chew: number;
  /** 还没发出去的经验 / 回血（每口按剩余口数均分，最后一口吃掉余数） */
  xpLeft: number;
  healLeft: number;
  /**
   * 成熟期（秒）：>0 时咬不到。
   * 刚被咬死掉出来的肉会飘开一下，否则会被**同一口咬合窗口**当场吃掉，
   * 又变回「咬死即升级」（`GM-fish-09`）。
   */
  ripe: number;
  /** 剩余存活时间 */
  ttl: number;
  /** 总存活时间（算淡出/闪烁） */
  ttlMax: number;
  from: MeatFrom;
  vx: number;
  vy: number;
  phase: number;
}

/** 地上的道具（`GM-fish-11`）：目前只有导弹 */
export type PickupKind = 'missile';

export interface Pickup {
  id: number;
  kind: PickupKind;
  x: number;
  y: number;
  r: number;
  /** 剩余存活时间（到点消失，换个地方再刷） */
  ttl: number;
  ttlMax: number;
  phase: number;
}

/** 飞行中的导弹 */
export interface Missile {
  id: number;
  x: number;
  y: number;
  angle: number;
  /** 锁定的目标 id（0 = 没有目标，直线飞） */
  targetId: number;
  /** 剩余飞行时间 */
  ttl: number;
  /** 尾焰粒子计时 */
  trail: number;
}

/**
 * 珊瑚障碍物（`GM-fish-11` / `GM-fish-12`）。
 *
 * v1.5 起横轴是无限的，所以珊瑚不再钉在「左右边界带」，而是**按区块随机生长**：
 * `chunk` 是它所属的区块下标，区块进出活动范围时整簇生成 / 回收。
 */
export interface Coral {
  id: number;
  /** 所属区块（世界 x / CORAL.chunk 取整） */
  chunk: number;
  x: number;
  y: number;
  r: number;
  phase: number;
  /** 0~1 配色扰动 */
  tone: number;
  /** 枝丫数量 */
  arms: number;
  /** 存活时间（秒）：刚生成的礁石用这个做淡入/生长 */
  age: number;
}

export type FishEventType =
  | 'bite' | 'hit' | 'kill' | 'eat' | 'levelup' | 'death'
  | 'pickup' | 'fire' | 'boom' | 'bump';

export interface FishEvent {
  type: FishEventType;
  x: number;
  y: number;
  /**
   * 伤害数字 / 经验数字 / 回血量。
   *
   * **永远是整数**（`GM-fish-12`）：逻辑层在 push 事件前统一取整，
   * 否则 `+187.19999999999999` 这种浮点尾巴会原样印到飘字上。
   */
  value?: number;
  /** 本次吃肉的「经验」还是「回血」：1 = 回血飘字，0/省略 = 经验飘字 */
  heal?: number;
  /** 这次咽下去之后这块肉还剩几口（`GM-fish-12`，0 = 吃完了） */
  left?: number;
  /** 是否与玩家有关（渲染层据此决定震屏、数字颜色） */
  player?: boolean;
  /** 目标等级（击杀时用于显示） */
  level?: number;
}

export interface FishWorld {
  fish: Fish[];
  meat: Meat[];
  /** 地上的导弹道具 */
  pickups: Pickup[];
  /** 飞行中的导弹 */
  missiles: Missile[];
  /** 边界珊瑚（开局生成，静态障碍） */
  coral: Coral[];
  /** 存活时间（秒） */
  time: number;
  over: boolean;
  /** 击杀数（玩家） */
  kills: number;
  /** 吃肉数（玩家） */
  eaten: number;
  /** 发射导弹数（结算面板用） */
  fired: number;
}

export interface FishInput {
  /** 转向目标方向（不用归一化，逻辑里会归一） */
  dirX: number;
  dirY: number;
  /** 是否有输入（松手会减速，但不会急停） */
  active: boolean;
  /** 本帧是否请求咬（边沿触发，逻辑消费一次） */
  bite: boolean;
  /** 是否按住加速（能量不足时逻辑自己会拦下） */
  boost?: boolean;
  /** 本帧是否请求发射导弹（边沿触发） */
  missile?: boolean;
  /**
   * 「准备中」：开始页把画面当动态封面用 —— 鱼照游，但不打玩家、不结算、不计时。
   * `GM-fish-11` 的「刚进游戏不要直接对战，先点开始」靠这个开关实现。
   */
  ready?: boolean;
}

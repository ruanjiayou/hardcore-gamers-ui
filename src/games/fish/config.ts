/**
 * 鱼吃鱼：全部可调数值与鱼种表（`GM-fish-01`）。
 *
 * 这里只放**纯数据与纯函数**，不碰 DOM、不存状态 —— 服务端将来要复用同一套数值时，
 * 把这个文件搬过去即可；单测也直接对它断言。
 *
 * `GM-fish-10` 把等级上限从 8 拉到 **100**，鱼种从 6 种扩到 **40 种**。
 * 为了不让「第 100 级」变成一条占满屏幕的怪物，成长曲线全部改成**次线性**：
 * 前 8 级的手感与旧版基本一致，之后增长逐步放缓（体型/血量）而经验需求**加速上升**。
 *
 * `GM-fish-11` 把**地图放大三倍并接上海面**：世界顶上是天空（`SURFACE_Y` 以上），
 * 下面是海水；鱼只能待在水里。
 *
 * `GM-fish-12` 把**左右打开成无限海洋**：玩家可以一直往左或往右游，
 * 身后的鱼/肉/珊瑚/背景被回收、身前不断生成，而「活动窗口」宽度始终是 `ARENA.w`。
 * 纵向仍然是有限的（海面 → 海底）。
 */

/**
 * 活动窗口的宽度与高度（世界单位 = 像素 @zoom 1）。
 *
 * **横向不再是一条硬边界**（`GM-fish-12`）：世界在 x 方向无限延伸，
 * `ARENA.w` 现在的含义是「同时维护内容的宽度 / 密度换算基准」。
 * 回收线见 `CULL`：离玩家超过 2200 的东西会被丢掉，
 * 新东西在玩家前进方向的那一侧生成 —— 所以「往一边游，另一边慢慢消失，总宽度不变」。
 *
 * 高度仍然是真实的边界：上面是海面、下面是海底。
 */
export const ARENA = { w: 4800, h: 3000 } as const;

/**
 * 海面（世界 y）。**这条线以上是天空，以下是海水**。
 *
 * 取 620：整张图 3000 高，天空占上面约 1/5 —— 镜头贴到水面时能看到天空、太阳和云，
 * 但潜下去两屏就只剩深蓝，不会让「天」喧宾夺主。
 */
export const SURFACE_Y = 620;

/** 海面以下的可游深度（世界单位） */
export const WATER_H = ARENA.h - SURFACE_Y;

/**
 * 横向回收半宽（`GM-fish-12`）。
 *
 * 玩家左右各 2200 都没有东西被回收 —— 大约 4 个屏幕的缓冲，
 * 「往回游两屏还能看到刚才那片海」，再远才消失。
 *
 * 为什么不取更大：同时维护的内容是**有限的**（AI 22 条），摊得越开、
 * 屏幕上越稀。第一版按 ±2760 维护，实测长距离直游时一屏只有 1~2 条鱼，
 * 收到 ±2200 之后密度回到 3 条上下。
 */
export const CULL = 2200;

/** 最高等级（8 → 100：一整条食物链，从沙丁鱼到深海王） */
export const MAX_LEVEL = 100;

/**
 * 体半径。
 *
 * 旧的 `16 + 4×(lv-1)` 到 100 级是 412 —— 比半个世界还大，镜头再拉远也没法看。
 * 改成 `16 + 78 × t^0.72`（t = 进度 0~1）：前 10 级长得快（有成长感），
 * 后面逐渐放缓，100 级封顶在 94。
 *
 * 注意**不取整**：取整后后期每级只涨 0.5px，相邻两级会被 `round` 抹成同一个值，
 * 「越高级体型越大」的断言会挂。
 */
export function levelRadius(level: number): number {
  const t = (Math.max(1, level) - 1) / (MAX_LEVEL - 1);
  return 16 + 78 * Math.pow(t, 0.72);
}

/**
 * 血量上限。旧公式线性（100 级 3505），而伤害也用线性的话，
 * 「打一条同级鱼要几口」的比例会一路变——所以两个都用 `^0.92` 同阶增长。
 */
export function levelMaxHp(level: number): number {
  return Math.round(40 + 34 * Math.pow(Math.max(0, level - 1), 0.92));
}

/**
 * 单次咬的伤害：**只由等级决定**（同级恒定、越高级越强）。
 * 指数 0.92 和血量对齐，保证「几条口咬死同级」在任何等级都差不多。
 */
export function levelDamage(level: number): number {
  return Math.round(9 + 7 * Math.pow(Math.max(0, level - 1), 0.92));
}

/**
 * 巡航速度。旧公式 `168 - 5×(lv-1)` 在 34 级就变负数了 ——
 * 现在是 `168 - 60 × t^0.7`：1 级 168，100 级 108，大鱼慢但不会倒着游。
 */
export function levelSpeed(level: number): number {
  const t = (Math.max(1, level) - 1) / (MAX_LEVEL - 1);
  return 168 - 60 * Math.pow(t, 0.7);
}

/**
 * 加速（`GM-fish-07` / `GM-fish-09`）：饥饿鲨式的「冲刺」。
 *
 * v1.2 按试玩反馈改成「快、短、冷却也快」：速度倍率提到 2.25，
 * 满能量只能冲 1.7 秒左右，**烧干后强制冷却 1.3 秒**（期间点不着火），
 * 冷却结束时能量已经回满 —— 冲一段、歇一下、再冲，节奏比原来「等 3.6 秒回充」紧凑得多。
 *
 * **只有玩家会冲刺**：AI 没有任何 boost 代码路径（`updateBoost` 只对玩家调用），
 * 逃跑/追击用的是 `moveFish` 里的固定倍率，永远追不上冲刺中的玩家。
 */
export const BOOST = {
  /** 每秒消耗（满能量约 1.7 秒烧完） */
  drain: 0.6,
  /** 每秒回充（烧空到满约 1.4 秒，比冷却略短，冷却结束时必然是满的） */
  regen: 1.1,
  /** 烧干后的强制冷却（秒）——「加完速后快速 CD」 */
  cooldown: 1.3,
  /** 低于这个量不能「点火」，但正在加速时允许一路烧到 0 */
  minStart: 0.14,
  /** 冲刺速度倍率（1.85 → 2.25：按下就要有「窜出去」的差别） */
  speedMul: 2.25,
  /** 冲刺时转向变钝（有惯性才像「窜出去」） */
  turnMul: 0.72,
} as const;

/** 没有输入时玩家保持的滑行速度（不操作也在水里漂，不会像踩了刹车） */
export const PLAYER_IDLE_MUL = 0.68;

/**
 * 升到下一级所需经验（满级返回 0）。
 *
 * 前 8 级与旧版 `30 + 25d + 10d²` **基本持平**（7 级累计 1645 → 1659），
 * 后面加一项 `1.1 × d^2.55` —— 这一项在前期几乎为 0，越往后涨得越快，
 * 就是「越到后面成长经验成倍增加」：20 级 6.4k、50 级 61k、99 级 224k。
 *
 * 为什么不用「每级 ×1.x」的纯指数：`1.15^99` 是天文数字，一局三分钟连 30 级都摸不到，
 * 100 级就成了纯摆设。三次项是「加速增长」和「可达」之间的折中。
 */
export function xpToNext(level: number): number {
  if (level >= MAX_LEVEL) return 0;
  const d = level - 1;
  return Math.round(30 + 20 * d + 9 * d * d + 1.1 * Math.pow(d, 2.55));
}

/** 咬：猛扑 / 判定 / 冷却（`GM-fish-02` / `GM-fish-09` / `GM-fish-10`） */
export const BITE = {
  /** 冷却（从按下算起） */
  cooldown: 0.38,
  /** 猛扑附加速度（520 → 430：上一版扑 47px 太远，追尾时容易「穿过去」） */
  lungeSpeed: 430,
  /** 猛扑持续时间（0.18 → 0.15） */
  lungeTime: 0.15,
  /**
   * 张嘴动画 / 补判窗口时长。
   * 必须 ≥ `lungeTime`，否则扑到一半就不再判定了（冲刺把人送到嘴边也白搭）。
   */
  window: 0.17,
  /** 嘴部点 = 头心 + r × 这个系数 */
  mouth: 0.95,
  /** 判定半径 = 目标 r + 自己 r × 这个系数 */
  reach: 0.45,
  /** 前方扇区半角 60° */
  coneCos: Math.cos(Math.PI / 3),
} as const;

/** 回血 */
export const REGEN = { delay: 2.5, perSec: 2 } as const;

/**
 * 肉（`GM-fish-03` / `GM-fish-09`）。
 *
 * v1.2 三条规则：
 * 1. **必须咬才能吃**（`eatReach`）—— 以前蹭一下就自动进嘴，路过肉就白拿；
 *    现在只有 `BITE.window` 内、嘴部点够得着才吃得到。
 * 2. 击杀掉 **1 块大肉**（`bigR*`），经验 = 旧版所有碎块的合计，
 *    想吃就得游回去咬那一口 —— 「咬死即升级」的错觉没有了。
 * 3. `GM-fish-10`：环境肉的经验随玩家等级涨（`ambientMeatXp`），
 *    否则 80 级以后吃一块 8 点的小肉等于没吃。
 */
export const MEAT = {
  /**
   * 地图上常驻的环境肉块数（26 → 70，和放大的地图一起涨）。
   * 密度约为旧版的 97%：地图大了三倍，视野没变，所以屏幕上的肉看起来和上一版一样多。
   */
  ambient: 70,
  /**
   * 环境肉基础经验（8 → 10）。
   * 等级上限拉到 100 之后经验需求是旧版的两三倍，肉不给力的话前中期会明显卡住；
   * 加上「必须咬才吃得到」让每次吃肉都要多补一口，这里补回一部分。
   */
  ambientXp: 10,
  /** 环境肉被吃后补一块的间隔 */
  respawn: 0.5,
  /** 存活时间与最后闪烁时长 */
  ttl: 20,
  fade: 4,
  /** 尸体按「旧版碎块数」折算总经验：块数 = corpseBase + ⌊等级 × corpsePerLevel⌋ */
  corpseBase: 3,
  corpsePerLevel: 0.5,
  /** 尸体经验（5/3 → 6/3.6）：咬死只是开始，还得游回去补一口，给足回报 */
  corpseXpBase: 6,
  corpseXpPerLevel: 3.6,
  /** 大肉块半径（世界单位） */
  bigRBase: 13,
  bigRPerLevel: 1.8,
  bigRMax: 26,
  /** 吸附距离（按玩家半径的倍数）与吸附速度；**只在咬的窗口内生效** */
  magnetRange: 2.2,
  magnetSpeed: 260,
  /** 咬合判定：肉心到嘴部点 < 玩家r × eatReach + 肉r × eatMeatReach */
  eatReach: 0.95,
  eatMeatReach: 1.5,
  /**
   * **每咬一口需要的持续咬合时间（秒，`GM-fish-12`）**。
   *
   * 需求：「每次吃肉需要花时间，大块的肉要多几次吃，不能一口吃完」。
   * 所以「咬到」不再等于「吃掉」—— 咬到只是开始嚼：玩家启动一口之后，
   * 只要嘴还贴着肉就自动继续嚼，每满 `chew` 秒咽下一口。
   */
  chew: 0.4,
  /** 一块肉最多分几口（再大也不要变成磨牙） */
  bitesMax: 6,
  /**
   * 进食时玩家的速度倍率（`GM-fish-12`）。
   * 大块肉要站在那儿嚼几秒，如果还能全速游，肉会被自己「游过去」而吃不完；
   * 减速也让「停下来吃」有风险（追兵会追上来）—— 这就是「花时间」的代价。
   */
  eatSlow: 0.28,
  /**
   * 尸体肉的成熟期（秒）：刚被咬死的肉会往外飘一下，这段时间咬不到。
   * 不加的话，击杀那一口的咬合窗口会把它当场吃掉 —— 「咬死即升级」又回来了。
   */
  ripe: 0.38,
  /** 环境小肉的回血量 */
  heal: 4,
  /** 尸体大肉的回血量（比小肉多，受伤时先靠它补） */
  corpseHealBase: 6,
  corpseHealPerLevel: 2,
} as const;

/**
 * 环境肉的经验随玩家等级放大（`GM-fish-10`）。
 *
 * `8 × lv^0.85`：1 级还是 8 点（前 8 级手感不变），100 级 400 点。
 * 意思是「你游到更深的海域，连碎肉都更肥」——不然高等级只能靠咬大鱼升级，
 * 环境肉会彻底变成装饰品。
 */
export function ambientMeatXp(playerLevel: number): number {
  return Math.round(MEAT.ambientXp * Math.pow(Math.max(1, playerLevel), 0.85));
}

/**
 * 一块肉要分几口吃完（`GM-fish-12`）。
 *
 * 环境小肉（r = 11）**一口**，保持「游过去咬一下就拿到」的节奏；
 * 尸体大肉随体积增加口数：r=14.8（1 级鱼）3 口、r=22（10 级）5 口、r=26 封顶 6 口。
 * 这条函数是纯的，单测直接断言「大块 >= 小块、且不超过 `bitesMax`」。
 */
export function meatBites(r: number): number {
  if (r < MEAT.bigRBase) return 1;
  const extra = Math.round((r - MEAT.bigRBase) / 3);
  return Math.max(1, Math.min(MEAT.bitesMax, 2 + extra));
}

/**
 * **导弹道具**（`GM-fish-11`）。
 *
 * 需求的原文是「可以用来杀死比自己等级高的鱼」—— 所以它不做「造成多少伤害」，
 * 而是**直接判定击杀**：锁定一条比你高等级的鱼，追上去，命中即死。
 * 没有可锁定的目标时按「最近的鱼」打，再没有就直着飞出去（打中谁算谁）。
 *
 * 三条限制保证它不破坏平衡：
 * 1. 拾取物稀少（场上最多 2 个）、固定在玩家附近刷，但漂一会儿就消失；
 * 2. 最多带 3 发，一局里拿不到几发；
 * 3. **AI 完全没有导弹**（和冲刺一样，只有玩家有）。
 */
export const MISSILE = {
  /** 场上同时存在的道具数 */
  maxOnMap: 2,
  /** 道具补刷间隔（秒） */
  spawnMin: 9,
  /** 道具存活时间：太久会飘到地图另一头找不着 */
  ttl: 42,
  /** 一次最多带几发 */
  carry: 3,
  /** 道具的视觉/拾取半径（比肉大一点，远远就能看见） */
  pickR: 18,
  /** 拾取半径 = 玩家 r × 这个系数 + 道具 r（撞上就拿到，不用咬） */
  pickReach: 1.05,
  /** 刷新时离玩家的距离区间 */
  spawnMinD: 520,
  spawnMaxD: 1180,
  /** 飞行速度（世界单位/秒） */
  speed: 700,
  /** 追踪转向角速度（弧度/秒） */
  turn: 3.6,
  /** 飞行寿命：打不到就自爆，不会一直挂在场上 */
  life: 3.4,
  /** 锁定半径：只在这个范围内找目标 */
  lockRange: 1600,
  /** 命中判定 = 目标 r × 0.95 + 这个值 */
  hitPad: 12,
  /** 爆炸对周围其他鱼的溅射：按最大血量比例扣，并击退 */
  blastR: 210,
  blastHpFrac: 0.22,
  blastKnock: 420,
} as const;

/**
 * 珊瑚障碍物（`GM-fish-11` / `GM-fish-12`）。
 *
 * v1.4 的需求是「可出现珊瑚障碍物，地图左右边界变化时出现或消失，而不是一直存在」——
 * 当时横向是有边界的，所以珊瑚长在左右两条边界带里。
 *
 * v1.5 横向变成**无限海洋**，没有「边界带」可长了，于是改成**按区块随机生长**：
 * 世界沿 x 切成一个个 `chunk` 宽的区块，每个区块用确定性伪随机长出 0~2 簇礁石；
 * 只在玩家附近几个区块里存活，游远了就回收（`age` 淡入，看不见接缝）。
 *
 * 好处是「同一片海游回去还是那几簇」，不会一回头就变样 —— 因为区块种子只由
 * 区块下标与固定种子决定，跟玩家走到哪儿无关。
 *
 * 它们是**实体障碍**：玩家撞不过去，AI 会贴着滑开。
 */
export const CORAL = {
  /** 一个区块的世界宽度（= 视野宽度的 1.2 倍左右：屏幕里通常 1~2 簇） */
  chunk: 1200,
  /** 每个区块最少 / 最多几簇（0 也要可能：空海才显得「礁石是偶然遇到的」） */
  minPerChunk: 0,
  maxPerChunk: 2,
  /** 视野外再保留几个区块（来回游不会反复重建） */
  keep: 1,
  /** 半径范围 */
  rMin: 58,
  rMax: 104,
  /** 碰撞半径按绘制半径的几折算（珊瑚枝丫之间是空的，别用整圆挡路） */
  solid: 0.78,
  /** 最上面一簇离海面留的距离（珊瑚不能穿出水面） */
  topGap: 150,
  /** 淡入时长（秒）：刚进入活动范围的礁石不是「啪」地出现 */
  grow: 0.7,
} as const;

/**
 * AI（`GM-fish-04` / `GM-fish-08`）。
 *
 * 这一版按「**笨一点**」调：感知近、转身慢、发现目标要先愣一下、
 * 追一会儿会放弃、咬的时候还会瞄偏。宁可让它们漏，也不要像制导导弹。
 */
export const AI = {
  /**
   * 场上保持的 AI 条数。
   * 9（2800×1800）→ 22（4800×3000）：地图大了 2.9 倍，密度约为旧版的 85%
   * （旧 1.79 条/百万单位²，新 1.53）—— 屏幕上看到的鱼和上一版差不多，不会空海一片。
   */
  count: 22,
  /** 决策间隔（错峰） */
  think: 0.42,
  /** 发现新目标后的「反应延迟」：这段时间维持原方向，玩家有半拍可以反应 */
  reactMin: 0.16,
  reactMax: 0.46,
  /** 感知到「高我一级」就逃的范围 */
  fleeRange: 320,
  /** 感知到「比我低级」就追的范围 */
  chaseRange: 400,
  /** 同级鱼进入这个范围才会互相盯上 */
  sameRange: 190,
  /** 血量低于这个比例强制逃跑 */
  panicHp: 0.3,
  /** 咬的触发距离 = (r1 + r2) × 系数 */
  biteRange: 1.35,
  /**
   * 死亡后补一条的延迟。
   *
   * `GM-fish-12` 把 2.4~4.5s 压到 0.9~1.7s：横向无限之后，玩家一路直游会持续把
   * 落后的鱼甩出回收线（22 条、±2200 的窗口，168px/s 约 0.8 条/秒）。
   * 补刷要是比回收慢，海面就会越游越空 —— 这条延迟现在是「补得上」的下限。
   */
  respawnMin: 0.9,
  respawnMax: 1.7,
  /**
   * 补充刷新时离玩家的最小距离（避免「脸前凭空冒出来」）。
   * 开局那批不走这个值 —— 走「围绕玩家的环带」，否则安全距离比视野还大，
   * 一开局屏幕里一条鱼都看不到（第一版就踩了这个坑）。
   */
  spawnSafe: 520,
  /** 转向角速度（6.5 → 5.6：转身慢一点，绕得开） */
  turnRate: 5.6,
  /** 追击最多持续多久就放弃（秒，随机系数 0.7~1.3） */
  chaseHold: 3.2,
  /** 放弃追击后的冷却（这段时间只闲逛） */
  coolDown: 1.1,
  /** 瞄准误差（弧度）：追击点绕目标转一个随机角度，偶尔会扑空 */
  aimError: 0.18,
  /** 逃跑方向抖动（弧度） */
  fleeJitter: 0.55,
  /**
   * 闲逛时「决定游走离开」的概率（`GM-fish-11` / `GM-fish-12`）。
   * 每次重新挑闲逛目标时掷一次：中了就挑一个很远的点，一路游到回收线之外消失。
   * 0.16 = 大约每 6 次闲逛有一次离场，海里的鱼始终在「有人进来、有人游走」。
   */
  migrate: 0.16,
} as const;

/** 玩家转向角速度（比 AI 跟手） */
export const TURN_RATE = 8;

/** 体型/外形 */
export type FishShape = 'round' | 'normal' | 'flat' | 'puffer' | 'long' | 'shark';

/** 体表花纹（渲染层画的，纯视觉） */
export type FishPattern = 'stripe' | 'spot';

export interface FishKind {
  key: string;
  name: string;
  minLevel: number;
  maxLevel: number;
  /** 速度倍率 */
  speedMul: number;
  /** 血量倍率 */
  hpMul: number;
  /** 攻击倾向 0~1：同级别时有多大概率主动咬 */
  aggression: number;
  shape: FishShape;
  body: string;
  belly: string;
  fin: string;
  /** 可选体表花纹：竖条纹（虎鲨/小丑鱼）、斑点（鲸鲨/石斑） */
  pattern?: FishPattern;
}

/** 写鱼种表用的缩写：只写差异，其余取默认值 */
function kind(
  key: string,
  name: string,
  minLevel: number,
  maxLevel: number,
  shape: FishShape,
  body: string,
  belly: string,
  fin: string,
  tweak: { speedMul?: number; hpMul?: number; aggression?: number; pattern?: FishPattern } = {},
): FishKind {
  return {
    key, name, minLevel, maxLevel, shape, body, belly, fin,
    speedMul: tweak.speedMul ?? 1,
    hpMul: tweak.hpMul ?? 1,
    aggression: tweak.aggression ?? 0.4,
    pattern: tweak.pattern,
  };
}

/**
 * **40 种 AI 鱼**（`GM-fish-10`）：从沙丁鱼一路到深海王，覆盖 1~100 级。
 *
 * 相邻两档的等级区间**留一级重叠**，这样换档时不会「突然只有一种鱼」；
 * `kindsForLevel` 返回 2~3 种，刷怪时随机取一个。
 *
 * 命名原则：前 20 种是现实海洋生物（沙丁鱼→剑鱼→鲨鱼→鲸），
 * 后 20 种往神话/远古走（沧龙、巨齿鲨、海妖、深海王）—— 和《饥饿鲨》后期一个路子。
 */
export const FISH_KINDS: FishKind[] = [
  kind('sardine', '沙丁鱼', 1, 4, 'long', '#a8bccf', '#eef5fb', '#8298ad', { speedMul: 1.15, hpMul: 0.8, aggression: 0.15 }),
  kind('silverside', '银鱼', 1, 5, 'long', '#cfd9e6', '#ffffff', '#9fb0c4', { speedMul: 1.22, hpMul: 0.7, aggression: 0.1 }),
  kind('clown', '小丑鱼', 2, 6, 'round', '#f97316', '#fff1e6', '#fdba74', { aggression: 0.35, pattern: 'stripe' }),
  kind('snapper', '蓝笛鲷', 3, 7, 'normal', '#2f6fe4', '#bfdbfe', '#facc15', { speedMul: 1.05, hpMul: 1.1, aggression: 0.45 }),
  kind('butterfly', '蝴蝶鱼', 4, 8, 'flat', '#fbbf24', '#fff7d6', '#1f2937', { hpMul: 0.9, aggression: 0.3, pattern: 'stripe' }),
  kind('damsel', '雀鲷', 5, 9, 'round', '#38bdf8', '#e0f2fe', '#0369a1', { speedMul: 1.1, hpMul: 0.95, aggression: 0.5 }),
  kind('parrot', '鹦嘴鱼', 6, 10, 'normal', '#34d399', '#d1fae5', '#f472b6', { speedMul: 0.96, hpMul: 1.15, aggression: 0.4 }),
  kind('puffer', '河豚', 7, 11, 'puffer', '#fbbc2a', '#fff7d6', '#f59e0b', { speedMul: 0.75, hpMul: 1.9, aggression: 0.55 }),
  kind('lionfish', '狮子鱼', 8, 12, 'flat', '#f43f5e', '#ffe4e6', '#7f1d1d', { speedMul: 0.9, hpMul: 1.1, aggression: 0.7, pattern: 'stripe' }),
  kind('bream', '真鲷', 9, 13, 'normal', '#fda4af', '#fff1f2', '#be123c', { hpMul: 1.1, aggression: 0.35 }),
  kind('grouper', '石斑鱼', 10, 14, 'round', '#a16207', '#fef3c7', '#713f12', { speedMul: 0.9, hpMul: 1.5, aggression: 0.6, pattern: 'spot' }),
  kind('eel', '海鳗', 12, 16, 'long', '#14532d', '#4ade80', '#052e16', { speedMul: 1.12, hpMul: 1.2, aggression: 0.75 }),
  kind('barracuda', '梭鱼', 13, 18, 'long', '#7c8fa3', '#e8eef6', '#5b6b7d', { speedMul: 1.25, hpMul: 0.9, aggression: 0.85 }),
  kind('bonito', '鲣鱼', 15, 20, 'long', '#1d4ed8', '#bfdbfe', '#1e3a8a', { speedMul: 1.2, aggression: 0.7 }),
  kind('mahi', '鬼头刀', 17, 22, 'flat', '#22c55e', '#fde047', '#166534', { speedMul: 1.25, aggression: 0.6 }),
  kind('sailfish', '旗鱼', 19, 24, 'long', '#6366f1', '#c7d2fe', '#312e81', { speedMul: 1.3, aggression: 0.7 }),
  kind('tuna', '金枪鱼', 21, 27, 'normal', '#1e3a8a', '#dbeafe', '#0f172a', { speedMul: 1.15, hpMul: 1.3, aggression: 0.6 }),
  kind('bluefin', '蓝鳍金枪', 24, 30, 'long', '#0c4a6e', '#a5f3fc', '#082f49', { speedMul: 1.2, hpMul: 1.4, aggression: 0.65 }),
  kind('swordfish', '剑鱼', 26, 32, 'long', '#64748b', '#e2e8f0', '#334155', { speedMul: 1.25, hpMul: 1.1, aggression: 0.8 }),
  kind('hammerhead', '锤头鲨', 28, 35, 'shark', '#94a3b8', '#f1f5f9', '#475569', { speedMul: 1.05, hpMul: 1.6, aggression: 0.85 }),
  kind('shark', '灰礁鲨', 31, 38, 'shark', '#9aa8b8', '#f4f8fc', '#6d7c8c', { hpMul: 2.0, aggression: 0.9 }),
  kind('greatwhite', '大白鲨', 34, 42, 'shark', '#cbd5e1', '#ffffff', '#64748b', { speedMul: 1.05, hpMul: 2.1, aggression: 0.95 }),
  kind('tiger', '虎鲨', 37, 45, 'shark', '#78716c', '#e7e5e4', '#44403c', { hpMul: 2.0, aggression: 0.95, pattern: 'stripe' }),
  kind('megamouth', '巨口鲨', 40, 48, 'shark', '#57534e', '#a8a29e', '#292524', { speedMul: 0.9, hpMul: 2.2, aggression: 0.7 }),
  kind('whaleshark', '鲸鲨', 43, 52, 'shark', '#1e40af', '#dbeafe', '#1e293b', { speedMul: 0.86, hpMul: 2.4, aggression: 0.6, pattern: 'spot' }),
  kind('sperm', '抹香鲸', 46, 55, 'shark', '#44403c', '#a8a29e', '#1c1917', { speedMul: 0.95, hpMul: 2.2, aggression: 0.8 }),
  kind('humpback', '座头鲸', 50, 59, 'shark', '#475569', '#cbd5e1', '#1e293b', { speedMul: 0.9, hpMul: 2.3, aggression: 0.7 }),
  kind('bluewhale', '蓝鲸', 54, 63, 'shark', '#1e3a8a', '#93c5fd', '#0f172a', { speedMul: 0.88, hpMul: 2.5, aggression: 0.7 }),
  kind('giantsquid', '大王乌贼', 58, 67, 'long', '#7f1d1d', '#fca5a5', '#450a0a', { speedMul: 1.1, hpMul: 1.8, aggression: 0.9 }),
  kind('mosasaur', '沧龙', 61, 70, 'long', '#0f766e', '#5eead4', '#042f2e', { speedMul: 1.1, hpMul: 2.1, aggression: 0.95 }),
  kind('plesiosaur', '蛇颈龙', 64, 73, 'long', '#166534', '#86efac', '#052e16', { hpMul: 2.2, aggression: 0.9 }),
  kind('dunkle', '邓氏鱼', 67, 76, 'round', '#3f3f46', '#a1a1aa', '#18181b', { speedMul: 0.95, hpMul: 2.3, aggression: 1 }),
  kind('megalodon', '巨齿鲨', 70, 79, 'shark', '#334155', '#94a3b8', '#0f172a', { speedMul: 1.05, hpMul: 2.4, aggression: 1 }),
  kind('leviathan', '利维坦', 73, 82, 'shark', '#1e1b4b', '#818cf8', '#09090b', { hpMul: 2.5, aggression: 1, pattern: 'stripe' }),
  kind('kraken', '海妖', 76, 85, 'round', '#581c87', '#d8b4fe', '#2e1065', { hpMul: 2.4, aggression: 0.95 }),
  kind('abyss', '深渊鲸', 79, 88, 'shark', '#1f2937', '#6b7280', '#030712', { speedMul: 0.95, hpMul: 2.6, aggression: 1 }),
  kind('lava', '熔岩鲨', 82, 90, 'shark', '#b91c1c', '#fdba74', '#450a0a', { speedMul: 1.1, hpMul: 2.3, aggression: 1 }),
  kind('ghost', '幽灵鲨', 85, 93, 'shark', '#a5f3fc', '#f0fdff', '#0e7490', { speedMul: 1.05, hpMul: 2.2, aggression: 0.95 }),
  kind('tide', '潮汐之主', 88, 96, 'shark', '#0d9488', '#fde68a', '#134e4a', { hpMul: 2.5, aggression: 1, pattern: 'spot' }),
  kind('king', '深海王', 92, 100, 'shark', '#111827', '#fbbf24', '#78350f', { speedMul: 1.02, hpMul: 2.6, aggression: 1 }),
];

/**
 * **玩家的 8 段进化外观**（`GM-fish-10`）。
 *
 * 100 级如果只是体型变大，玩到后期会「还是一条橙色小鱼」——
 * 所以每 12~13 级换一次外形：普通鱼 → 宽体 → 长体 → 鲨形，配色一路从琥珀走到白金。
 *
 * `hpMul` / `speedMul` 恒为 1：**只改外观**，数值全部来自 `level*()` 那几条曲线。
 * （`checkLevelUp` 会拿 `kindByKey(p.kind).hpMul` 重算血量，倍率不是 1 就会「靠换皮白嫖属性」。）
 *
 * `GM-fish-11` 起这里的配色可以被**皮肤**覆盖（见 `skins.ts`），外形分档不变。
 */
export const PLAYER_STAGES: FishKind[] = [
  kind('player', '幼鱼', 1, 12, 'normal', '#ffb340', '#fff4d6', '#f08a2c', { aggression: 0 }),
  kind('player2', '游鱼', 13, 24, 'normal', '#ffc766', '#fff7e0', '#f39c33', { aggression: 0 }),
  kind('player3', '鲈形', 25, 36, 'flat', '#ffd27f', '#fffaee', '#f5a623', { aggression: 0 }),
  kind('player4', '长体', 37, 48, 'long', '#ffd98f', '#fffcf2', '#e8901a', { aggression: 0 }),
  kind('player5', '鲨形', 49, 60, 'shark', '#f7c06a', '#fff6e3', '#d97706', { aggression: 0 }),
  kind('player6', '巨鲨', 61, 72, 'shark', '#f0a94e', '#ffeacd', '#b45309', { aggression: 0 }),
  kind('player7', '深海霸主', 73, 84, 'shark', '#e8963a', '#ffe0b8', '#92400e', { aggression: 0 }),
  kind('player8', '白金王', 85, 100, 'shark', '#ffe9a8', '#fffdf5', '#c2872a', { aggression: 0 }),
];

/** 玩家 1 级的外观（`FishLogic` 开局用） */
export const PLAYER_KIND: FishKind = PLAYER_STAGES[0];

/** 某等级对应的玩家外观 */
export function playerKindForLevel(level: number): FishKind {
  for (let i = PLAYER_STAGES.length - 1; i >= 0; i--) {
    if (level >= PLAYER_STAGES[i].minLevel) return PLAYER_STAGES[i];
  }
  return PLAYER_STAGES[0];
}

const BY_KEY = new Map<string, FishKind>(
  [...PLAYER_STAGES, ...FISH_KINDS].map(k => [k.key, k]),
);

export function kindByKey(key: string): FishKind {
  return BY_KEY.get(key) || PLAYER_KIND;
}

/** 某个等级能出现的鱼种（等级在区间内） */
export function kindsForLevel(level: number): FishKind[] {
  const list = FISH_KINDS.filter(k => level >= k.minLevel && level <= k.maxLevel);
  return list.length ? list : FISH_KINDS;
}

/**
 * 刷怪等级分布：40% 更低 / 30% 同级 / 30% 更高。
 *
 * 等级差随玩家等级放大（`GM-fish-10`）：1~29 级最多差 2 级，
 * 30 级以后 3 级、60 级以后 4 级、90 级以后 5 级 —— 100 级的表里
 * 「差 2 级」几乎没意义，得让海域里同时有能吃的和要躲的。
 */
export function spawnLevel(playerLevel: number, roll: number): number {
  const span = 2 + Math.floor(playerLevel / 30);
  let d: number;
  if (roll < 0.4) d = roll < 0.2 ? -span : -(span - 1);
  else if (roll < 0.7) d = 0;
  else d = roll < 0.88 ? 1 : span;
  return Math.max(1, Math.min(MAX_LEVEL, playerLevel + d));
}

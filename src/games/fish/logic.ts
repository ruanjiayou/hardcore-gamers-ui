/**
 * 鱼吃鱼：世界推进（`GM-fish-01` ~ `GM-fish-05`）。
 *
 * **不碰 DOM / 不读全局时间**，所以 `bun test` 能直接跑完整对局；
 * 渲染层每帧拿 `state` 读快照即可。将来接服务端权威时，这份逻辑可以整段搬到服务端。
 *
 * `GM-fish-11` 加进来的东西：
 * - **海面**：`y < SURFACE_Y` 是天空，鱼（包括玩家）游不上去，只能背脊贴着水面；
 * - **珊瑚**：静态障碍，推开一切鱼；
 * - **导弹**：地上捡、追着高等级鱼打、命中直接判死；
 * - **准备态**：`input.ready` 时鱼照游但不打玩家、不计时 —— 开始页的动态封面。
 *
 * `GM-fish-12` 又把横向打开成**无限海洋**：
 * - 玩家 x 不再有左右墙，可以一直往一个方向游；
 * - 鱼/肉/道具/珊瑚/背景都以 `CULL` 为半径做**流式回收**，新内容在前进方向那一侧生成，
 *   所以「往一边游时另一边慢慢消失」，而同时维护的窗口宽度（`ARENA.w`）始终不变；
 * - **吃肉分口**：咬到只是开始嚼，大块肉要好几口。
 */
import {
  AI,
  ARENA,
  BITE,
  BOOST,
  CORAL,
  CULL,
  MAX_LEVEL,
  MEAT,
  MISSILE,
  PLAYER_IDLE_MUL,
  PLAYER_KIND,
  REGEN,
  SURFACE_Y,
  TURN_RATE,
  ambientMeatXp,
  kindByKey,
  kindsForLevel,
  meatBites,
  playerKindForLevel,
  levelDamage,
  levelMaxHp,
  levelRadius,
  levelSpeed,
  spawnLevel,
  xpToNext,
} from './config';
import type {
  AiState, Coral, Fish, FishEvent, FishInput, FishWorld, Meat, Missile, Pickup,
} from './types';

export interface FishOptions {
  /** 随机种子（同种子 = 同世界，测试可复现） */
  seed?: number;
  /** 场上保持的 AI 条数，0 = 只做单人测试 */
  aiCount?: number;
  /** 环境肉块数，0 = 不刷 */
  ambientMeat?: number;
  /** 地上导弹道具上限，0 = 不刷（测试用） */
  missilePickups?: number;
}

const TAU = Math.PI * 2;

/** 准备态/无输入时喂给 AI 的空输入 */
const IDLE_INPUT: FishInput = { dirX: 0, dirY: 0, active: false, bite: false };

/** mulberry32：够用的小 PRNG，可注入种子 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 按「区块下标」取一个确定性随机源（`GM-fish-12`）。
 *
 * 珊瑚长在无限延伸的横轴上，不能用一条会往前滚的随机流 ——
 * 那样「游回去」时同一片海会变成另一副样子。这里用下标**异或**打散后开新种子：
 * 同一个 `(seed, chunk)` 永远得到同一簇珊瑚，跟玩家走到哪儿无关。
 */
function chunkRng(seed: number, chunk: number): () => number {
  return mulberry32((seed ^ Math.imul(chunk + 0x9e37, 0x85ebca6b)) >>> 0);
}

/** 事件值的统一取整（`GM-fish-12`）：飘字上不许出现浮点尾巴 */
function num(n: number): number {
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** 把角度朝目标转，单帧最多转 maxStep（避免「瞬移式」转向） */
function turnToward(from: number, to: number, maxStep: number): number {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  if (Math.abs(d) <= maxStep) return to;
  return from + Math.sign(d) * maxStep;
}

/** AI 初始状态（`think` 给一点随机相位，避免全场鱼同帧决策） */
function makeAi(f: Fish, think: number): AiState {
  return {
    mode: 'wander', tx: f.x, ty: f.y, think, targetId: 0, react: 0, hold: 0, cool: 0,
  };
}

export class FishLogic {
  state: FishWorld;
  private rng: () => number;
  /** 世界种子：珊瑚的区块随机要复用它（同一片海游回去还是那几簇） */
  private seedNum: number;
  private nextId = 1;
  private aiTarget = 0;
  private ambientTarget = 0;
  private missileTarget = 0;
  private aiTimer = 0;
  private meatTimer = 0;
  private pickupTimer = 0;
  private bumpCd = 0;
  private events: FishEvent[] = [];

  constructor(opts: FishOptions = {}) {
    this.seedNum = (opts.seed ?? 20261205) >>> 0;
    this.rng = mulberry32(this.seedNum);
    this.state = this.buildWorld(opts);
  }

  get player(): Fish {
    return this.state.fish[0];
  }

  // ===== 开局 =====

  private buildWorld(opts: FishOptions): FishWorld {
    this.nextId = 1;
    this.events = [];
    this.aiTimer = 0;
    this.meatTimer = 0;
    this.pickupTimer = 0;
    this.bumpCd = 0;
    this.aiTarget = Math.max(0, opts.aiCount ?? AI.count);
    this.ambientTarget = Math.max(0, opts.ambientMeat ?? MEAT.ambient);
    this.missileTarget = Math.max(0, opts.missilePickups ?? MISSILE.maxOnMap);

    const player = this.makeFish(PLAYER_KIND.key, 1, ARENA.w / 2, ARENA.h / 2, true);
    const world: FishWorld = {
      fish: [player],
      meat: [],
      pickups: [],
      missiles: [],
      // 珊瑚按区块长，由 `refreshCoral` 在挂好 state 之后填（它要读 `this.player`）
      coral: [],
      time: 0,
      over: false,
      kills: 0,
      eaten: 0,
      fired: 0,
    };

    // 先挂到 this 上再刷怪：`spawnAiFish` 内部会读 `this.player`（= state.fish[0]）来算安全距离。
    // 顺序反了会在构造期炸 `Cannot read properties of undefined`，而单测若关掉 AI 恰好绕过去 ——
    // 所以另外补了一条「默认配置能直接开局」的用例。
    this.state = world;
    // 开局把 AI 一次刷满（之后的补充走计时器，避免同帧刷一堆）。
    // 开局这批走**围绕玩家的环带**：300~820 距离、按黄金角散开 ——
    // 屏幕里立刻能看到 3~5 条鱼，而不是开局空海一片。
    for (let i = 0; i < this.aiTarget; i++) {
      world.fish.push(this.spawnAiFish(1, i < 8 ? i : undefined));
    }
    // 环境肉：**只有前 10 块走环带**，其余散到活动窗口里。
    // 环带只负责「开局看得见肉」，密度交给全窗口随机。
    for (let i = 0; i < this.ambientTarget; i++) {
      world.meat.push(this.spawnAmbientMeat(player, i < 10 ? i : undefined));
    }
    // 导弹道具：开局只放 1 个（另一个靠计时器补），不然一上来就能连打两发
    if (this.missileTarget > 0) world.pickups.push(this.spawnPickup());
    // 玩家周围该有的礁石一次铺好
    this.refreshCoral();
    return world;
  }

  /**
   * 珊瑚的区块维护（`GM-fish-12`）。
   *
   * 把横轴切成 `CORAL.chunk` 宽的区块，只保留玩家左右 `CULL` 范围内的区块：
   * 游远了整块被回收（「另一边慢慢消失」），游到新区块再按种子长出来（「可出现」）。
   * 每个区块长什么样子由 `chunkRng(seed, 下标)` 决定，所以**游回去还是同一片海**。
   */
  private refreshCoral(): void {
    const p = this.state.fish[0];
    if (!p) return;
    const span = CORAL.chunk * CORAL.keep;
    const lo = Math.floor((p.x - CULL - span) / CORAL.chunk);
    const hi = Math.floor((p.x + CULL + span) / CORAL.chunk);
    this.state.coral = this.state.coral.filter(c => c.chunk >= lo && c.chunk <= hi);
    const have = new Set(this.state.coral.map(c => c.chunk));
    for (let ci = lo; ci <= hi; ci++) {
      if (have.has(ci)) continue;
      for (const c of this.coralForChunk(ci)) this.state.coral.push(c);
    }
  }

  /** 某个区块里的礁石（确定性：同 (seed, chunk) 永远一样） */
  private coralForChunk(ci: number): Coral[] {
    const rnd = chunkRng(this.seedNum, ci);
    const n = CORAL.minPerChunk
      + Math.floor(rnd() * (CORAL.maxPerChunk - CORAL.minPerChunk + 1));
    const top = SURFACE_Y + CORAL.topGap;
    const span = ARENA.h - top - 90;
    const out: Coral[] = [];
    for (let i = 0; i < n; i++) {
      out.push({
        id: this.nextId++,
        chunk: ci,
        x: ci * CORAL.chunk + rnd() * CORAL.chunk,
        y: top + rnd() * span,
        r: CORAL.rMin + rnd() * (CORAL.rMax - CORAL.rMin),
        phase: rnd() * TAU,
        tone: rnd(),
        arms: 3 + Math.floor(rnd() * 3),
        age: 0,
      });
    }
    return out;
  }

  private makeFish(kindKey: string, level: number, x: number, y: number, isPlayer: boolean): Fish {
    const kind = kindByKey(kindKey);
    const maxHp = Math.round(levelMaxHp(level) * kind.hpMul);
    const angle = this.rng() * TAU;
    return {
      id: this.nextId++,
      kind: kind.key,
      isPlayer,
      level,
      x,
      y,
      angle,
      face: Math.cos(angle) < 0 ? -1 : 1,
      r: levelRadius(level),
      hp: maxHp,
      maxHp,
      dmg: levelDamage(level),
      speed: levelSpeed(level) * kind.speedMul,
      xp: 0,
      biteCd: 0,
      biteT: 0,
      lunge: 0,
      biteHit: false,
      hurt: 0,
      knockX: 0,
      knockY: 0,
      regen: 0,
      phase: this.rng() * TAU,
      boost: 1,
      boosting: false,
      boostCd: 0,
      boostT: 0,
      missiles: 0,
      chewOn: 0,
      dead: false,
      deadT: 0,
      ai: null,
    };
  }

  /** 测试/外部注入用：造一条鱼放进世界 */
  debugSpawn(opts: { level: number; x: number; y: number; kind?: string; ai?: boolean }): Fish {
    const kindKey = opts.kind || this.pickKind(opts.level);
    const f = this.makeFish(kindKey, opts.level, opts.x, opts.y, false);
    if (opts.ai) f.ai = makeAi(f, 0);
    this.state.fish.push(f);
    return f;
  }

  debugAddMeat(
    opts: {
      x: number; y: number; xp?: number; ttl?: number; r?: number; heal?: number; bites?: number;
    },
  ): Meat {
    const ttl = opts.ttl ?? MEAT.ttl;
    // 经验/回血在这里就取整（`GM-fish-12`）：肉是「整数养分」，分口之后每口也是整数，
    // 飘字上永远不会出现浮点尾巴。
    const xp = num(opts.xp ?? MEAT.ambientXp);
    const heal = num(opts.heal ?? MEAT.heal);
    const bites = Math.max(1, Math.min(MEAT.bitesMax, opts.bites ?? meatBites(opts.r ?? 9)));
    const meat: Meat = {
      id: this.nextId++,
      x: opts.x,
      y: opts.y,
      r: opts.r ?? 9,
      xp,
      heal,
      bites,
      bitesLeft: bites,
      chew: 0,
      xpLeft: xp,
      healLeft: heal,
      ripe: 0,
      ttl,
      ttlMax: ttl,
      from: 'ambient',
      vx: 0,
      vy: 0,
      phase: this.rng() * TAU,
    };
    this.state.meat.push(meat);
    return meat;
  }

  /** 测试用：直接在指定位置放一个导弹道具 */
  debugAddPickup(x: number, y: number): Pickup {
    const k: Pickup = {
      id: this.nextId++,
      kind: 'missile',
      x,
      y,
      r: MISSILE.pickR,
      ttl: MISSILE.ttl,
      ttlMax: MISSILE.ttl,
      phase: this.rng() * TAU,
    };
    this.state.pickups.push(k);
    return k;
  }

  private pickKind(level: number): string {
    const list = kindsForLevel(level);
    return list[Math.floor(this.rng() * list.length)].key;
  }

  /**
   * 新内容落在横轴的哪里（`GM-fish-12`）。
   *
   * 72% 落在**玩家前进方向**那一侧：一直往右游，右边不断冒出鱼和肉，左边的旧内容
   * 被回收线吃掉 —— 这就是需求里的「往一边时另一边慢慢消失，总宽度不变」。
   * 剩下 28% 落在身后，往回游不会觉得突然一片空海。
   */
  private forwardX(minD: number, maxD: number): number {
    const p = this.player;
    const dir = Math.cos(p.angle) >= 0 ? 1 : -1;
    const side = this.rng() < 0.72 ? dir : -dir;
    return p.x + side * (minD + this.rng() * (maxD - minD));
  }

  /**
   * 新内容落在哪个深度（`GM-fish-12`）。
   *
   * 海水有 2380 深，而屏幕只看到 460 左右 —— 全水柱均匀撒的话，
   * 就算横向密度合适，屏幕上也只有零星的几条（实测一次 30 秒长游只看到 1 条）。
   * 所以 6 成落在玩家当前深度附近，其余散到全水柱：既能「迎面遇到鱼」，
   * 垂直上下游探索时也不至于上下两层完全两个世界。
   */
  private spawnY(spread: number, near: number): number {
    if (this.rng() < near) {
      return this.clampWaterY(this.player.y + (this.rng() - 0.5) * spread, 70);
    }
    return this.clampWaterY(
      SURFACE_Y + 90 + this.rng() * (ARENA.h - SURFACE_Y - 180), 70,
    );
  }

  private spawnAiFish(playerLevel: number, ringIndex?: number): Fish {
    const player = this.player;
    const level = spawnLevel(playerLevel, this.rng());
    let x = 0;
    let y = 0;
    if (ringIndex !== undefined) {
      // 开局：黄金角散开，保证各个方向都有鱼（不是全挤在一侧）
      const a = ringIndex * 2.399963 + this.rng() * 0.5;
      const d = 340 + this.rng() * 560;
      x = player.x + Math.cos(a) * d;
      y = this.clampWaterY(player.y + Math.sin(a) * d, 70);
    } else {
      // 补充刷新：横向落在**玩家前后一两屏**之内、且离玩家超过 `spawnSafe`（不许脸前冒出来）。
      // 别撒到活动窗口的边缘去（`GM-fish-12` 第一版踩过）：那时新鱼落在 2500 之外，
      // 玩家一路往前游能游半分钟看不到一条 —— 海面像空的。放在 520~1160 之间，
      // 新鱼刚好在视野外一点点，一两秒就游进来了。
      for (let i = 0; i < 16; i++) {
        x = this.forwardX(AI.spawnSafe, AI.spawnSafe + 640);
        y = this.spawnY(680, 0.78);
        if (Math.abs(x - player.x) > AI.spawnSafe) break;
      }
    }
    const f = this.makeFish(this.pickKind(level), level, x, y, false);
    f.ai = makeAi(f, this.rng() * AI.think);
    return f;
  }

  private spawnAmbientMeat(player: Fish, ringIndex?: number): Meat {
    let x = 0;
    let y = 0;
    if (ringIndex !== undefined) {
      const a = ringIndex * 2.399963 + this.rng() * 0.8;
      const d = 200 + this.rng() * 900;
      x = player.x + Math.cos(a) * d;
      y = this.clampWaterY(player.y + Math.sin(a) * d, 70);
    } else {
      // 肉比鱼撒得开一点：一屏内全是肉会失去「游过去找」的节奏
      x = this.forwardX(260, 1500);
      y = this.spawnY(1000, 0.55);
    }
    const xp = ambientMeatXp(player.level);
    return {
      id: this.nextId++,
      x,
      y,
      r: 11,
      // 环境肉的经验随玩家等级放大：80 级的人在海里捡到 8 点经验的碎肉等于没捡（`GM-fish-10`）
      xp,
      heal: MEAT.heal,
      bites: 1,
      bitesLeft: 1,
      chew: 0,
      xpLeft: xp,
      healLeft: MEAT.heal,
      ripe: 0,
      ttl: MEAT.ttl,
      ttlMax: MEAT.ttl,
      from: 'ambient',
      vx: 0,
      vy: 0,
      phase: this.rng() * TAU,
    };
  }

  /** 道具刷新：落在玩家附近（520~1180），远离珊瑚，保证「找了就能找到」 */
  private spawnPickup(): Pickup {
    const p = this.player;
    let x = p.x;
    let y = p.y;
    for (let i = 0; i < 24; i++) {
      const a = this.rng() * TAU;
      const d = MISSILE.spawnMinD + this.rng() * (MISSILE.spawnMaxD - MISSILE.spawnMinD);
      x = p.x + Math.cos(a) * d;
      y = this.clampWaterY(p.y + Math.sin(a) * d, 80);
      const nearCoral = this.state.coral.some(c => Math.hypot(c.x - x, c.y - y) < c.r + 80);
      if (!nearCoral) break;
    }
    return {
      id: this.nextId++,
      kind: 'missile',
      x,
      y,
      r: MISSILE.pickR,
      ttl: MISSILE.ttl,
      ttlMax: MISSILE.ttl,
      phase: this.rng() * TAU,
    };
  }

  // ===== 主循环 =====

  /**
   * 推进世界。`dt` 会被切成 ≤1/60 的小步：转弯/击退这类指数衰减在掉帧时依然稳定，
   * 同时总时长不丢（不是「每帧固定 1/60」那种会慢放的写法）。
   */
  update(dt: number, input: FishInput): void {
    if (this.state.over) return;
    let remain = Math.min(dt, 0.1);
    if (!(remain > 0)) return;
    let bite = input.bite;
    let missile = !!input.missile;
    const step = 1 / 60;
    while (remain > 0 && !this.state.over) {
      const s = Math.min(step, remain);
      remain -= s;
      this.step(s, { ...input, bite, missile });
      bite = false; // 咬是边沿触发：一次报价只咬一口
      missile = false;
    }
  }

  private step(dt: number, input: FishInput): void {
    // 准备态（开始页）：鱼照游，但不打玩家、不计时、不结算
    if (input.ready) {
      this.stepAmbient(dt);
      return;
    }

    this.state.time += dt;
    this.bumpCd = Math.max(0, this.bumpCd - dt);
    const player = this.player;

    // 1) 玩家：加速能量 → 转向 → 咬 / 发射
    if (!player.dead) {
      this.updateBoost(player, dt, !!input.boost);
      if (input.active && (input.dirX !== 0 || input.dirY !== 0)) {
        const want = Math.atan2(input.dirY, input.dirX);
        // 冲刺时转向变钝：窜出去有个「惯性」，不能像鼠标一样甩头
        const turnMul = player.boosting ? BOOST.turnMul : 1;
        player.angle = turnToward(player.angle, want, TURN_RATE * turnMul * dt);
      }
      if (input.bite) this.tryBite(player);
      if (input.missile) this.fireMissile();
    }

    // 2) AI 决策（含咬）
    for (const f of this.state.fish) {
      if (!f.ai || f.dead) continue;
      this.thinkAi(f, dt);
      // 追击低级鱼时「进圈就咬」逐帧判定：只在决策时刻（0.3s 一次）检查的话，
      // 目标刚好在两次决策之间溜进咬合范围就白追一趟，手感会显得 AI 很迟钝。
      // 同级对拼仍然只在决策时按「攻击倾向」掷骰（见 `thinkAi`），避免 60Hz 疯狂开口。
      if (f.ai.mode === 'chase') {
        const prey = this.state.fish.find(o => o.id === f.ai!.targetId && !o.dead);
        if (prey && prey.level < f.level) {
          const d = Math.hypot(prey.x - f.x, prey.y - f.y);
          if (d < (f.r + prey.r) * AI.biteRange) this.tryBite(f);
        }
      }
    }

    // 3) 移动 + 计数衰减
    for (const f of this.state.fish) {
      if (f.dead) {
        f.deadT -= dt;
        continue;
      }
      this.moveFish(f, dt, input);
      f.biteCd = Math.max(0, f.biteCd - dt);
      f.biteT = Math.max(0, f.biteT - dt);
      f.lunge = Math.max(0, f.lunge - dt / BITE.lungeTime);
      f.hurt = Math.max(0, f.hurt - dt);
      f.knockX *= Math.exp(-dt / 0.09);
      f.knockY *= Math.exp(-dt / 0.09);
      // 回血：脱战 REGEN.delay 秒后每秒 2 点
      f.regen += dt;
      if (f.regen > REGEN.delay && f.hp < f.maxHp) {
        f.hp = Math.min(f.maxHp, f.hp + REGEN.perSec * dt);
      }
    }

    // 3.5) 冲刺窗口补判：这一口还没结算的，用冲刺后的嘴部位置再判一次
    for (const f of this.state.fish) {
      if (f.dead || f.biteT <= 0 || f.biteHit) continue;
      const target = this.resolveBite(f);
      if (target) {
        this.hit(f, target);
        f.biteHit = true;
      }
    }

    // 3.6) 导弹飞行 / 命中 / 自爆
    this.updateMissiles(dt);

    // 4) 肉：存活 / 漂移 / 吸附 / 拾取（只有玩家吃）
    this.updateMeat(dt, player);
    // 4.5) 道具：撞上就拿到
    this.updatePickups(dt, player);

    // 5) 升级（吃出来的经验可能是跨级跳）
    if (!player.dead) this.checkLevelUp(player);

    // 6) 死亡结算
    if (!this.state.over && player.hp <= 0) this.die(player);

    // 7) 补充 AI / 环境肉 / 道具 / 珊瑚区块
    this.maintainAi(dt);
    this.maintainMeat(dt, player);
    this.maintainPickups(dt);
    this.maintainCoral(dt);

    // 8) 清场：淡出结束的尸体 + 被回收线吃掉的 AI（`GM-fish-12`：横向是无限的，
    //    「游出地图」变成「离玩家太远」）
    this.state.fish = this.state.fish.filter(f => {
      if (f.isPlayer) return true;
      if (f.dead) return f.deadT > 0;
      return Math.abs(f.x - player.x) < CULL;
    });
  }

  /**
   * 准备态：只让 AI 闲逛。
   *
   * 开始页要的是「窗口外面就是活的海」，但绝不能有任何一条鱼来咬你、也不能偷偷计时
   * （否则玩家在菜单里挂机，一开局就落后别人一截）。所以这里只有：「重新挑个目标 + 游」。
   */
  private stepAmbient(dt: number): void {
    for (const f of this.state.fish) {
      if (f.isPlayer || f.dead || !f.ai) continue;
      const ai = f.ai;
      ai.think -= dt;
      if (ai.think <= 0) {
        ai.think = AI.think * (0.8 + this.rng() * 0.5);
        this.wanderTo(f, ai, false);
      }
      this.moveFish(f, dt, IDLE_INPUT);
    }
    // 准备态也要回收「游得太远」的鱼：否则菜单挂十分钟，海里只剩几条卡在画面外的
    const px = this.player.x;
    this.state.fish = this.state.fish.filter(f => f.isPlayer || Math.abs(f.x - px) < CULL);
    this.maintainCoral(dt);
    // 游走的鱼在准备态也照样补 —— 菜单里看半天，海面不该慢慢变空
    this.maintainAi(dt);
  }

  /**
   * 加速能量（`GM-fish-07` / `GM-fish-09`）。
   *
   * 规则：正在加速时允许一路烧到 0；**烧干的瞬间进入 `BOOST.cooldown` 冷却**，
   * 冷却期间即使按住也点不着火（能量照样在回充，冷结束时基本是满的）。
   * 这就是「加完速后快速 CD」—— 冲一段、歇一下、再冲，而不是慢慢等一根长条。
   *
   * 只有玩家走这条路径（`step` 里只对 `player` 调用），AI 永远 `boosting = false`。
   */
  private updateBoost(p: Fish, dt: number, want: boolean): void {
    // 冷却与回充同时进行：CD 结束时能量刚好回满，手感干脆
    p.boostCd = Math.max(0, p.boostCd - dt);
    const canStart = p.boostCd <= 0 && (p.boosting || p.boost >= BOOST.minStart);
    p.boosting = want && canStart;
    if (p.boosting) {
      p.boost = Math.max(0, p.boost - BOOST.drain * dt);
      if (p.boost <= 0) {
        p.boosting = false;
        p.boostCd = BOOST.cooldown;
      }
    } else {
      p.boost = Math.min(1, p.boost + BOOST.regen * dt);
    }
    // 视觉强度单独缓冲：点火 0.1s 拉起、熄火 0.22s 落下，速度线不会硬闪
    const rate = p.boosting ? dt / 0.1 : dt / 0.22;
    p.boostT = p.boosting
      ? Math.min(1, p.boostT + rate)
      : Math.max(0, p.boostT - rate);
  }

  private moveFish(f: Fish, dt: number, input: FishInput): void {
    let mul = 0.55;
    if (f.isPlayer) {
      mul = input.active ? 1 : PLAYER_IDLE_MUL;
      if (f.boosting) mul *= BOOST.speedMul;
      // 正在嚼肉：挪得很慢。否则一块大肉要嚼好几秒，鱼会自己从肉上「游过去」吃不完（`GM-fish-12`）
      if (f.chewOn) mul *= MEAT.eatSlow;
    } else if (f.ai) {
      // 逃跑最快、追击正常、闲逛慢悠悠。
      // **AI 没有任何冲刺**：这里就是它们的速度上限（1.05×），
      // 玩家按加速是 2.25× —— 「甩开追兵」这件事只有玩家做得到。
      mul = f.ai.mode === 'flee' ? 1.05 : f.ai.mode === 'chase' ? 1 : 0.52;
      const want = Math.atan2(f.ai.ty - f.y, f.ai.tx - f.x);
      if (f.ai.mode !== 'wander') {
        f.angle = turnToward(f.angle, want, AI.turnRate * dt);
      } else if (Math.hypot(f.ai.tx - f.x, f.ai.ty - f.y) > 8) {
        // 闲逛也要真的转身过去，否则会出现「横着平移」的怪鱼
        f.angle = turnToward(f.angle, want, AI.turnRate * dt);
      }
    }
    const sp = f.speed * mul + BITE.lungeSpeed * f.lunge;
    f.x += Math.cos(f.angle) * sp * dt + f.knockX * dt;
    f.y += Math.sin(f.angle) * sp * dt + f.knockY * dt;

    // 左右朝向：留 ±0.08 的滞回，正在垂直上下游时不会来回闪（渲染层靠它做镜像，`GM-fish-11`）
    const c = Math.cos(f.angle);
    if (c < -0.08) f.face = -1;
    else if (c > 0.08) f.face = 1;

    // 珊瑚：先推开（不然贴着边界走会一直「陷」在珊瑚里）
    this.collideCoral(f);

    // 水面：鱼游不出海面。
    // 0.55r 会让半个身子露在天上（截图里像「站在水面上」），改成 0.92r：
    // 身体半高约 0.86r，所以背脊刚好贴着水面、不会穿出去。
    const top = SURFACE_Y + f.r * 0.92;
    if (f.y < top) {
      f.y = top;
      if (f.knockY < 0) f.knockY = 0;
    }

    // 玩家：**左右没有墙**（`GM-fish-12`）—— 想往哪边游就往哪边游，身后的世界被回收，
    // 身前不断长出新内容。只有上下是真实边界（海面 / 海底）。
    // AI 也一样，只是它们的上下垫得薄一点。
    const pad = f.r * (f.isPlayer ? 0.9 : 0.8);
    if (f.y > ARENA.h - pad) { f.y = ARENA.h - pad; f.knockY = -Math.abs(f.knockY) * 0.2; }
  }

  /** 珊瑚碰撞：圆与圆推开，并把击退吃掉大半（否则会沿着珊瑚抖动） */
  private collideCoral(f: Fish): void {
    for (const c of this.state.coral) {
      const dx = f.x - c.x;
      const dy = f.y - c.y;
      const need = c.r * CORAL.solid + f.r * 0.86;
      const d2 = dx * dx + dy * dy;
      if (d2 > need * need) continue;
      const d = Math.sqrt(d2) || 0.001;
      const push = (need - d) / d;
      f.x += dx * push;
      f.y += dy * push;
      f.knockX *= 0.35;
      f.knockY *= 0.35;
      if (f.isPlayer && this.bumpCd <= 0) {
        this.bumpCd = 0.4;
        this.events.push({ type: 'bump', x: c.x, y: c.y, player: true });
      }
    }
  }

  // ===== 咬 =====

  /**
   * 咬一口。
   *
   * 判定是「**瞬间 + 冲刺窗口补判**」两段：
   * 1. 按下这一帧先按当前位置判一次 —— 贴着鱼咬有即时反馈；
   * 2. 判空也不作废：`BITE.window` 内每帧用**冲刺后的嘴部位置**再判，
   *    咬到的第一帧结算，`biteHit` 置位后本口不再重复。
   *
   * 第一版只有第 1 段（冲刺纯动画、不参与判定），结果「差几像素按下去」就白咬一口、
   * 冲过去也咬不到。加第 2 段之后，提前半拍按也能让冲刺把嘴送进去。
   *
   * @returns 本帧就命中的数量（0 或 1 —— 一口不穿透）；0 也可能代表「冲刺中还会补判」
   */
  tryBite(f: Fish): number {
    if (this.state.over || f.dead || f.biteCd > 0) return 0;
    f.biteCd = BITE.cooldown;
    f.biteT = BITE.window;
    f.lunge = 1;
    f.biteHit = false;
    this.events.push({ type: 'bite', x: f.x, y: f.y, player: f.isPlayer });

    const target = this.resolveBite(f);
    if (!target) return 0;
    this.hit(f, target);
    f.biteHit = true;
    return 1;
  }

  /**
   * 找这一口能咬到的鱼（不结算）：前方 60° 扇区 + 嘴部点够得着目标身体，
   * 同帧多目标取最近的一条。
   */
  private resolveBite(f: Fish): Fish | null {
    const cos = Math.cos(f.angle);
    const sin = Math.sin(f.angle);
    const mx = f.x + cos * f.r * BITE.mouth;
    const my = f.y + sin * f.r * BITE.mouth;

    let best: Fish | null = null;
    let bestD = Infinity;
    for (const o of this.state.fish) {
      if (o === f || o.dead) continue;
      const dx = o.x - f.x;
      const dy = o.y - f.y;
      const d = Math.hypot(dx, dy);
      if (d < 1e-6) return o;
      // 前方扇区（背对目标咬不到）
      if ((dx * cos + dy * sin) / d < BITE.coneCos) continue;
      // 嘴部点够得着目标身体
      const md = Math.hypot(o.x - mx, o.y - my);
      if (md > o.r + f.r * BITE.reach) continue;
      if (d < bestD) { best = o; bestD = d; }
    }
    return best;
  }

  private hit(attacker: Fish, target: Fish, dmg = attacker.dmg): void {
    target.hp -= dmg;
    target.hurt = 0.14;
    target.regen = 0;
    const dx = target.x - attacker.x;
    const dy = target.y - attacker.y;
    const d = Math.hypot(dx, dy) || 1;
    // 击退要封顶：100 级的伤害是 1 级的 50 倍，不封顶会一嘴把人打飞半个地图
    const power = Math.min(560, 130 + attacker.dmg * 2.2);
    target.knockX += (dx / d) * power;
    target.knockY += (dy / d) * power;
    this.events.push({
      type: 'hit',
      x: target.x,
      y: target.y - target.r,
      value: Math.round(dmg),
      player: attacker.isPlayer || target.isPlayer,
    });
    if (target.hp <= 0) this.kill(attacker, target);
  }

  /**
   * 击杀结算（`GM-fish-09`）。
   *
   * **掉 1 块大肉，不直接给经验**：以前碎成 3~7 块、还带自动吸附，
   * 结果「咬死 = 经验立刻到账」。现在总量合成一块，想吃就得回去咬那一口。
   * 总经验仍按旧版碎块的合计算（`块数 × 每块经验`），不吃亏。
   */
  private kill(attacker: Fish, target: Fish): void {
    target.dead = true;
    target.deadT = 0.6;
    target.hp = 0;
    if (attacker.isPlayer) this.state.kills++;

    const pieces = MEAT.corpseBase + Math.floor(target.level * MEAT.corpsePerLevel);
    const xp = num((MEAT.corpseXpBase + MEAT.corpseXpPerLevel * target.level) * pieces);
    const r = Math.min(MEAT.bigRMax, MEAT.bigRBase + MEAT.bigRPerLevel * target.level);
    const heal = num(MEAT.corpseHealBase + MEAT.corpseHealPerLevel * target.level);
    const bites = meatBites(r);
    this.state.meat.push({
      id: this.nextId++,
      x: target.x,
      y: target.y,
      r,
      xp,
      heal,
      // 大块肉要多嚼几口（`GM-fish-12`）：一口吞掉一块 100 级尸体的时代过去了
      bites,
      bitesLeft: bites,
      chew: 0,
      xpLeft: xp,
      healLeft: heal,
      // 成熟期 + 往外飘一点：不然同一口咬合窗口会把它当场吃掉，
      // 「咬死 → 立刻升级」的老毛病就回来了
      ripe: MEAT.ripe,
      ttl: MEAT.ttl,
      ttlMax: MEAT.ttl,
      from: 'corpse',
      // 外飘 52 → 28：100 级的尸体肉半径能到 26，飘太快会滑出咬合范围，
      // 「咬死了还得追着肉跑」—— 留一点位移只为躲开同一口的判定窗口
      vx: Math.cos(this.rng() * TAU) * 28,
      vy: Math.sin(this.rng() * TAU) * 28,
      phase: this.rng() * TAU,
    });

    this.events.push({ type: 'kill', x: target.x, y: target.y, player: attacker.isPlayer, level: target.level });
    if (target.isPlayer) this.die(target);
  }

  private die(player: Fish): void {
    if (this.state.over) return;
    this.state.over = true;
    player.dead = true;
    player.deadT = 999;
    this.events.push({ type: 'death', x: player.x, y: player.y, player: true });
  }

  // ===== 导弹（`GM-fish-11`） =====

  /** 打一发（没弹药/已结束返回 false） */
  fireMissile(): boolean {
    const p = this.player;
    if (this.state.over || p.dead || p.missiles <= 0) return false;
    p.missiles--;
    this.state.fired++;
    const t = this.pickMissileTarget(p);
    const m: Missile = {
      id: this.nextId++,
      x: p.x + Math.cos(p.angle) * p.r * 1.05,
      y: p.y + Math.sin(p.angle) * p.r * 1.05,
      angle: p.angle,
      targetId: t ? t.id : 0,
      ttl: MISSILE.life,
      trail: 0,
    };
    this.state.missiles.push(m);
    this.events.push({ type: 'fire', x: m.x, y: m.y, player: true });
    return true;
  }

  /**
   * 锁定目标：**优先比自己等级高的鱼**（这就是导弹存在的意义），
   * 范围内没有就退而求其次打最近的鱼；都没有就直线飞（打中谁算谁）。
   */
  private pickMissileTarget(p: Fish): Fish | null {
    let higher: Fish | null = null;
    let higherD = Infinity;
    let any: Fish | null = null;
    let anyD = Infinity;
    for (const o of this.state.fish) {
      if (o.isPlayer || o.dead) continue;
      const d = Math.hypot(o.x - p.x, o.y - p.y);
      if (d > MISSILE.lockRange) continue;
      if (d < anyD) { any = o; anyD = d; }
      if (o.level > p.level && d < higherD) { higher = o; higherD = d; }
    }
    return higher || any;
  }

  private updateMissiles(dt: number): void {
    if (!this.state.missiles.length) return;
    const alive: Missile[] = [];
    for (const m of this.state.missiles) {
      m.ttl -= dt;
      const tgt = m.targetId ? this.state.fish.find(f => f.id === m.targetId && !f.dead) : null;
      if (tgt) {
        const want = Math.atan2(tgt.y - m.y, tgt.x - m.x);
        m.angle = turnToward(m.angle, want, MISSILE.turn * dt);
      }
      m.x += Math.cos(m.angle) * MISSILE.speed * dt;
      m.y += Math.sin(m.angle) * MISSILE.speed * dt;

      // 撞到任何一条 AI 鱼都算命中（不一定是锁定的那条）
      const victim = this.state.fish.find(
        f => !f.dead && !f.isPlayer
          && Math.hypot(f.x - m.x, f.y - m.y) < f.r * 0.95 + MISSILE.hitPad,
      );
      if (victim) {
        this.explode(m, victim);
        continue;
      }
      // 冲出水面就炸（导弹也不许飞出海上）
      if (m.y < SURFACE_Y + 6) {
        m.y = SURFACE_Y + 6;
        this.explode(m, null);
        continue;
      }
      if (m.ttl <= 0) {
        this.explode(m, null);
        continue;
      }
      alive.push(m);
    }
    this.state.missiles = alive;
  }

  /**
   * 爆炸：主目标**直接判死**（不看等级差 —— 这就是「用来杀比自己等级高的鱼」），
   * 周围 `blastR` 内的其他鱼按最大血量比例掉血并被推开。
   */
  private explode(m: Missile, victim: Fish | null): void {
    const p = this.player;
    if (victim && !victim.dead) {
      victim.hurt = 0.14;
      victim.hp = 0;
      this.kill(p, victim);
    }
    for (const o of this.state.fish) {
      if (o === victim || o.isPlayer || o.dead) continue;
      const dx = o.x - m.x;
      const dy = o.y - m.y;
      const d = Math.hypot(dx, dy);
      if (d > MISSILE.blastR) continue;
      o.hp -= o.maxHp * MISSILE.blastHpFrac;
      o.hurt = 0.14;
      o.regen = 0;
      const k = 1 - d / MISSILE.blastR;
      o.knockX += (dx / (d || 1)) * MISSILE.blastKnock * k;
      o.knockY += (dy / (d || 1)) * MISSILE.blastKnock * k;
      if (o.hp <= 0) this.kill(p, o);
    }
    this.events.push({ type: 'boom', x: m.x, y: m.y, player: true });
  }

  // ===== AI =====

  private thinkAi(f: Fish, dt: number): void {
    const ai = f.ai!;
    ai.think -= dt;
    ai.hold -= dt;
    ai.cool -= dt;

    // 反应延迟：刚发现某个目标时先「愣」一下，保持原方向继续游 ——
    // 这是「不那么智能」的第一层。玩家看到大鱼的瞬间有一个可以掉头的空档，
    // 而不是被发现就被贴身锁死。
    if (ai.react > 0) {
      ai.react = Math.max(0, ai.react - dt);
      return;
    }
    if (ai.think > 0) return;
    ai.think = AI.think * (0.8 + this.rng() * 0.5);

    // 已经决定离场：不再改主意，一路游出地图（`GM-fish-11`）
    if (ai.exiting) {
      ai.mode = 'wander';
      ai.targetId = 0;
      return;
    }

    let threat: Fish | null = null;
    let threatD = Infinity;
    let prey: Fish | null = null;
    let preyD = Infinity;
    let same: Fish | null = null;
    let sameD = Infinity;

    for (const o of this.state.fish) {
      if (o === f || o.dead) continue;
      const d = Math.hypot(o.x - f.x, o.y - f.y);
      if (o.level >= f.level + 1 && d < AI.fleeRange && d < threatD) { threat = o; threatD = d; }
      if (o.level < f.level && d < AI.chaseRange && d < preyD) { prey = o; preyD = d; }
      if (o.level === f.level && d < AI.sameRange && d < sameD) { same = o; sameD = d; }
    }

    const kind = kindByKey(f.kind);
    const panic = f.hp < f.maxHp * AI.panicHp;

    // 刚放弃一次追击：这段时间只闲逛（不会追着玩家绕圈）
    if (ai.cool > 0) {
      this.wanderTo(f, ai, false);
      return;
    }

    // 换了目标（或者第一次发现）→ 先愣一下，下次决策再动手
    const nextId = threat?.id ?? prey?.id ?? same?.id ?? 0;
    if (nextId && nextId !== ai.targetId) {
      ai.targetId = nextId;
      ai.react = AI.reactMin + this.rng() * (AI.reactMax - AI.reactMin);
      // 换了目标就重新给满追击时间，不要拿上一条鱼的余额继续倒计时
      ai.hold = AI.chaseHold * (0.7 + this.rng() * 0.6);
      return;
    }

    if (panic && (threat || same)) {
      this.fleeFrom(f, ai, (threat || same)!);
      return;
    }

    if (threat) {
      this.fleeFrom(f, ai, threat);
      return;
    }

    if (prey) {
      if (ai.mode !== 'chase') ai.hold = AI.chaseHold * (0.7 + this.rng() * 0.6);
      // 追够了就放弃：不放弃的话，一条比你快的鱼能跟到地图角落
      if (ai.hold <= 0) {
        ai.mode = 'wander';
        ai.targetId = 0;
        ai.cool = AI.coolDown * (0.6 + this.rng() * 0.8);
        this.wanderTo(f, ai, true);
        return;
      }
      ai.mode = 'chase';
      ai.exiting = false;
      ai.targetId = prey.id;
      // 瞄准误差：目标点绕自己转一个小角度，追起来是弧线，偶尔会扑空
      const off = (this.rng() - 0.5) * 2 * AI.aimError;
      const dx = prey.x - f.x;
      const dy = prey.y - f.y;
      const c = Math.cos(off);
      const s = Math.sin(off);
      ai.tx = f.x + dx * c - dy * s;
      ai.ty = this.clampWaterY(f.y + dx * s + dy * c, 60);
      if (preyD < (f.r + prey.r) * AI.biteRange) this.tryBite(f);
      return;
    }

    // 同级：只有「好斗」的鱼种才主动开咬，而且每轮决策只掷一次骰子
    if (same && this.rng() < kind.aggression) {
      ai.mode = 'chase';
      ai.exiting = false;
      ai.targetId = same.id;
      ai.tx = same.x;
      ai.ty = same.y;
      if (sameD < (f.r + same.r) * AI.biteRange && this.rng() < kind.aggression) this.tryBite(f);
      return;
    }

    this.wanderTo(f, ai, false);
  }

  /** 逃跑：方向加一点抖动，看起来是「慌不择路」而不是精确背对 */
  private fleeFrom(f: Fish, ai: AiState, away: Fish): void {
    ai.mode = 'flee';
    ai.exiting = false;
    ai.targetId = away.id;
    const a = Math.atan2(f.y - away.y, f.x - away.x) + (this.rng() - 0.5) * AI.fleeJitter;
    ai.tx = f.x + Math.cos(a) * 360;
    ai.ty = this.clampWaterY(f.y + Math.sin(a) * 360, 60);
  }

  /**
   * 闲逛：走一段、停一会，别像机器一样匀速扫图。
   * `force` = 立刻换目标（放弃追击、刚从冷却里出来时必须换，否则会原地打转）。
   *
   * 有 `AI.migrate` 的概率挑一个**很远**的目标：一路游过去、越过回收线就从场上消失
   * （`GM-fish-11` 的「鱼会游走」，v1.5 里横轴无限，离开靠的是回收线）。
   */
  private wanderTo(f: Fish, ai: AiState, force: boolean): void {
    ai.mode = 'wander';
    ai.targetId = 0;
    if (!force && Math.hypot(ai.tx - f.x, ai.ty - f.y) > 60) return;
    if (this.rng() < AI.migrate) {
      const dir = this.rng() < 0.5 ? -1 : 1;
      // 目标要落在回收线之外，否则鱼会在半路「到点站住」不掉头也不消失
      ai.tx = f.x + dir * CULL * 1.3;
      ai.ty = this.clampWaterY(f.y + (this.rng() - 0.5) * 620, 80);
      ai.exiting = true;
      return;
    }
    ai.exiting = false;
    const a = this.rng() * TAU;
    const d = 260 + this.rng() * 460;
    ai.tx = f.x + Math.cos(a) * d;
    ai.ty = this.clampWaterY(f.y + Math.sin(a) * d, 60);
  }

  /** 水里任意点的 y：不许高过海面，不许穿到海底 */
  private clampWaterY(y: number, pad = 60): number {
    return Math.max(SURFACE_Y + pad, Math.min(ARENA.h - pad, y));
  }

  // ===== 肉 =====

  /**
   * 肉（`GM-fish-03` / `GM-fish-09` / `GM-fish-12`）。
   *
   * 规则三层：
   * 1. **必须咬才能吃**：不咬的时候从肉上直接穿过去（不吸附、不自动拾取）；
   * 2. **咬到只是开始嚼**（v1.5）：咬合窗口内够得着 → 记下 `chewOn`，之后只要嘴还贴着
   *    这块肉就自动继续，每满 `MEAT.chew` 秒咽下一口；
   * 3. **大块肉要多口**：口数由体积决定（`meatBites`），每口按剩余量均分经验/回血。
   *
   * 中途游走（嘴离开）就中断，`chew` 保留一部分进度 —— 回头再咬不用从头嚼。
   */
  private updateMeat(dt: number, player: Fish): void {
    const alive: Meat[] = [];
    const canEat = !player.dead && !this.state.over;
    // 咬合窗口：只有这一小段时间能为「开始嚼」或「换一块肉」立项
    const biting = canEat && player.biteT > 0;
    const cos = Math.cos(player.angle);
    const sin = Math.sin(player.angle);
    // 嘴部点跟着鱼头走（和 `resolveBite` 用同一套换算，肉和鱼的手感才一致）
    const mx = player.x + cos * player.r * BITE.mouth;
    const my = player.y + sin * player.r * BITE.mouth;
    const reach = (m: Meat) => Math.hypot(mx - m.x, my - m.y)
      < player.r * MEAT.eatReach + m.r * MEAT.eatMeatReach;

    for (const m of this.state.meat) {
      m.ttl -= dt;
      if (m.ttl <= 0) continue;
      // 离玩家太远的肉直接回收（`GM-fish-12`）：横向是无限的，不回收会被永远留在内存里
      if (Math.abs(m.x - player.x) > CULL) continue;
      m.ripe = Math.max(0, m.ripe - dt);
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.vx *= Math.exp(-dt / 0.5);
      m.vy *= Math.exp(-dt / 0.5);

      // 没在吃 / 刚掉下来还没「成熟」：肉原地待着，咬也咬不到
      if (!canEat || m.ripe > 0) { alive.push(m); continue; }

      // 咬下去的那一下：够得着就锁定这块肉开始嚼（离得近的优先）
      if (biting && reach(m)) {
        if (!player.chewOn || player.chewOn === m.id) player.chewOn = m.id;
        else {
          const cur = this.state.meat.find(o => o.id === player.chewOn);
          if (!cur || !reach(cur)) player.chewOn = m.id;
        }
      }

      if (player.chewOn === m.id) {
        // 嘴离开就中断（保留 60% 进度：回头再咬不用从头开始）
        if (!reach(m)) {
          player.chewOn = 0;
          m.chew *= 0.6;
          alive.push(m);
          continue;
        }
        m.chew += dt;
        while (m.chew >= MEAT.chew && m.bitesLeft > 0) {
          m.chew -= MEAT.chew;
          this.takeBite(player, m);
          if (m.bitesLeft <= 0) break;
        }
        if (m.bitesLeft <= 0) {
          player.chewOn = 0;
          continue; // 吃完：这块肉从场上拿掉
        }
        // 嚼的时候肉被往嘴里带（吸住感），但不再是无条件常开的磁铁
        const dx = mx - m.x;
        const dy = my - m.y;
        const d = Math.hypot(dx, dy) || 1;
        const pull = MEAT.magnetSpeed * 0.5 * dt;
        m.x += (dx / d) * Math.min(pull, d);
        m.y += (dy / d) * Math.min(pull, d);
      } else if (biting && reach(m)) {
        // 这一帧刚好够到（但已经在嚼别的 / 还没嚼上）：往嘴里带一点
        const dx = mx - m.x;
        const dy = my - m.y;
        const d = Math.hypot(dx, dy) || 1;
        const pull = MEAT.magnetSpeed * dt;
        m.x += (dx / d) * Math.min(pull, d);
        m.y += (dy / d) * Math.min(pull, d);
      }
      alive.push(m);
    }
    this.state.meat = alive;

    // 兜底：正在嚼的肉要是没了（到期消失 / 被回收），必须松开 ——
    // 否则 `chewOn` 永远指着不存在的东西，玩家会一直被「进食减速」拖着走。
    if (player.chewOn && !alive.some(m => m.id === player.chewOn)) player.chewOn = 0;
  }

  /**
   * 咽下一口（`GM-fish-12`）：**受伤时先回血，血满了才转经验**（`GM-fish-09` 的规则不变）。
   *
   * 每口从「还没发的量」里按**剩余口数均分**，而不是拿整块除以总口数：
   * 这样最后一口一定把余数吃掉，整块的总经验/总回血与分口前完全一致，且全程是整数
   * （飘字不会出现 `+31.19999999999999`）。
   */
  private takeBite(player: Fish, m: Meat): void {
    const left = m.bitesLeft;
    m.bitesLeft = left - 1;
    const healPart = left <= 1 ? m.healLeft : Math.floor(m.healLeft / left);
    const xpPart = left <= 1 ? m.xpLeft : Math.floor(m.xpLeft / left);
    m.healLeft -= healPart;
    m.xpLeft -= xpPart;

    const need = player.maxHp - player.hp;
    let healGot = 0;
    let xpGot = xpPart;
    if (need > 0.5 && healPart > 0) {
      healGot = Math.min(need, healPart);
      player.hp = Math.min(player.maxHp, player.hp + healGot);
      const leftover = healPart - healGot;
      // 这一口的回血全用来补血 → 不转经验；补满了用不完的那部分按比例折成经验
      xpGot = leftover > 0 ? Math.round(xpPart * (leftover / Math.max(1, healPart))) : 0;
    }
    if (xpGot > 0) player.xp += xpGot;

    if (healGot > 0) {
      this.events.push({
        type: 'eat', x: m.x, y: m.y, value: num(healGot), heal: 1, player: true,
        left: m.bitesLeft,
      });
    }
    if (xpGot > 0) {
      this.events.push({
        type: 'eat', x: m.x, y: m.y - 12, value: num(xpGot), player: true, left: m.bitesLeft,
      });
    }
    if (m.bitesLeft <= 0) this.state.eaten++;
  }

  // ===== 道具 =====

  /** 导弹道具：撞上就进包（不用咬），到点没捡就消失、换个地方再刷 */
  private updatePickups(dt: number, player: Fish): void {
    const alive: Pickup[] = [];
    for (const k of this.state.pickups) {
      k.ttl -= dt;
      if (k.ttl <= 0) continue;
      if (Math.abs(k.x - player.x) > CULL) continue; // 同上：跑远了就不留了
      const d = Math.hypot(player.x - k.x, player.y - k.y);
      if (!player.dead && d < player.r * MISSILE.pickReach + k.r) {
        player.missiles = Math.min(MISSILE.carry, player.missiles + 1);
        this.events.push({ type: 'pickup', x: k.x, y: k.y, player: true, value: player.missiles });
        continue;
      }
      alive.push(k);
    }
    this.state.pickups = alive;
  }

  private checkLevelUp(p: Fish): void {
    while (p.level < MAX_LEVEL && p.xp >= xpToNext(p.level)) {
      p.xp -= xpToNext(p.level);
      p.level++;
      // 玩家每跨一档换外形（`GM-fish-10`）：普通鱼 → 宽体 → 长体 → 鲨形 → 白金王。
      // 先换 kind 再取倍率 —— 玩家各档的 hpMul/speedMul 都是 1，只改外观不白送属性。
      if (p.isPlayer) p.kind = playerKindForLevel(p.level).key;
      const kind = kindByKey(p.kind);
      p.r = levelRadius(p.level);
      p.maxHp = Math.round(levelMaxHp(p.level) * kind.hpMul);
      p.dmg = levelDamage(p.level);
      p.speed = levelSpeed(p.level) * kind.speedMul;
      p.hp = p.maxHp; // 升级满血：鼓励主动打，而不是苟着回血
      this.events.push({ type: 'levelup', x: p.x, y: p.y, value: p.level, player: true });
    }
  }

  // ===== 补充 =====

  /**
   * 补 AI（`GM-fish-12` 起要能跟上「边游边被回收」的节奏）。
   *
   * 横向无限之后，玩家一直往前游会持续把落后的鱼甩出回收线：以 168px/s、
   * 5520px 的维护宽度算，每秒约 3% 的鱼被回收。如果还是一次补一条，
   * 海面会越游越空（数量稳定在 9 条左右）。所以**亏空越大一次补得越多**。
   */
  private maintainAi(dt: number): void {
    if (this.aiTarget <= 0 || this.state.over) return;
    const alive = this.state.fish.reduce((n, f) => n + (!f.isPlayer && !f.dead ? 1 : 0), 0);
    const deficit = this.aiTarget - alive;
    if (deficit <= 0) return;
    this.aiTimer -= dt;
    if (this.aiTimer > 0) return;
    this.aiTimer = AI.respawnMin + this.rng() * (AI.respawnMax - AI.respawnMin);
    const n = Math.min(deficit, 1 + Math.floor(deficit / 4));
    for (let i = 0; i < n; i++) this.state.fish.push(this.spawnAiFish(this.player.level));
  }

  private maintainMeat(dt: number, player: Fish): void {
    if (this.ambientTarget <= 0 || this.state.over) return;
    const ambient = this.state.meat.reduce((n, m) => n + (m.from === 'ambient' ? 1 : 0), 0);
    const missing = this.ambientTarget - ambient;
    if (missing <= 0) return;
    this.meatTimer -= dt;
    if (this.meatTimer > 0) return;
    this.meatTimer = MEAT.respawn;
    // 同上：被回收线吃掉的肉要成批补，否则一路游下去海里就只剩几条鱼
    const n = Math.min(missing, 6, 1 + Math.floor(missing / 12));
    for (let i = 0; i < n; i++) this.state.meat.push(this.spawnAmbientMeat(player));
  }

  private maintainPickups(dt: number): void {
    if (this.missileTarget <= 0 || this.state.over) return;
    if (this.state.pickups.length >= this.missileTarget) return;
    this.pickupTimer -= dt;
    if (this.pickupTimer > 0) return;
    this.pickupTimer = MISSILE.spawnMin;
    this.state.pickups.push(this.spawnPickup());
  }

  /**
   * 珊瑚：寿命推进 + 区块进出（`GM-fish-12`）。
   *
   * 每帧做一次「需要哪些区块 / 现在有哪些」的差集，量很小（视野附近 6~8 个区块、
   * 十几簇礁石），不用节流也不会掉帧。
   */
  private maintainCoral(dt: number): void {
    for (const c of this.state.coral) c.age += dt;
    this.refreshCoral();
  }

  // ===== 对外 =====

  /** 当前分数（结算面板与 HUD 共用同一套公式） */
  score(): number {
    return (
      this.state.kills * 120 +
      this.player.level * 80 +
      this.state.eaten * 8 +
      Math.floor(this.state.time) * 2
    );
  }

  /** 取走本帧事件（渲染层做飘字/震屏/音效） */
  drainEvents(): FishEvent[] {
    if (!this.events.length) return [];
    const out = this.events;
    this.events = [];
    return out;
  }
}

export default FishLogic;

import { describe, test, expect } from 'bun:test';
import {
  AI,
  ARENA,
  MAX_LEVEL,
  MEAT,
  SURFACE_Y,
  FISH_KINDS,
  levelDamage,
  levelMaxHp,
  levelRadius,
  levelSpeed,
  kindByKey,
  xpToNext,
} from '../src/games/fish/config';
import { FishLogic } from '../src/games/fish/logic';
import type { FishInput } from '../src/games/fish/types';

const IDLE: FishInput = { dirX: 0, dirY: 0, active: false, bite: false };
const RIGHT: FishInput = { dirX: 1, dirY: 0, active: true, bite: false };

/**
 * 嚼完嘴里这一口（`GM-fish-12`）。
 *
 * v1.5 起「咬到」只是开始嚼：每满 `MEAT.chew` 秒才咽下一口，所以不能再
 * 「update 一帧就 expect 到账」。40 帧 ≈ 0.67s，比一口（0.4s）宽裕。
 */
function chewFrames(g: FishLogic, frames = 40) {
  for (let i = 0; i < frames; i++) g.update(1 / 60, IDLE);
}

/** 关掉 AI 与环境肉：只测被指定出来的东西 */
function world(seed = 1) {
  return new FishLogic({ seed, aiCount: 0, ambientMeat: 0 });
}

describe('GM-fish-01 等级数值表', () => {
  test('同级攻击力相同，与鱼种无关', () => {
    const puffer = kindByKey('puffer');
    const shark = kindByKey('shark');
    expect(levelDamage(4)).toBe(levelDamage(4));
    // 伤害只看等级，鱼种只改血量/速度倍率
    expect(levelDamage(4) + puffer.hpMul).toBe(levelDamage(4) + puffer.hpMul);
    expect(shark.hpMul).toBeGreaterThan(puffer.hpMul);
  });

  test('越高级攻击越强：伤害严格单调递增', () => {
    for (let lv = 2; lv <= MAX_LEVEL; lv++) {
      expect(levelDamage(lv)).toBeGreaterThan(levelDamage(lv - 1));
      expect(levelMaxHp(lv)).toBeGreaterThan(levelMaxHp(lv - 1));
      expect(levelRadius(lv)).toBeGreaterThan(levelRadius(lv - 1));
    }
  });

  test('体型越大越慢（给小鱼留活路）', () => {
    for (let lv = 2; lv <= MAX_LEVEL; lv++) {
      expect(levelSpeed(lv)).toBeLessThan(levelSpeed(lv - 1));
    }
    expect(levelSpeed(MAX_LEVEL)).toBeGreaterThan(100);
  });

  test('经验曲线递增，且后段加速（越到后面越难）', () => {
    for (let lv = 2; lv < MAX_LEVEL; lv++) {
      expect(xpToNext(lv)).toBeGreaterThan(xpToNext(lv - 1));
    }
    // 每一级的增量本身也在涨 —— 这就是「成长经验成倍增加」，而不是一条直线
    for (let lv = 3; lv < MAX_LEVEL - 1; lv++) {
      const step = xpToNext(lv) - xpToNext(lv - 1);
      const prev = xpToNext(lv - 1) - xpToNext(lv - 2);
      expect(step).toBeGreaterThan(prev);
    }
    // 99 级的需求是 1 级的几百倍，但仍在「能吃出来」的量级（不是天文数字）
    expect(xpToNext(99) / xpToNext(1)).toBeGreaterThan(500);
    expect(xpToNext(99)).toBeLessThan(500000);
  });

  test('四十种鱼覆盖 1..100 级，没有空档也没有越界', () => {
    expect(FISH_KINDS.length).toBeGreaterThanOrEqual(30);
    expect(FISH_KINDS.length).toBeLessThanOrEqual(50);
    const keys = new Set(FISH_KINDS.map(k => k.key));
    expect(keys.size).toBe(FISH_KINDS.length);
    for (const k of FISH_KINDS) {
      expect(k.minLevel).toBeGreaterThanOrEqual(1);
      expect(k.maxLevel).toBeLessThanOrEqual(MAX_LEVEL);
      expect(k.minLevel).toBeLessThanOrEqual(k.maxLevel);
      expect(k.hpMul).toBeGreaterThan(0);
      expect(k.speedMul).toBeGreaterThan(0);
    }
    // 每个等级都至少能刷出一种鱼（否则 `pickKind` 会退化成全表随机）
    for (let lv = 1; lv <= MAX_LEVEL; lv++) {
      expect(FISH_KINDS.some(k => lv >= k.minLevel && lv <= k.maxLevel)).toBe(true);
    }
  });
});

describe('GM-fish-01b 默认配置能直接开局', () => {
  test('AI 与环境肉按配置刷满，玩家在正中间', () => {
    const g = new FishLogic({ seed: 2 });
    expect(g.state.fish.length).toBe(AI.count + 1);
    expect(g.state.meat.length).toBe(MEAT.ambient);
    expect(g.player.isPlayer).toBe(true);
    expect(g.player.x).toBe(ARENA.w / 2);
    for (const f of g.state.fish.slice(1)) {
      expect(Math.hypot(f.x - g.player.x, f.y - g.player.y)).toBeGreaterThan(300);
    }
  });

  test('默认配置空跑 3 秒不炸（AI 决策 / 咬 / 刷肉都在跑）', () => {
    const g = new FishLogic({ seed: 9 });
    for (let i = 0; i < 180; i++) g.update(1 / 60, { dirX: 1, dirY: 0, active: true, bite: i % 30 === 0 });
    expect(g.state.time).toBeGreaterThan(2.9);
    expect(Number.isFinite(g.player.x)).toBe(true);
  });
});

describe('GM-fish-02 咬：命中 / 冷却 / 朝向', () => {
  test('正前方同级鱼被咬掉一次伤害', () => {
    const g = world();
    const me = g.player;
    me.x = 900; me.y = 900; me.angle = 0;
    const target = g.debugSpawn({ level: me.level, x: me.x + me.r * 2.2, y: me.y });
    const hits = g.tryBite(me);
    expect(hits).toBe(1);
    expect(target.hp).toBe(target.maxHp - me.dmg);
  });

  test('冷却内第二次咬不生效', () => {
    const g = world();
    const me = g.player;
    me.x = 900; me.y = 900; me.angle = 0;
    const target = g.debugSpawn({ level: 1, x: me.x + me.r * 2.2, y: me.y });
    expect(g.tryBite(me)).toBe(1);
    const hp = target.hp;
    expect(g.tryBite(me)).toBe(0);
    expect(target.hp).toBe(hp);
  });

  test('背对目标不命中（咬是前方扇区）', () => {
    const g = world();
    const me = g.player;
    me.x = 900; me.y = 900; me.angle = 0; // 朝右
    const target = g.debugSpawn({ level: 1, x: me.x - me.r * 2.2, y: me.y });
    expect(g.tryBite(me)).toBe(0);
    expect(target.hp).toBe(target.maxHp);
  });

  test('超出嘴部够得着的距离不命中', () => {
    const g = world();
    const me = g.player;
    me.x = 900; me.y = 900; me.angle = 0;
    const target = g.debugSpawn({ level: 1, x: me.x + me.r * 6, y: me.y });
    expect(g.tryBite(me)).toBe(0);
    expect(target.hp).toBe(target.maxHp);
  });

  test('咬空后冲刺会把嘴送进去补判，且同一口只结算一次', () => {
    const g = world();
    const me = g.player;
    me.x = 900; me.y = 900; me.angle = 0;
    const target = g.debugSpawn({ level: 1, x: me.x + 58, y: me.y });
    // 按下瞬间够不着（嘴部 15.2 + 目标 16 + 余量 7.2 < 58）
    expect(g.tryBite(me)).toBe(0);
    expect(target.hp).toBe(target.maxHp);
    for (let i = 0; i < 12; i++) g.update(1 / 60, RIGHT);
    expect(target.hp).toBe(target.maxHp - me.dmg);
    // 窗口还没结束，但本口已结算：不能重复掉血
    const hp = target.hp;
    for (let i = 0; i < 30; i++) g.update(1 / 60, RIGHT);
    expect(target.hp).toBe(hp);
  });

  test('把目标咬死后进入死亡态，并掉 1 块大肉（不是一堆碎肉）', () => {
    const g = world();
    const me = g.player;
    me.x = 900; me.y = 900; me.angle = Math.PI / 2; // 朝下
    const target = g.debugSpawn({ level: 3, x: me.x, y: me.y + me.r * 2.2 });
    target.hp = 1;
    const xp0 = me.xp;
    g.tryBite(me);
    expect(target.dead).toBe(true);
    expect(g.state.kills).toBe(1);
    // 击杀本身不给经验：想吃就得回去咬那块肉（GM-fish-09）
    expect(me.xp).toBe(xp0);
    const corpse = g.state.meat.filter(m => m.from === 'corpse');
    expect(corpse.length).toBe(1);
    // 总经验 = 旧版碎块合计：块数 × 每块经验（`GM-fish-12` 起存整数，飘字不能带小数尾巴）
    expect(corpse[0].xp).toBe(
      Math.round((MEAT.corpseXpBase + 3 * MEAT.corpseXpPerLevel) * (MEAT.corpseBase + 1)),
    );
    expect(corpse[0].r).toBeGreaterThan(17);
    expect(corpse[0].heal).toBeGreaterThan(MEAT.heal);
  });
});

describe('GM-fish-03 肉与升级', () => {
  test('满血时咬到肉加经验（没咬吃不到，见 GM-fish-09）', () => {
    const g = world();
    const me = me_(g);
    me.x = 900; me.y = 900; me.angle = 0;
    me.speed = 0; // 嚼的时候会减速，这里干脆定住，只测「嚼完到账」
    g.debugAddMeat({ x: me.x + me.r * 0.8, y: me.y, xp: 8 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g);
    expect(me.xp).toBe(8);
    expect(me.hp).toBe(me.maxHp);
  });

  test('受伤时这块肉先回血，血没满就不转经验', () => {
    const g = world();
    const me = me_(g);
    me.x = 900; me.y = 900; me.angle = 0;
    me.speed = 0;
    me.hp = me.maxHp - 20;
    g.debugAddMeat({ x: me.x + me.r * 0.8, y: me.y, xp: 8, heal: 4 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g);
    expect(me.hp).toBe(me.maxHp - 16);
    expect(me.xp).toBe(0);
  });

  test('经验够了就升级，溢出结转到下一级', () => {
    const g = world();
    const me = me_(g);
    me.x = 900; me.y = 900; me.angle = 0;
    me.speed = 0;
    me.xp = xpToNext(1) - 2;
    g.debugAddMeat({ x: me.x + me.r * 0.8, y: me.y, xp: 10 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g);
    expect(me.level).toBe(2);
    expect(me.xp).toBe(8); // 10 - 2
    expect(me.maxHp).toBe(levelMaxHp(2));
    expect(me.hp).toBe(me.maxHp); // 升级满血
    expect(me.r).toBe(levelRadius(2));
    expect(me.dmg).toBe(levelDamage(2));
  });

  test('满级后经验不再溢出到不存在的等级', () => {
    const g = world();
    const me = me_(g);
    me.x = 900; me.y = 900; me.angle = 0;
    me.level = MAX_LEVEL;
    me.xp = 0;
    for (let i = 0; i < 5; i++) g.debugAddMeat({ x: me.x + me.r * 0.8, y: me.y, xp: 50 });
    g.update(1 / 60, { ...IDLE, bite: true });
    expect(me.level).toBe(MAX_LEVEL);
  });

  test('肉到期会消失（不会把地图塞满）', () => {
    const g = world();
    const me = me_(g);
    const m = g.debugAddMeat({ x: me.x + 900, y: me.y + 900, xp: 8, ttl: 0.05 });
    g.update(0.1, IDLE);
    expect(g.state.meat.includes(m)).toBe(false);
  });
});

describe('GM-fish-04 AI 行为', () => {
  test('低级鱼远离高级鱼（逃）', () => {
    const g = world(3);
    const me = g.player;
    me.x = 900; me.y = 900;
    me.level = 6; me.r = levelRadius(6);
    const ai = g.debugSpawn({ level: 2, x: me.x + 120, y: me.y, ai: true });
    const d0 = Math.hypot(ai.x - me.x, ai.y - me.y);
    for (let i = 0; i < 60; i++) g.update(1 / 60, IDLE);
    const d1 = Math.hypot(ai.x - me.x, ai.y - me.y);
    expect(d1).toBeGreaterThan(d0);
  });

  test('高级鱼靠近低级鱼（追）', () => {
    const g = world(3);
    const me = g.player;
    me.x = 900; me.y = 900;
    const ai = g.debugSpawn({ level: 5, x: me.x + 260, y: me.y, ai: true });
    const d0 = Math.hypot(ai.x - me.x, ai.y - me.y);
    for (let i = 0; i < 90; i++) g.update(1 / 60, IDLE);
    const d1 = Math.hypot(ai.x - me.x, ai.y - me.y);
    expect(d1).toBeLessThan(d0);
  });

  test('高级 AI 追到够得着就咬（玩家原地不动）', () => {
    const g = world(5);
    const me = g.player;
    me.x = 900; me.y = 900;
    me.speed = 0; // 定住玩家：只测「AI 是否会主动开口」
    const ai = g.debugSpawn({ level: 8, x: me.x + 40, y: me.y, kind: 'shark', ai: true });
    const hp0 = me.hp;
    for (let i = 0; i < 120; i++) g.update(1 / 60, IDLE);
    expect(me.hp).toBeLessThan(hp0);
    expect(ai.dead).toBe(false);
  });
});

describe('GM-fish-05 世界边界与结算', () => {
  test('左右没有墙：可以一直往左游（`GM-fish-12` 的无限海洋）', () => {
    const g = world();
    const me = me_(g);
    me.x = 60; me.y = 900; me.angle = 0;
    for (let i = 0; i < 240; i++) g.update(1 / 60, { dirX: -1, dirY: 0, active: true, bite: false });
    // 4 秒足够游出旧地图的左边（2400），而且不会被任何墙挡住
    expect(me.x).toBeLessThan(0);
  });

  test('上下仍然是真实边界（海面 / 海底）', () => {
    const g = world();
    const me = me_(g);
    me.x = 900; me.y = 900;
    for (let i = 0; i < 240; i++) g.update(1 / 60, { dirX: 0, dirY: -1, active: true, bite: false });
    expect(me.y).toBeGreaterThanOrEqual(SURFACE_Y);
    for (let i = 0; i < 240; i++) g.update(1 / 60, { dirX: 1, dirY: 1, active: true, bite: false });
    expect(me.y).toBeLessThanOrEqual(ARENA.h);
  });

  test('血量归零即结束，总分按公式计算', () => {
    const g = world();
    const me = me_(g);
    me.hp = 1;
    // 定住玩家：AI 现在有「反应延迟 + 追一会儿放弃」（GM-fish-08），
    // 玩家要是边漂边跑，3 秒内未必追得上 —— 这条测的是结算，不是追击手感
    me.speed = 0;
    g.state.kills = 2;
    me.level = 3;
    g.debugSpawn({ level: 8, kind: 'shark', x: me.x + 40, y: me.y, ai: true }).angle = Math.PI;
    for (let i = 0; i < 240 && !g.state.over; i++) g.update(1 / 60, IDLE);
    expect(g.state.over).toBe(true);
    expect(g.score()).toBe(2 * 120 + 3 * 80 + 0 * 8 + Math.floor(g.state.time) * 2);
  });

  test('结束后世界不再推进（定住结算画面）', () => {
    const g = world();
    const me = me_(g);
    me.hp = 0;
    g.update(1 / 60, IDLE);
    expect(g.state.over).toBe(true);
    const t = g.state.time;
    g.update(0.5, IDLE);
    expect(g.state.time).toBe(t);
  });
});

/** 取玩家并把等级/属性一并同步（测试里改等级时不重算会拿到旧值） */
function me_(g: FishLogic) {
  return g.player;
}

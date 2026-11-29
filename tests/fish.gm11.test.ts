/**
 * `GM-fish-11`：导弹 / 大地图 + 海面 / AI 游出地图 / 珊瑚障碍 / 准备态 / 皮肤。
 *
 * 这一轮的改动全都碰「世界的边界」，最怕的是**边界写错却没人发现**：
 * 鱼跑到水面以上、AI 永远游不出地图、导弹打死同级鱼、皮肤白送属性……
 * 每一条都用断言钉住。
 */
import { describe, test, expect } from 'bun:test';
import {
  ARENA,
  CORAL,
  CULL,
  MISSILE,
  SURFACE_Y,
  kindByKey,
  levelRadius,
} from '../src/games/fish/config';
import { FishLogic } from '../src/games/fish/logic';
import { SKINS, playerKindWithSkin, skinByKey, skinState, unlockProgress } from '../src/games/fish/skins';
import { defaultCareer, mergeRun } from '../src/games/fish/career';
import type { FishInput } from '../src/games/fish/types';

const IDLE: FishInput = { dirX: 0, dirY: 0, active: false, bite: false };

function world(seed = 1) {
  return new FishLogic({ seed, aiCount: 0, ambientMeat: 0, missilePickups: 0 });
}

describe('GM-fish-11 地图放大 + 海面', () => {
  test('地图至少是上一版的 2.5 倍', () => {
    expect(ARENA.w * ARENA.h).toBeGreaterThan(2800 * 1800 * 2.5);
  });

  test('海面在顶部一小段，上面是天空、下面是海水', () => {
    expect(SURFACE_Y).toBeGreaterThan(0);
    // 天空占 1/5 左右：太多会喧宾夺主，太少则「贴着水面」看不出来
    expect(SURFACE_Y / ARENA.h).toBeGreaterThan(0.12);
    expect(SURFACE_Y / ARENA.h).toBeLessThan(0.35);
  });

  test('玩家游不出海面（背脊最多贴着水面）', () => {
    const g = world();
    const p = g.player;
    p.x = 1200; p.y = SURFACE_Y + 60;
    for (let i = 0; i < 180; i++) {
      g.update(1 / 60, { dirX: 0, dirY: -1, active: true, bite: false });
    }
    expect(p.y).toBeGreaterThanOrEqual(SURFACE_Y);
    // 也不许被挤到海底之外
    expect(p.y).toBeLessThanOrEqual(ARENA.h);
  });

  test('AI 同样游不出海面', () => {
    const g = world();
    const ai = g.debugSpawn({ level: 3, x: 1200, y: SURFACE_Y + 200, ai: true });
    ai.angle = -Math.PI / 2; // 直冲水面
    ai.ai!.think = 999; // 冻结决策，别让它改主意
    for (let i = 0; i < 120; i++) g.update(1 / 60, IDLE);
    expect(ai.y).toBeGreaterThanOrEqual(SURFACE_Y);
  });

  test('开局所有鱼都在水里', () => {
    const g = new FishLogic({ seed: 6 });
    for (const f of g.state.fish) expect(f.y).toBeGreaterThan(SURFACE_Y);
  });
});

describe('GM-fish-11/12 AI 会游走消失', () => {
  test('AI 越过旧地图的右边缘不被软墙拦住', () => {
    const g = world();
    const p = g.player;
    // 把玩家挪到旧地图右边缘附近：v1.5 起横轴没有墙，但回收线在 `CULL` 之外，
    // 鱼要是离玩家太远会先被回收 —— 这条测的是「有没有墙」，不是「回不回收」。
    p.x = ARENA.w - 300; p.y = 1200;
    const ai = g.debugSpawn({ level: 2, x: ARENA.w - 20, y: 1200, ai: true });
    ai.ai!.think = 999;
    ai.ai!.tx = ARENA.w + 900;
    ai.ai!.ty = 1200;
    ai.angle = 0;
    for (let i = 0; i < 60; i++) g.update(1 / 60, IDLE);
    expect(ai.x).toBeGreaterThan(ARENA.w);
  });

  test('游得够远就被回收（不是无限挂在场上）', () => {
    const g = world();
    const p = g.player;
    const f = g.debugSpawn({ level: 1, x: p.x - CULL - 20, y: 1200, ai: true });
    g.update(1 / 60, IDLE);
    expect(g.state.fish.includes(f)).toBe(false);
    // 玩家永远不会被回收
    expect(g.state.fish.includes(g.player)).toBe(true);
  });

  test('回收之后会补一条新的，总数不掉下去', () => {
    const g = new FishLogic({ seed: 8, aiCount: 3, ambientMeat: 0, missilePickups: 0 });
    // 强行把一条丢到回收线之外，让它下一帧被回收
    g.state.fish[1].x = g.player.x - CULL - 50;
    g.update(1 / 60, IDLE);
    const alive = () => g.state.fish.filter(f => !f.isPlayer && !f.dead).length;
    expect(alive()).toBe(2);
    // 补刷是带计时的（0.9~1.7s），跑够时间必然补齐
    for (let i = 0; i < 400; i++) g.update(1 / 60, IDLE);
    expect(alive()).toBe(3);
  });
});

describe('GM-fish-11/12 珊瑚障碍', () => {
  test('珊瑚按区块长在活动范围里，不会铺满整个世界', () => {
    const g = world(3);
    expect(g.state.coral.length).toBeGreaterThan(0);
    for (const c of g.state.coral) {
      // 每簇都归属一个区块，x 落在自己的区块内
      expect(c.x).toBeGreaterThanOrEqual(c.chunk * CORAL.chunk);
      expect(c.x).toBeLessThan((c.chunk + 1) * CORAL.chunk);
      expect(c.y).toBeGreaterThan(SURFACE_Y);
      expect(c.y).toBeLessThan(ARENA.h);
      expect(c.r).toBeGreaterThanOrEqual(CORAL.rMin);
      // 只保留玩家附近那一圈区块，远处的已经回收
      expect(Math.abs(c.x - g.player.x)).toBeLessThan(CULL + CORAL.chunk * 2);
    }
  });

  test('玩家会被珊瑚挡住（推出去，不是穿过去）', () => {
    const g = world(3);
    const c = g.state.coral[0];
    const p = g.player;
    p.x = c.x;
    p.y = c.y;
    g.update(1 / 60, IDLE);
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    expect(d).toBeGreaterThan(c.r * CORAL.solid);
  });

  test('往一边游远了，原来的礁石消失、换成新海域的', () => {
    const g = world(3);
    const before = new Set(g.state.coral.map(c => c.chunk));
    g.player.x += 12000; // 十来个区块之外
    g.update(1 / 60, IDLE);
    const after = new Set(g.state.coral.map(c => c.chunk));
    for (const ci of before) expect(after.has(ci)).toBe(false);
    expect(g.state.coral.length).toBeGreaterThan(0);
  });

  test('游回去还是同一片海（区块随机只由种子与下标决定）', () => {
    const g = world(3);
    const sig = () => g.state.coral
      .map(c => `${c.chunk}:${c.x.toFixed(2)}:${c.y.toFixed(2)}`)
      .sort()
      .join('|');
    const s0 = sig();
    const x0 = g.player.x;
    g.player.x = x0 + 20000;
    g.update(1 / 60, IDLE);
    g.player.x = x0;
    g.update(1 / 60, IDLE);
    expect(sig()).toBe(s0);
  });
});

describe('GM-fish-11 导弹道具', () => {
  test('撞上就进包，最多带 3 发', () => {
    const g = world();
    const p = g.player;
    p.x = 1200; p.y = 1400;
    for (let i = 0; i < 5; i++) g.debugAddPickup(p.x, p.y);
    g.update(1 / 60, IDLE);
    expect(p.missiles).toBe(MISSILE.carry);
    expect(g.state.pickups.length).toBe(0);
  });

  test('没弹药打不出去', () => {
    const g = world();
    expect(g.fireMissile()).toBe(false);
    expect(g.state.missiles.length).toBe(0);
  });

  test('导弹能打死比自己等级高的鱼，并算玩家击杀', () => {
    const g = world();
    const p = g.player;
    p.x = 1200; p.y = 1400; p.angle = 0;
    const big = g.debugSpawn({ level: 12, x: p.x + 620, y: p.y });
    expect(big.level).toBeGreaterThan(p.level);
    p.missiles = 1;
    expect(g.fireMissile()).toBe(true);
    expect(g.state.missiles.length).toBe(1);
    for (let i = 0; i < 240 && !big.dead; i++) g.update(1 / 60, IDLE);
    expect(big.dead).toBe(true);
    expect(g.state.kills).toBe(1);
    expect(g.state.fired).toBe(1);
    // 和咬死一样掉一块大肉：想吃还得游回去咬
    expect(g.state.meat.some(m => m.from === 'corpse')).toBe(true);
  });

  test('等级差再大也一发带走（这就是它存在的意义）', () => {
    const g = world();
    const p = g.player;
    p.x = 1200; p.y = 1400; p.angle = 0;
    const king = g.debugSpawn({ level: 100, x: p.x + 500, y: p.y });
    p.missiles = 1;
    g.fireMissile();
    for (let i = 0; i < 240 && !king.dead; i++) g.update(1 / 60, IDLE);
    expect(king.dead).toBe(true);
  });

  test('优先锁定比自己等级高的鱼（近的小鱼不抢）', () => {
    const g = world();
    const p = g.player;
    p.x = 1200; p.y = 1400; p.angle = 0;
    const small = g.debugSpawn({ level: 1, x: p.x + 200, y: p.y });
    const big = g.debugSpawn({ level: 40, x: p.x + 900, y: p.y });
    p.missiles = 1;
    g.fireMissile();
    expect(g.state.missiles[0].targetId).toBe(big.id);
    expect(g.state.missiles[0].targetId).not.toBe(small.id);
  });

  test('飞满寿命会自爆，不会永远挂在场上', () => {
    const g = world();
    const p = g.player;
    p.x = 1200; p.y = 1400; p.angle = 0;
    p.missiles = 1;
    g.fireMissile();
    for (let i = 0; i < Math.ceil((MISSILE.life + 0.3) * 60); i++) g.update(1 / 60, IDLE);
    expect(g.state.missiles.length).toBe(0);
  });

  test('道具会刷在玩家附近，也能在没人捡的时候消失', () => {
    const g = new FishLogic({ seed: 11, aiCount: 0, ambientMeat: 0 });
    const p = g.player;
    for (const k of g.state.pickups) {
      const d = Math.hypot(k.x - p.x, k.y - p.y);
      expect(d).toBeGreaterThan(MISSILE.spawnMinD - 200);
      expect(d).toBeLessThan(MISSILE.spawnMaxD + 200);
    }
    // 把玩家钉在原地、不碰道具，跑够 TTL 之后场上应该换了一批
    p.speed = 0;
    const before = g.state.pickups.map(k => k.id);
    // TTL 到期 → 场上清空 → 补刷计时（9s）到点才会换一批，所以要把这三段都跑完
    const frames = Math.ceil((MISSILE.ttl + MISSILE.spawnMin + 2) * 60);
    for (let i = 0; i < frames; i++) g.update(1 / 60, IDLE);
    const after = g.state.pickups.map(k => k.id);
    expect(after.some(id => !before.includes(id))).toBe(true);
  });
});

describe('GM-fish-11 准备态（先点开始再对战）', () => {
  test('准备态不计时、玩家不动也不掉血，但鱼在游', () => {
    const g = new FishLogic({ seed: 4, aiCount: 6, ambientMeat: 4, missilePickups: 0 });
    const p = g.player;
    const hp0 = p.hp;
    const x0 = p.x;
    const y0 = p.y;
    const t0 = g.state.time;
    const pos = new Map(g.state.fish.filter(f => !f.isPlayer).map(f => [f.id, { x: f.x, y: f.y }]));
    for (let i = 0; i < 180; i++) {
      g.update(1 / 60, { dirX: 1, dirY: 0, active: true, bite: true, ready: true });
    }
    expect(g.state.time).toBe(t0);
    expect(p.hp).toBe(hp0);
    expect(Math.hypot(p.x - x0, p.y - y0)).toBeLessThan(1);
    const moved = g.state.fish.some(f => {
      if (f.isPlayer) return false;
      const o = pos.get(f.id);
      return !!o && Math.hypot(f.x - o.x, f.y - o.y) > 8;
    });
    expect(moved).toBe(true);
  });
});

describe('GM-fish-11 皮肤', () => {
  const zero = { kills: 0, bestLevel: 1, bestScore: 0 };

  test('至少两套免费皮肤，无条件可领', () => {
    const free = SKINS.filter(s => s.unlock.kind === 'free');
    expect(free.length).toBeGreaterThanOrEqual(2);
    for (const s of free) {
      expect(skinState(s, zero, [])).toBe('ready'); // 没领过 = 可以领
      expect(unlockProgress(s, zero)).toBe(1);
      expect(skinState(s, zero, [s.key])).toBe('owned');
    }
  });

  test('有条件没达成的拿不到，达成后变「可领取」', () => {
    const killsSkin = SKINS.find(s => s.unlock.kind === 'kills')!;
    const n = (killsSkin.unlock as { n: number }).n;
    expect(skinState(killsSkin, { kills: n - 1, bestLevel: 1, bestScore: 0 }, [])).toBe('locked');
    expect(skinState(killsSkin, { kills: n, bestLevel: 1, bestScore: 0 }, [])).toBe('ready');
    // 领取之后就是已拥有，数值再掉也不会变回锁定
    expect(skinState(killsSkin, zero, [killsSkin.key])).toBe('owned');
  });

  test('皮肤只改配色，不改外形与倍率（换皮不能白送属性）', () => {
    const base = kindByKey('player5');
    const skin = skinByKey('coral');
    const out = playerKindWithSkin(base, skin);
    expect(out.body).toBe(skin.palette!.body);
    expect(out.belly).toBe(skin.palette!.belly);
    expect(out.shape).toBe(base.shape);
    expect(out.hpMul).toBe(base.hpMul);
    expect(out.speedMul).toBe(base.speedMul);
    expect(out.key).toBe(base.key);
    // 经典皮肤不覆盖：保留 8 段「琥珀 → 白金」的配色
    expect(playerKindWithSkin(base, skinByKey('classic'))).toBe(base);
  });

  test('未知 key 退回经典皮肤，不会崩', () => {
    expect(skinByKey('nope').key).toBe(SKINS[0].key);
    expect(skinByKey(null).key).toBe(SKINS[0].key);
  });
});

describe('GM-fish-11 生涯战绩', () => {
  test('击杀累加、等级与分数取纪录', () => {
    let c = defaultCareer();
    c = mergeRun(c, { kills: 3, level: 5, score: 900 });
    c = mergeRun(c, { kills: 2, level: 4, score: 400 });
    expect(c.kills).toBe(5);
    expect(c.bestLevel).toBe(5);
    expect(c.bestScore).toBe(900);
    expect(c.runs).toBe(2);
    // 开局就送经典皮肤，否则玩家一进来「没有皮肤可穿」
    expect(c.claimed.length).toBeGreaterThanOrEqual(1);
  });

  test('玩家的体型只由等级决定，和皮肤无关', () => {
    for (const s of SKINS) {
      const k = playerKindWithSkin(kindByKey('player'), s);
      expect(levelRadius(1)).toBe(16);
      expect(k.shape).toBe(kindByKey('player').shape);
    }
  });
});

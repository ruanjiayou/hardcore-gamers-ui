/**
 * `GM-fish-12`：无限横移 / 吃肉分口 / 数字取整。
 *
 * 这一轮的三条需求都容易「看起来对、玩起来错」：
 * - 横向无限之后如果只放开了墙、没做流式回收，游两分钟内存里会堆几千条鱼；
 * - 只做回收不做补充，海面会越游越空；
 * - 分口吃肉如果把经验均分写错，就会出现「吃完整块反而少拿经验」或者
 *   `+31.19999999999999` 这种飘字。
 *
 * 所以每条都用断言钉死，另外单独验「事件里的数值一定是整数」。
 */
import { describe, test, expect } from 'bun:test';
import { ARENA, CULL, MEAT, SURFACE_Y, meatBites } from '../src/games/fish/config';
import { FishLogic } from '../src/games/fish/logic';
import type { FishInput } from '../src/games/fish/types';

const IDLE: FishInput = { dirX: 0, dirY: 0, active: false, bite: false };
const RIGHT: FishInput = { dirX: 1, dirY: 0, active: true, bite: false };
const LEFT: FishInput = { dirX: -1, dirY: 0, active: true, bite: false };

function world(seed = 1) {
  return new FishLogic({ seed, aiCount: 0, ambientMeat: 0, missilePickups: 0 });
}

/** 把玩家定住（嚼肉会减速，测试里干脆不动，免得「自己游出咬合范围」） */
function freeze(g: FishLogic) {
  g.player.speed = 0;
}

/** 嚼 40 帧 ≈ 0.67s，比一口（`MEAT.chew` 0.4s）宽裕 */
function chewFrames(g: FishLogic, frames = 40) {
  for (let i = 0; i < frames; i++) g.update(1 / 60, IDLE);
}

/** 往一个方向一直游 `sec` 秒 */
function swim(g: FishLogic, sec: number, dir: FishInput = RIGHT) {
  const frames = Math.ceil(sec * 60);
  for (let i = 0; i < frames; i++) g.update(1 / 60, dir);
}

describe('GM-fish-12 无限横移', () => {
  test('一直往右游不会被墙挡住（旧版 2400 就到头了）', () => {
    const g = world(4);
    const p = g.player;
    p.angle = 0;
    const x0 = p.x;
    swim(g, 30);
    // 30 秒 × 168px/s ≈ 5000，远超半个旧地图
    expect(p.x - x0).toBeGreaterThan(4200);
  });

  test('往左边也一样（不是单向的）', () => {
    const g = world(4);
    const p = g.player;
    p.angle = Math.PI;
    const x0 = p.x;
    swim(g, 20, LEFT);
    expect(x0 - p.x).toBeGreaterThan(2800);
  });

  test('往一边游，身后那批鱼会消失，前面不断有新鱼', () => {
    const g = new FishLogic({ seed: 21, aiCount: 8, ambientMeat: 20, missilePickups: 0 });
    const p = g.player;
    // 别在测回收的路上被吃掉
    p.maxHp = 1e9;
    p.hp = 1e9;
    p.angle = 0;
    const x0 = p.x;
    const oldIds = new Set(g.state.fish.filter(f => !f.isPlayer).map(f => f.id));

    swim(g, 45);

    expect(p.x).toBeGreaterThan(x0 + 5000);
    // 「另一边慢慢消失」：开局那批基本上全被回收线吃掉了
    const oldAlive = g.state.fish.filter(f => !f.isPlayer && oldIds.has(f.id)).length;
    expect(oldAlive).toBeLessThanOrEqual(1);
    // 而补充跟得上：不是一路游成空海
    expect(g.state.fish.filter(f => !f.isPlayer && !f.dead).length).toBeGreaterThanOrEqual(6);
    expect(g.state.meat.filter(m => m.from === 'ambient').length).toBeGreaterThanOrEqual(12);
  });

  test('同时维护的内容始终是一个活动窗口（不会越游越多）', () => {
    const g = new FishLogic({ seed: 22, aiCount: 6, ambientMeat: 12, missilePickups: 0 });
    const p = g.player;
    p.maxHp = 1e9;
    p.hp = 1e9;
    p.angle = 0;
    swim(g, 60);
    // 所有实体都在回收半径内 —— 世界不会因为「无限」而无限膨胀
    for (const f of g.state.fish) expect(Math.abs(f.x - p.x)).toBeLessThan(CULL + 1);
    for (const m of g.state.meat) expect(Math.abs(m.x - p.x)).toBeLessThan(CULL + 1);
    for (const k of g.state.pickups) expect(Math.abs(k.x - p.x)).toBeLessThan(CULL + 1);
    // 条数仍然钉在目标附近，不会一局下来涨到几百
    expect(g.state.fish.length).toBeLessThanOrEqual(6 + 1 + 2);
  });

  test('上下仍然是真实边界（海面 / 海底不变）', () => {
    const g = world(4);
    const p = g.player;
    p.x = 100; p.y = 900;
    for (let i = 0; i < 180; i++) g.update(1 / 60, { dirX: -1, dirY: -1, active: true, bite: false });
    expect(p.x).toBeLessThan(100);
    expect(p.y).toBeGreaterThanOrEqual(SURFACE_Y);
    expect(p.y).toBeLessThanOrEqual(ARENA.h);
  });
});

describe('GM-fish-12 吃肉分口', () => {
  test('小肉一口，大肉多口，越大约多且封顶', () => {
    expect(meatBites(11)).toBe(1); // 环境小肉
    const small = meatBites(MEAT.bigRBase + 1.8);
    const big = meatBites(MEAT.bigRMax);
    expect(small).toBeGreaterThan(1);
    expect(big).toBeGreaterThan(small);
    expect(big).toBeLessThanOrEqual(MEAT.bitesMax);
    // 单调：半径越大不会反而要更少的口
    let prev = 0;
    for (let r = 10; r <= MEAT.bigRMax + 4; r += 0.5) {
      const n = meatBites(r);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(MEAT.bitesMax);
      expect(n).toBeGreaterThanOrEqual(prev - 1); // 允许四舍五入的 ±1 抖动
      prev = n;
    }
  });

  test('咬一口吃不完整块：要嚼够时间才咽下一口', () => {
    const g = world(5);
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    freeze(g);
    const m = g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 60, r: 22 });
    expect(m.bites).toBeGreaterThanOrEqual(3);

    // 咬下去的这一帧：只是「开始嚼」，一口都没咽
    g.update(1 / 60, { ...IDLE, bite: true });
    expect(m.bitesLeft).toBe(m.bites);
    expect(g.state.meat.includes(m)).toBe(true);

    // 不到一口的时间（0.4s）还是没咽下去
    for (let i = 0; i < 10; i++) g.update(1 / 60, IDLE); // 0.17s
    expect(m.bitesLeft).toBe(m.bites);

    // 过了 0.4s 才少一口
    chewFrames(g, 20);
    expect(m.bitesLeft).toBe(m.bites - 1);
    expect(g.state.meat.includes(m)).toBe(true);
    expect(p.xp).toBeLessThan(60);
  });

  test('每口经验加起来正好是整块（不会吃不满 / 也不会白给）', () => {
    const g = world(6);
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    freeze(g);
    const m = g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 97, r: 26 });
    // 升级会把经验扣掉换等级，所以直接数「飘字发了多少经验」更准
    let got = 0;
    const tick = (input: FishInput) => {
      g.update(1 / 60, input);
      for (const e of g.drainEvents()) {
        if (e.type === 'eat' && !e.heal) got += e.value ?? 0;
      }
    };
    tick({ ...IDLE, bite: true });
    // 4 口 × 0.4s = 1.6s，跑 3 秒足够（多跑的时间不会再生经验）
    for (let i = 0; i < 180; i++) tick(IDLE);
    expect(g.state.meat.includes(m)).toBe(false);
    expect(got).toBe(97);
  });

  test('全部咽下才算「吃掉一块」，中途算嚼着', () => {
    const g = world(6);
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    freeze(g);
    const m = g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 40, r: 22 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g, 30);
    expect(m.bitesLeft).toBeGreaterThan(0);
    expect(g.state.eaten).toBe(0);
    chewFrames(g, 240);
    expect(g.state.eaten).toBe(1);
  });

  test('嘴离开就中断，回来接着嚼（不会被迫从头开始）', () => {
    const g = world(7);
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    freeze(g);
    const m = g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 80, r: 24 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g, 12); // 嚼了 0.2s，还没到一口
    expect(m.chew).toBeGreaterThan(0);
    expect(m.chew).toBeLessThan(MEAT.chew);

    // 游走：嘴离开，嚼的动作断开，进度留一部分
    const chewBefore = m.chew;
    p.x += 900;
    g.update(1 / 60, IDLE);
    expect(p.chewOn).toBe(0);
    expect(m.chew).toBeLessThan(chewBefore);
    expect(m.chew).toBeGreaterThan(0);
    expect(m.bitesLeft).toBe(m.bites); // 一口都还没咽

    // 回来再咬：不用从零开始
    p.x = m.x - p.r * 0.8;
    p.angle = 0;
    p.biteCd = 0;
    g.update(1 / 60, { ...IDLE, bite: true });
    expect(p.chewOn).toBe(m.id);
  });

  test('小吃一口就走：环境肉的节奏没被拖慢', () => {
    const g = world(8);
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    freeze(g);
    const m = g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 10, r: 11 });
    expect(m.bites).toBe(1);
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g, 26); // ≈ 0.45s
    expect(g.state.meat.includes(m)).toBe(false);
    expect(p.xp).toBe(10);
  });
});

describe('GM-fish-12 数字不留浮点尾巴', () => {
  test('肉的经验与回血在创建时就是整数', () => {
    const g = world(9);
    const p = g.player;
    p.x = 900; p.y = 900;
    // 尸体肉的经验公式带 3.6 的倍率，最容易长出小数
    const t = g.debugSpawn({ level: 7, x: p.x + 30, y: p.y });
    t.hp = 1;
    p.angle = 0;
    g.tryBite(p);
    const corpse = g.state.meat.find(m => m.from === 'corpse')!;
    expect(corpse).toBeTruthy();
    expect(Number.isInteger(corpse.xp)).toBe(true);
    expect(Number.isInteger(corpse.heal)).toBe(true);
    expect(Number.isInteger(corpse.xpLeft)).toBe(true);
    expect(Number.isInteger(corpse.healLeft)).toBe(true);
    expect(Number.isInteger(corpse.bites)).toBe(true);
  });

  test('一局跑下来，所有事件的数值都是整数', () => {
    const g = new FishLogic({ seed: 31, aiCount: 6, ambientMeat: 10 });
    const p = g.player;
    p.maxHp = 1e9;
    p.hp = 1e9;
    p.angle = 0;
    let checked = 0;
    for (let i = 0; i < 60 * 20; i++) {
      g.update(1 / 60, { ...RIGHT, bite: i % 20 === 0 });
      for (const e of g.drainEvents()) {
        if (e.value === undefined) continue;
        checked++;
        expect(Number.isInteger(e.value)).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

/**
 * `GM-fish-09`：第二轮试玩反馈的回归测试。
 *
 * 七条反馈里能落成断言的都在这里：
 * - 冲刺更快、**只有玩家能冲**、冲完有快速冷却；
 * - 攻击的猛扑距离更远；
 * - **必须咬才能吃肉**，不咬从肉上路过也吃不到；
 * - 受伤时吃肉优先回血，血满了才转经验；
 * - 击杀只掉 **1 块大肉**，不直接给经验。
 */
import { describe, test, expect } from 'bun:test';
import { BITE, MEAT, levelSpeed } from '../src/games/fish/config';
import { FishLogic } from '../src/games/fish/logic';
import type { FishInput } from '../src/games/fish/types';

const IDLE: FishInput = { dirX: 0, dirY: 0, active: false, bite: false };
const GO: FishInput = { dirX: 1, dirY: 0, active: true, bite: false };
const GO_BOOST: FishInput = { ...GO, boost: true };

function world(seed = 1) {
  return new FishLogic({ seed, aiCount: 0, ambientMeat: 0 });
}

/** 嚼完这一口（`GM-fish-12`：咬到只是开始嚼，每口要 `MEAT.chew` 秒） */
function chewFrames(g: FishLogic, frames = 40) {
  for (let i = 0; i < frames; i++) g.update(1 / 60, IDLE);
}

describe('GM-fish-09 冲刺：更快 / 只有玩家 / 快速冷却', () => {
  test('冲刺速度倍率明显更高（≥2 倍巡航）', () => {
    const g = world(7);
    const p = g.player;
    p.angle = 0;
    const x0 = p.x;
    for (let i = 0; i < 30; i++) g.update(1 / 60, GO_BOOST);
    // 半秒（还没烧干）的位移 > 巡航速度 × 0.5 × 2
    expect(p.x - x0).toBeGreaterThan(levelSpeed(1) * 0.5 * 2);
  });

  test('AI 完全不会加速（没有 boost 代码路径）', () => {
    const g = world(3);
    const me = g.player;
    me.x = 900; me.y = 900;
    const ai = g.debugSpawn({ level: 6, x: me.x + 300, y: me.y, ai: true });
    const x0 = ai.x;
    const y0 = ai.y;
    for (let i = 0; i < 60; i++) g.update(1 / 60, GO_BOOST);
    expect(ai.boosting).toBe(false);
    expect(ai.boost).toBe(1);
    expect(ai.boostCd).toBe(0);
    // 一秒的位移不超过「逃跑倍率 1.05」的上限
    expect(Math.hypot(ai.x - x0, ai.y - y0)).toBeLessThanOrEqual(ai.speed * 1.1);
  });

  test('冷却很短（1~2 秒），期间点不着火', () => {
    const g = world(7);
    const p = g.player;
    while (p.boost > 0) g.update(1 / 60, GO_BOOST);
    expect(p.boostCd).toBeGreaterThanOrEqual(1);
    expect(p.boostCd).toBeLessThanOrEqual(2);
    g.update(0.2, GO_BOOST);
    expect(p.boosting).toBe(false);
    for (let i = 0; i < 120 && p.boostCd > 0; i++) g.update(1 / 60, GO);
    expect(p.boost).toBe(1);
    g.update(1 / 60, GO_BOOST);
    expect(p.boosting).toBe(true);
  });
});

describe('GM-fish-09 猛扑距离', () => {
  test('咬一口会向前扑出一段（`GM-fish-10` 收回到 30px 左右，不穿模）', () => {
    const g = world(7);
    const p = g.player;
    p.angle = 0;
    p.speed = 0; // 只量猛扑本身，不混入巡航
    const x0 = p.x;
    g.tryBite(p);
    for (let i = 0; i < 24; i++) g.update(1 / 60, IDLE);
    // 太小就像没扑（旧版 19px），太大则追尾时「穿过」目标
    expect(p.x - x0).toBeGreaterThan(24);
    expect(p.x - x0).toBeLessThan(40);
    // 扑的距离大致是 lungeSpeed × lungeTime 的一半（速度线性衰减）
    expect(p.x - x0).toBeLessThan(BITE.lungeSpeed * BITE.lungeTime);
  });
});

describe('GM-fish-09 必须咬才能吃肉', () => {
  test('不咬，从肉上直接穿过去（不吸附、不加经验）', () => {
    const g = world();
    const p = g.player;
    p.angle = 0;
    const m = g.debugAddMeat({ x: p.x + 20, y: p.y, xp: 8 });
    for (let i = 0; i < 40; i++) g.update(1 / 60, GO);
    expect(p.xp).toBe(0);
    expect(g.state.eaten).toBe(0);
    expect(g.state.meat.includes(m)).toBe(true);
  });

  test('咬到才吃得到，肉消失并加经验', () => {
    const g = world();
    const p = g.player;
    p.angle = 0;
    const m = g.debugAddMeat({ x: p.x + 20, y: p.y, xp: 8 });
    p.speed = 0;
    g.update(1 / 60, { ...GO, bite: true });
    chewFrames(g);
    expect(p.xp).toBe(8);
    expect(g.state.eaten).toBe(1);
    expect(g.state.meat.includes(m)).toBe(false);
  });
});

describe('GM-fish-09 吃肉优先级', () => {
  test('受伤时先回血，血没满就不涨经验', () => {
    const g = world();
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    p.speed = 0;
    p.hp = p.maxHp - 20;
    g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 8, heal: 4 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g);
    expect(p.hp).toBe(p.maxHp - 16);
    expect(p.xp).toBe(0);
  });

  test('血补满后，同块肉剩下的营养才折成经验', () => {
    const g = world();
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    p.speed = 0;
    p.hp = p.maxHp - 2;
    g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 8, heal: 4 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g);
    expect(p.hp).toBe(p.maxHp);
    // 4 点回血里用了 2 点补血，剩下 2 点折成一半经验
    expect(p.xp).toBe(4);
  });

  test('满血时全部转成经验（不吃亏）', () => {
    const g = world();
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = 0;
    p.speed = 0;
    g.debugAddMeat({ x: p.x + p.r * 0.8, y: p.y, xp: 12, heal: 4 });
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g);
    expect(p.xp).toBe(12);
    expect(p.hp).toBe(p.maxHp);
  });
});

describe('GM-fish-09 击杀掉大肉块', () => {
  function killOne(level = 3) {
    const g = world();
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = Math.PI / 2;
    const t = g.debugSpawn({ level, x: p.x, y: p.y + p.r * 2.2 });
    t.hp = 1;
    const xp0 = p.xp;
    g.tryBite(p);
    return { g, p, t, xp0 };
  }

  test('击杀本身不给经验，只留一块肉在地上', () => {
    const { g, p, t, xp0 } = killOne(3);
    expect(t.dead).toBe(true);
    expect(p.xp).toBe(xp0);
    const corpse = g.state.meat.filter(m => m.from === 'corpse');
    expect(corpse.length).toBe(1);
  });

  test('大肉块比环境肉大、回血更多，经验是旧版碎块的合计', () => {
    const { g } = killOne(3);
    const big = g.state.meat.find(m => m.from === 'corpse')!;
    expect(big.r).toBeGreaterThan(17);
    expect(big.heal).toBeGreaterThan(MEAT.heal);
    // `GM-fish-12` 起存的是取整后的整数（飘字印出来不能带小数尾巴）
    expect(big.xp).toBe(
      Math.round((MEAT.corpseXpBase + 3 * MEAT.corpseXpPerLevel) * (MEAT.corpseBase + 1)),
    );
  });

  test('击杀掉出来的肉不会在同一口里被吃掉（有成熟期）', () => {
    const g = world();
    const p = g.player;
    p.x = 900; p.y = 900; p.angle = Math.PI / 2;
    const t = g.debugSpawn({ level: 3, x: p.x, y: p.y + p.r * 2.2 });
    t.hp = 1;
    const xp0 = p.xp;
    g.tryBite(p); // 这一口咬死它
    const corpse = g.state.meat.filter(m => m.from === 'corpse')[0];
    expect(corpse).toBeTruthy();
    expect(corpse.ripe).toBeGreaterThan(0);
    // 咬合窗口还没结束，但它是「刚掉下来的」，吃不到
    for (let i = 0; i < 3; i++) g.update(1 / 60, { ...IDLE, bite: true });
    expect(p.xp).toBe(xp0);
    expect(g.state.meat.includes(corpse)).toBe(true);

    // 肉成熟后再回来咬一口，嚼完才真的吃到
    for (let i = 0; i < 40; i++) g.update(1 / 60, IDLE);
    p.x = corpse.x;
    p.y = corpse.y - p.r * 0.8;
    p.angle = Math.PI / 2;
    p.speed = 0;
    p.biteCd = 0;
    g.update(1 / 60, { ...IDLE, bite: true });
    chewFrames(g);
    expect(p.xp).toBeGreaterThan(xp0);
  });

  test('等级越高，肉块越大、经验越多', () => {
    const lo = killOne(2).g.state.meat.find(m => m.from === 'corpse')!;
    const hi = killOne(7).g.state.meat.find(m => m.from === 'corpse')!;
    expect(hi.r).toBeGreaterThan(lo.r);
    expect(hi.xp).toBeGreaterThan(lo.xp);
    expect(hi.r).toBeLessThanOrEqual(MEAT.bigRMax);
  });
});

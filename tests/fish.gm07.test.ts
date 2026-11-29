/**
 * `GM-fish-07`（加速）与 `GM-fish-08`（AI 降智）的回归测试。
 *
 * 这两块都属于「手感」——没有精确到像素的正确性，但有明确的行为约定：
 * 按住必须真的更快、能量必须真的会空、鱼必须真的会愣一下和放弃追击。
 */
import { describe, test, expect } from 'bun:test';
import { AI, ARENA, BOOST, PLAYER_IDLE_MUL, levelSpeed } from '../src/games/fish/config';
import { FishLogic } from '../src/games/fish/logic';
import type { FishInput } from '../src/games/fish/types';

const IDLE: FishInput = { dirX: 0, dirY: 0, active: false, bite: false };
const GO: FishInput = { dirX: 1, dirY: 0, active: true, bite: false };
const GO_BOOST: FishInput = { ...GO, boost: true };

function world(seed = 1) {
  return new FishLogic({ seed, aiCount: 0, ambientMeat: 0 });
}

/** 从静止开始朝右游 1 秒，返回位移 */
function runRight(boost: boolean): { d: number; g: FishLogic } {
  const g = world(7);
  const p = g.player;
  p.angle = 0;
  const x0 = p.x;
  const y0 = p.y;
  for (let i = 0; i < 60; i++) {
    g.update(1 / 60, boost ? GO_BOOST : GO);
  }
  return { d: Math.hypot(p.x - x0, p.y - y0), g };
}

describe('GM-fish-07 冲刺', () => {
  test('按住冲刺明显更快（至少 1.5 倍）', () => {
    const a = runRight(false);
    const b = runRight(true);
    expect(b.d).toBeGreaterThan(a.d * 1.5);
  });

  test('冲刺消耗能量，松手回充', () => {
    const g = world(7);
    for (let i = 0; i < 30; i++) g.update(1 / 60, GO_BOOST);
    const low = g.player.boost;
    expect(low).toBeLessThan(1);
    expect(low).toBeGreaterThan(0.5); // 0.42/s，半秒只掉两成
    for (let i = 0; i < 60; i++) g.update(1 / 60, GO);
    expect(g.player.boost).toBeGreaterThan(low);
  });

  test('能量烧干就熄火，进入短冷却；冷却结束又能立刻冲', () => {
    const g = world(7);
    const p = g.player;
    // 烧到见底
    for (let i = 0; i < 400 && p.boost > 0; i++) g.update(1 / 60, GO_BOOST);
    expect(p.boost).toBe(0);
    expect(p.boosting).toBe(false);
    // 烧干瞬间进入冷却（GM-fish-09）
    expect(p.boostCd).toBeGreaterThan(0);
    expect(p.boostCd).toBeLessThanOrEqual(BOOST.cooldown);
    // 冷却里按住不放也点不着
    g.update(1 / 60, GO_BOOST);
    expect(p.boosting).toBe(false);
    // 冷却是「快速」的：1~2 秒，而且转好时能量已经回满
    const frames = Math.ceil(BOOST.cooldown * 60) + 2;
    for (let i = 0; i < frames; i++) g.update(1 / 60, GO);
    expect(p.boostCd).toBe(0);
    expect(p.boost).toBe(1);
    g.update(1 / 60, GO_BOOST);
    expect(p.boosting).toBe(true);
  });

  test('冲刺影响速度但不改等级数值（不会白白变强）', () => {
    const g = world(7);
    const p = g.player;
    const speed0 = p.speed;
    const dmg0 = p.dmg;
    for (let i = 0; i < 60; i++) g.update(1 / 60, GO_BOOST);
    expect(p.speed).toBe(speed0);
    expect(p.dmg).toBe(dmg0);
  });

  test('不操作时仍然往前漂（不是踩刹车）', () => {
    const g = world(7);
    const p = g.player;
    p.angle = 0;
    const x0 = p.x;
    for (let i = 0; i < 60; i++) g.update(1 / 60, IDLE);
    const moved = p.x - x0;
    expect(moved).toBeGreaterThan(levelSpeed(1) * PLAYER_IDLE_MUL * 0.9);
  });
});

describe('GM-fish-08 AI 降智', () => {
  test('画面密度别太挤（地图放大后按「每百万单位²」算）', () => {
    // `GM-fish-11` 把地图放到 4800×3000，条数当然跟着涨 —— 判断「挤不挤」要看密度。
    // 2800×1800 时代的 9 条 ≈ 1.79 条/百万单位²；现在钉在 0.9~1.8，屏幕上比上一版略疏。
    const density = AI.count / ((ARENA.w * ARENA.h) / 1e6);
    expect(density).toBeGreaterThan(0.9);
    expect(density).toBeLessThan(1.8);
  });

  test('发现猎物先愣一下，不会当帧就扑上来', () => {
    const g = world(3);
    const me = g.player;
    me.x = 900;
    me.y = 900;
    const shark = g.debugSpawn({ level: 5, x: me.x + 240, y: me.y, ai: true });
    g.update(1 / 60, IDLE);
    // 第一帧：认出了目标，但还在反应延迟里，mode 仍是闲逛
    expect(shark.ai!.targetId).toBe(me.id);
    expect(shark.ai!.react).toBeGreaterThan(0);
    expect(shark.ai!.mode).toBe('wander');
    // 延迟过去之后才真的开始追
    for (let i = 0; i < 60; i++) g.update(1 / 60, IDLE);
    expect(shark.ai!.mode).toBe('chase');
  });

  test('追不到就放弃，进入冷却闲逛（不会绕着玩家转到天荒地老）', () => {
    const g = world(3);
    const me = g.player;
    me.x = 900;
    me.y = 900;
    const shark = g.debugSpawn({ level: 5, x: me.x + 240, y: me.y, ai: true });
    for (let i = 0; i < 90; i++) g.update(1 / 60, IDLE);
    expect(shark.ai!.mode).toBe('chase');
    // 把剩余追击时间清零，模拟「追了很久没咬到」
    shark.ai!.hold = 0.001;
    let gaveUp = false;
    for (let i = 0; i < 90; i++) {
      g.update(1 / 60, IDLE);
      if (shark.ai!.mode !== 'chase') {
        gaveUp = true;
        break;
      }
    }
    expect(gaveUp).toBe(true);
    expect(shark.ai!.cool).toBeGreaterThan(0);
  });

  test('感知范围比第一版收窄（不会隔着半个地图就锁定）', () => {
    expect(AI.fleeRange).toBeLessThan(420);
    expect(AI.chaseRange).toBeLessThan(520);
    expect(AI.think).toBeGreaterThan(0.3);
    expect(AI.turnRate).toBeLessThan(6.5);
  });
});

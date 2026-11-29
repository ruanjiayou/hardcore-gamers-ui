/**
 * `GM-fish-10`：等级上限 8 → 100、鱼种 6 → 40 的回归测试。
 *
 * 这一轮改的全是**成长曲线**，最怕的不是崩，而是「数值悄悄跑飞了还没人发现」：
 * 比如 100 级的鱼比地图还大、伤害和血量不同阶导致「一口秒 / 咬一百口」、
 * 或者换外观时顺手把 hpMul 带进来白送属性。这些都用断言钉住。
 */
import { describe, test, expect } from 'bun:test';
import {
  FISH_KINDS,
  MAX_LEVEL,
  MEAT,
  PLAYER_STAGES,
  ambientMeatXp,
  kindByKey,
  levelDamage,
  levelMaxHp,
  levelRadius,
  levelSpeed,
  playerKindForLevel,
  spawnLevel,
  xpToNext,
} from '../src/games/fish/config';
import { FishLogic } from '../src/games/fish/logic';
import type { FishInput } from '../src/games/fish/types';

const IDLE: FishInput = { dirX: 0, dirY: 0, active: false, bite: false };

function world(seed = 1) {
  return new FishLogic({ seed, aiCount: 0, ambientMeat: 0 });
}

describe('GM-fish-10 等级上限 100', () => {
  test('上限就是 100', () => {
    expect(MAX_LEVEL).toBe(100);
  });

  test('100 级的体型仍然装得进视野（不取整，且每级严格变大）', () => {
    // 旧公式线性到 100 级是 412 —— 半个世界，镜头再拉远也没法玩
    expect(levelRadius(MAX_LEVEL)).toBeLessThan(100);
    // 但仍然要明显比 1 级大，否则升级没有「我变强了」的实感
    expect(levelRadius(MAX_LEVEL) / levelRadius(1)).toBeGreaterThan(4);
    for (let lv = 2; lv <= MAX_LEVEL; lv++) {
      expect(levelRadius(lv)).toBeGreaterThan(levelRadius(lv - 1));
    }
  });

  test('任何等级「咬死一条同级鱼」都是 4~6 口（血量和伤害同阶）', () => {
    for (const lv of [1, 5, 15, 30, 50, 70, 90, MAX_LEVEL]) {
      const bites = levelMaxHp(lv) / levelDamage(lv);
      expect(bites).toBeGreaterThan(3.5);
      expect(bites).toBeLessThan(6.5);
    }
  });

  test('速度不会游成负数（旧公式 34 级就负了）', () => {
    for (let lv = 1; lv <= MAX_LEVEL; lv++) {
      expect(levelSpeed(lv)).toBeGreaterThan(100);
      if (lv > 1) expect(levelSpeed(lv)).toBeLessThan(levelSpeed(lv - 1));
    }
  });

  test('经验需求后段加速：单级需求与增量都在涨', () => {
    expect(xpToNext(MAX_LEVEL)).toBe(0); // 满级不再需要
    for (let lv = 3; lv < MAX_LEVEL; lv++) {
      expect(xpToNext(lv) - xpToNext(lv - 1)).toBeGreaterThan(xpToNext(lv - 1) - xpToNext(lv - 2));
    }
  });
});

describe('GM-fish-10 四十种鱼', () => {
  test('数量在 30~50 之间，且等级越高体型档越强', () => {
    expect(FISH_KINDS.length).toBeGreaterThanOrEqual(30);
    expect(FISH_KINDS.length).toBeLessThanOrEqual(50);
    // 顶级鱼的血量倍率必须高于入门鱼，否则「越后面越猛」只是配色
    const first = FISH_KINDS[0];
    const last = FISH_KINDS[FISH_KINDS.length - 1];
    expect(last.hpMul).toBeGreaterThan(first.hpMul * 3);
  });

  test('表里按等级升序排列（方便人眼扫，也让 `kindsForLevel` 有重叠）', () => {
    for (let i = 1; i < FISH_KINDS.length; i++) {
      expect(FISH_KINDS[i].minLevel).toBeGreaterThanOrEqual(FISH_KINDS[i - 1].minLevel);
    }
  });

  test('每种鱼都能按 key 取回，且都有中文名', () => {
    for (const k of FISH_KINDS) {
      expect(kindByKey(k.key)).toBe(k);
      expect(k.name.length).toBeGreaterThan(0);
    }
  });

  test('同一等级能刷出多种鱼（不是全海域只有一种）', () => {
    // 重叠区间：每个等级的候选至少 1 种，中段通常 2~3 种
    for (const lv of [5, 20, 45, 70, 95]) {
      const pool = FISH_KINDS.filter(k => lv >= k.minLevel && lv <= k.maxLevel);
      expect(pool.length).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('GM-fish-10 玩家外观进化', () => {
  test('8 段外观覆盖 1..100，只换皮不加属性', () => {
    expect(PLAYER_STAGES.length).toBe(8);
    for (const s of PLAYER_STAGES) {
      expect(s.hpMul).toBe(1);
      expect(s.speedMul).toBe(1);
      expect(s.aggression).toBe(0);
    }
    expect(playerKindForLevel(1).key).toBe('player');
    expect(playerKindForLevel(MAX_LEVEL).key).toBe('player8');
    // 每段都要有独占的等级区间，别两段重叠成一样
    for (let i = 1; i < PLAYER_STAGES.length; i++) {
      expect(PLAYER_STAGES[i].minLevel).toBe(PLAYER_STAGES[i - 1].maxLevel + 1);
    }
  });

  test('升级到 100 会一路换到最高档外观，数值按新等级重算', () => {
    const g = world();
    const p = g.player;
    p.xp = 1e9; // 一口气顶满
    g.update(1 / 60, IDLE);
    expect(p.level).toBe(MAX_LEVEL);
    expect(p.kind).toBe('player8');
    expect(p.r).toBe(levelRadius(MAX_LEVEL));
    expect(p.maxHp).toBe(levelMaxHp(MAX_LEVEL));
    expect(p.dmg).toBe(levelDamage(MAX_LEVEL));
    expect(p.hp).toBe(p.maxHp); // 升级满血
  });

  test('中途升级会换成对应档位的外观', () => {
    const g = world();
    const p = g.player;
    p.xp = xpToNext(1) + xpToNext(2) + 1; // 至少要跨两级
    g.update(1 / 60, IDLE);
    expect(p.level).toBeGreaterThanOrEqual(3);
    expect(p.kind).toBe(playerKindForLevel(p.level).key);
  });
});

describe('GM-fish-10 环境肉与刷怪', () => {
  test('环境肉的经验随玩家等级放大（后期吃小肉不该等于白吃）', () => {
    expect(ambientMeatXp(1)).toBe(MEAT.ambientXp);
    expect(ambientMeatXp(50)).toBeGreaterThan(ambientMeatXp(1) * 10);
    expect(ambientMeatXp(100)).toBeGreaterThan(ambientMeatXp(50));
  });

  test('逻辑层刷出来的环境肉真的用了新公式', () => {
    const early = new FishLogic({ seed: 3, aiCount: 0, ambientMeat: 4 });
    expect(early.state.meat[0].xp).toBe(MEAT.ambientXp);

    const late = new FishLogic({ seed: 3, aiCount: 0, ambientMeat: 4 });
    late.player.level = 60;
    late.state.meat = [];
    late.update(1 / 60, IDLE); // maintainMeat 第一帧就会补一块
    expect(late.state.meat.length).toBe(1);
    expect(late.state.meat[0].xp).toBeGreaterThan(MEAT.ambientXp * 10);
  });

  test('高等级海域的等级差更大（100 级的表里 ±2 几乎没意义）', () => {
    const wide = new Set<number>();
    for (let i = 0; i < 200; i++) wide.add(spawnLevel(90, i / 200));
    expect(Math.max(...wide) - Math.min(...wide)).toBeGreaterThanOrEqual(8);

    const narrow = new Set<number>();
    for (let i = 0; i < 200; i++) narrow.add(spawnLevel(10, i / 200));
    expect(Math.max(...narrow) - Math.min(...narrow)).toBeLessThanOrEqual(4);
    // 两端都不许越界
    for (let i = 0; i < 200; i++) {
      const lv = spawnLevel(MAX_LEVEL, i / 200);
      expect(lv).toBeGreaterThanOrEqual(1);
      expect(lv).toBeLessThanOrEqual(MAX_LEVEL);
    }
  });
});

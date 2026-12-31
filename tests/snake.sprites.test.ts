import { describe, expect, test } from 'bun:test';
import { clipSnakeSegmentRanges } from '../src/games/snake/sceneMath';
import { FOOD_TIERS, foodSpriteSize, foodTierIndex, foodTierOf } from '../src/games/snake/sceneSprites';

/**
 * GM-snake-52（拆分收尾）：`sceneSprites` / `sceneMath` 从 `Scene2D.ts` 拆出来之后，
 * 把里面**有行为**的两个函数补上真断言 —— 之前只有「源码里有这段」，
 * 搬了家就等于没测。
 *
 * 覆盖：
 * 1. `foodSpriteSize`：紧凑画布（buff 徽标）确实比地图画布小；
 * 2. `foodTierIndex`：服务端下发的 tier 只在 0/1/2 三档，越界一律小档；
 * 3. `clipSnakeSegmentRanges`：只画视口内那几段的区间计算（连续段合并、断开成多段）。
 */

describe('GM-52 精灵画布尺寸', () => {
  test('紧凑画布比地图画布小（同一半径）', () => {
    const loose = foodSpriteSize(10, 1);
    const tight = foodSpriteSize(10, 1, true);
    expect(tight).toBeLessThan(loose);
    expect(tight).toBe(Math.ceil(10 * 2.35));
    expect(loose).toBe(Math.ceil(10 * 3.1));
  });

  test('zoom 倍率线性放大（取整只影响 1px 以内）', () => {
    const one = foodSpriteSize(10, 1);
    const two = foodSpriteSize(10, 2);
    expect(two).toBe(Math.ceil(10 * 2 * 3.1));
    expect(Math.abs(two - one * 2)).toBeLessThanOrEqual(1);
  });

  test('画布至少装得下实体（2r）+ 脉动余量', () => {
    for (const r of [4, 6, 8, 10, 12]) {
      expect(foodSpriteSize(r, 1)).toBeGreaterThanOrEqual(r * 2);
      expect(foodSpriteSize(r, 1, true)).toBeGreaterThanOrEqual(r * 2);
    }
  });
});

describe('GM-52 食物档位', () => {
  test('服务端 tier 0/1/2 各自对应一档，顺序是从小到大', () => {
    expect(foodTierIndex(0)).toBe(0);
    expect(foodTierIndex(1)).toBe(1);
    expect(foodTierIndex(2)).toBe(2);
    expect(FOOD_TIERS[foodTierIndex(0)]).toBe('small');
    expect(FOOD_TIERS[foodTierIndex(1)]).toBe('mid');
    expect(FOOD_TIERS[foodTierIndex(2)]).toBe('big');
  });

  test('缺省 / 越界一律当最小档（老快照没有 tier 字段）', () => {
    expect(foodTierIndex(undefined)).toBe(0);
    expect(foodTierIndex(9)).toBe(0);
    expect(foodTierIndex(-1)).toBe(0);
    expect(foodTierOf(undefined)).toBe('small');
    expect(foodTierOf(2)).toBe('big');
  });
});

describe('GM-52 只画视口内的蛇身段', () => {
  const rect = { x0: 0, y0: 0, x1: 100, y1: 100 };
  const out: number[] = [];

  test('全在视口内 → 一个区间，覆盖首尾', () => {
    const pts: [number, number][] = [[10, 10], [20, 20], [30, 30]];
    expect(clipSnakeSegmentRanges(pts, rect, out)).toBe(1);
    expect(out).toEqual([0, 2]);
  });

  test('全在视口外 → 一个区间都没有', () => {
    const pts: [number, number][] = [[500, 500], [600, 600]];
    expect(clipSnakeSegmentRanges(pts, rect, out)).toBe(0);
    expect(out).toEqual([]);
  });

  test('中间一段出视口再回来 → 两个区间（断开处不画）', () => {
    const pts: [number, number][] = [[10, 10], [20, 20], [500, 500], [600, 600], [30, 30], [40, 40]];
    expect(clipSnakeSegmentRanges(pts, rect, out)).toBe(2);
    expect(out).toEqual([0, 1, 4, 5]);
  });

  test('区间是闭区间且相邻段共享端点（画线不缺口）', () => {
    const pts: [number, number][] = [[10, 10], [20, 20], [500, 500], [600, 600], [30, 30]];
    clipSnakeSegmentRanges(pts, rect, out);
    // 第一段到 idx1 结束，第二段从 idx4 开始：两段之间的第 1→2、2→3、3→4 段被丢掉
    expect(out).toEqual([0, 1, 4, 4]);
  });

  test('复用同一个输出数组：每次调用先清空，不累积', () => {
    const buf: number[] = [9, 9, 9];
    clipSnakeSegmentRanges([[10, 10], [20, 20]], rect, buf);
    expect(buf).toEqual([0, 1]);
    clipSnakeSegmentRanges([[500, 500]], rect, buf);
    expect(buf).toEqual([]);
  });
});

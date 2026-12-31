import { describe, expect, test } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * UI-114：四个棋类页面合并为共享页面。
 *
 * 此前 gomoku / othello / chess / xiangqi 的 index / Room / Friends 是逐字复制，
 * 只有顶部 slug 常量不同 —— 改一处 UI 要同步四遍，漏一份就是「这个游戏不一样」。
 */
const ROOT = join(import.meta.dir, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const compact = (s: string) => s.replace(/\s+/g, '');
const GAMES = ['gomoku', 'othello', 'chess', 'xiangqi'];

describe('UI-114 共享页面', () => {
  test('board/ 下有三个共享组件', () => {
    for (const f of ['BoardGameHome.tsx', 'BoardGameRoom.tsx', 'BoardGameFriends.tsx']) {
      expect(existsSync(join(ROOT, 'src/pages/game/board', f))).toBe(true);
    }
  });

  test('共享组件用 slug prop，不再写死游戏名', () => {
    for (const f of ['BoardGameHome.tsx', 'BoardGameRoom.tsx', 'BoardGameFriends.tsx']) {
      const code = read(`src/pages/game/board/${f}`);
      expect(code).toContain('slug');
      expect(code).not.toMatch(/const slug = '/);
    }
  });

  test('房间页的读秒面板由 showClock 控制（象棋 true，其余 false）', () => {
    const code = compact(read('src/pages/game/board/BoardGameRoom.tsx'));
    expect(code).toContain('showClock');
    expect(code).toContain('showClock&&store.room.status===RoomStatus.playing');
  });

  test('房间页不再保留没被引用的 settingsRoom / isXiangqi 死代码', () => {
    const code = read('src/pages/game/board/BoardGameRoom.tsx');
    expect(code).not.toContain('settingsRoom');
    expect(code).not.toContain('isXiangqi');
  });
});

describe('UI-114 各游戏退化为包装', () => {
  for (const g of GAMES) {
    test(`${g} 的 index / Room / Friends 只剩包装`, () => {
      const index = read(`src/pages/game/${g}/index.tsx`);
      const room = read(`src/pages/game/${g}/Room.tsx`);
      const friends = read(`src/pages/game/${g}/Friends.tsx`);
      expect(index).toContain('BoardGameHome');
      expect(room).toContain('BoardGameRoom');
      expect(friends).toContain('BoardGameFriends');
      for (const [name, code] of [['index', index], ['Room', room], ['Friends', friends]] as const) {
        expect({ name, lines: code.split('\n').length }).toEqual({ name, lines: expect.any(Number) });
        expect(code.split('\n').length).toBeLessThanOrEqual(15);
      }
    });

    test(`${g} 包装把 slug 传下去`, () => {
      expect(read(`src/pages/game/${g}/Room.tsx`)).toContain(`slug="${g}"`);
      expect(read(`src/pages/game/${g}/index.tsx`)).toContain(`slug="${g}"`);
      expect(read(`src/pages/game/${g}/Friends.tsx`)).toContain(`slug="${g}"`);
    });
  }

  test('只有象棋包装打开 showClock', () => {
    expect(read('src/pages/game/xiangqi/Room.tsx')).toContain('showClock');
    for (const g of ['gomoku', 'othello', 'chess']) {
      expect(read(`src/pages/game/${g}/Room.tsx`)).not.toContain('showClock');
    }
  });
});

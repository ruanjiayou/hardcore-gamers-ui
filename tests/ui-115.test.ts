import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * UI-115：fish 分数上报。
 *
 * 鱼吃鱼是唯一纯本地游戏，结算时要把本局分数交给服务端记榜（SB-070），
 * 但游客 / 没连上 socket 时必须还能玩 —— 所以上报是「有就发，没有就跳过」。
 */
const ROOT = join(import.meta.dir, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const compact = (s: string) => s.replace(/\s+/g, '');

const app = read('src/pages/game/fish/App.tsx');

describe('UI-115 fish 分数上报', () => {
  test('开局走单人快开建临时局', () => {
    const code = compact(app);
    expect(code).toContain("quickStart('fish'");
    expect(code).toContain('match_id');
    expect(code).toContain('player_id');
  });

  test('结算时用 room:player-action 上报本局分数（done=true）', () => {
    const code = compact(app);
    expect(code).toContain("'room:player-action'");
    // 结算走 done=true；payload 里带 score 与 done
    expect(code).toContain('reportScore(r.score,true)');
    expect(code).toContain('player_id:run.player_id,score,done,');
  });

  test('游客 / 未连接时跳过上报，不影响本地游玩', () => {
    const code = compact(app);
    expect(code).toContain('isLoggedIn');
    expect(code).toContain('getSocket()');
  });

  test('上报后清空本局句柄，下一局重新快开（避免把分数记到旧对局）', () => {
    const code = compact(app);
    expect(code).toContain('runRef.current=null');
  });
});

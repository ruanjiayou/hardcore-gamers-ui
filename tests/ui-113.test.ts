import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(import.meta.dir, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const compact = (s: string) => s.replace(/\s+/g, '');

/**
 * UI-113：断线自动重连。
 *
 * 修复前 `reconnection: false`，旁边的 reconnectionDelay / Attempts 全是死配置，
 * 切网或切后台之后 socket 永久下线，只能靠用户手动刷新。
 */
describe('UI-113 断线自动重连', () => {
  test('开启自动重连，且退避有上下限', () => {
    const code = compact(read('src/services/socket.ts'));
    expect(code).toContain('reconnection:true');
    expect(code).toContain('reconnectionDelay:1000');
    expect(code).toContain('reconnectionDelayMax:5000');
    expect(code).not.toContain('reconnection:false');
  });

  test('不设重连次数上限（移动端网络可能很久才恢复）', () => {
    const code = compact(read('src/services/socket.ts'));
    expect(code).not.toContain('reconnectionAttempts:');
  });

  test('重连复用同一个实例，不新建 socket', () => {
    const code = compact(read('src/services/socket.ts'));
    expect(code).toContain('if(!socket)socket=createSocket()');
  });
});

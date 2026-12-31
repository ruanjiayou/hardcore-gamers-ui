import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 贪吃蛇渲染层的源码取用工具（测试专用）。
 *
 * 为什么要合并读：`Scene2D.ts` 原来是 2000+ 行一个类，`GM-snake-*` 那批
 * 视觉断言全按「源码里必须有这段」写的。拆成 `Scene2D`（渲染 + 输入）/
 * `sceneMath`（纯几何）/ `sceneSprites`（拾取物精灵）/ `sceneHud`（HUD/DOM）
 * 之后，断言不该跟着文件搬家一起改 —— 它要钉的是「这套画法还在」，
 * 不是「这段代码在哪个文件」。所以断言统一读这份合并源码。
 *
 * 注意：`not.toContain` 也走合并源码 —— 被拆掉的旧写法无论落在哪个文件里
 * 都算违反，这比只查单个文件更严格。
 */

const ROOT = join(import.meta.dir, '..');

/** 渲染层全部源文件（新增拆分文件记得加进来） */
export const SNAKE_RENDER_FILES = [
  'src/games/snake/Scene2D.ts',
  'src/games/snake/sceneMath.ts',
  'src/games/snake/sceneSprites.ts',
  'src/games/snake/sceneHud.ts',
] as const;

export const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
export const compact = (s: string) => s.replace(/\s+/g, '');

/** 渲染层合并源码（保留原始空白） */
export function snakeRenderSource(): string {
  return SNAKE_RENDER_FILES.map(read).join('\n');
}

/** 渲染层合并源码（去掉所有空白，用于精确片段断言） */
export function snakeRenderCompact(): string {
  return compact(snakeRenderSource());
}

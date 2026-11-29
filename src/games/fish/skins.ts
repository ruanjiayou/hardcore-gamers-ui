/**
 * 皮肤（`GM-fish-11`）。
 *
 * 需求原话：「有皮肤列表，用户可以更换皮肤（但解锁需要条件，免费的可以无条件领取）」。
 * 所以这里只有两件事：**皮肤表** + **解锁判定**，全是纯函数 —— 存档读写放在 `career.ts`。
 *
 * 解锁条件只用「生涯累计」，不引入账号体系：
 * - `free`   免费，点一下「领取」就归你（无条件）
 * - `kills`  生涯累计击杀
 * - `level`  生涯最高等级
 * - `score`  单局最高分
 *
 * 皮肤只覆盖玩家鱼的**配色与花纹**，外形分档（`PLAYER_STAGES`）和数值一律不动 ——
 * 换皮不能白送属性，这条和 `GM-fish-10` 的约定一致。
 */
import type { FishKind, FishPattern } from './config';

export type SkinTier = 'free' | 'rare' | 'epic' | 'legend';

export type SkinUnlock =
  | { kind: 'free' }
  | { kind: 'kills'; n: number }
  | { kind: 'level'; n: number }
  | { kind: 'score'; n: number };

export interface SkinPalette {
  body: string;
  belly: string;
  fin: string;
  pattern?: FishPattern;
}

export interface Skin {
  key: string;
  name: string;
  /** 一句话说明，卡片上显示 */
  desc: string;
  tier: SkinTier;
  unlock: SkinUnlock;
  /** `null` = 不覆盖配色，用等级自带的 8 段「琥珀 → 白金」（经典外观） */
  palette: SkinPalette | null;
  /** 卡片/按钮上的主色（纯 UI） */
  swatch: string;
}

/** 生涯统计（解锁判定只读这三项） */
export interface CareerStats {
  /** 生涯累计击杀 */
  kills: number;
  /** 生涯最高等级 */
  bestLevel: number;
  /** 单局最高分 */
  bestScore: number;
}

/**
 * 8 套皮肤。
 *
 * 前两套免费 —— 其中「经典金鳞」就是原来那条会随等级变色的鱼，
 * 所以老玩家一进来不会觉得「自己的鱼被抢走了」。
 */
export const SKINS: Skin[] = [
  {
    key: 'classic',
    name: '经典金鳞',
    desc: '默认外观，随等级从琥珀长到白金',
    tier: 'free',
    unlock: { kind: 'free' },
    palette: null,
    swatch: '#f7b34a',
  },
  {
    key: 'coral',
    name: '珊瑚红',
    desc: '浅滩礁丛里最扎眼的那一抹红',
    tier: 'free',
    unlock: { kind: 'free' },
    palette: { body: '#f4705f', belly: '#ffe1d8', fin: '#b8342a', pattern: 'stripe' },
    swatch: '#f4705f',
  },
  {
    key: 'mint',
    name: '薄荷青',
    desc: '吃满 10 条鱼就送：清新的浅海绿',
    tier: 'rare',
    unlock: { kind: 'kills', n: 10 },
    palette: { body: '#3fd6b0', belly: '#e6fff7', fin: '#138a76' },
    swatch: '#3fd6b0',
  },
  {
    key: 'shadow',
    name: '暗影黑',
    desc: '击杀 40 条后解锁：深海里的一道剪影',
    tier: 'epic',
    unlock: { kind: 'kills', n: 40 },
    palette: { body: '#3b4252', belly: '#8b93a7', fin: '#161a24', pattern: 'spot' },
    swatch: '#3b4252',
  },
  {
    key: 'frost',
    name: '冰霜白',
    desc: '打到 Lv.25：冷到发蓝的白',
    tier: 'rare',
    unlock: { kind: 'level', n: 25 },
    palette: { body: '#dbeafe', belly: '#ffffff', fin: '#6fa8dc' },
    swatch: '#dbeafe',
  },
  {
    key: 'ember',
    name: '熔岩橙',
    desc: '打到 Lv.50：海底火山里滚过一遍',
    tier: 'epic',
    unlock: { kind: 'level', n: 50 },
    palette: { body: '#f97316', belly: '#fff1c9', fin: '#7c2d12', pattern: 'stripe' },
    swatch: '#f97316',
  },
  {
    key: 'abyss',
    name: '深渊紫',
    desc: '单局 3000 分：越往下越亮的那种紫',
    tier: 'epic',
    unlock: { kind: 'score', n: 3000 },
    palette: { body: '#8b5cf6', belly: '#ede9fe', fin: '#4c1d95', pattern: 'spot' },
    swatch: '#8b5cf6',
  },
  {
    key: 'legend',
    name: '黄金传说',
    desc: '站上 Lv.100：整片海只有你一条金鱼',
    tier: 'legend',
    unlock: { kind: 'level', n: 100 },
    palette: { body: '#ffd83d', belly: '#fffbe6', fin: '#a16207' },
    swatch: '#ffd83d',
  },
];

export const DEFAULT_SKIN_KEY = 'classic';

const BY_KEY = new Map<string, Skin>(SKINS.map(s => [s.key, s]));

export function skinByKey(key: string | null | undefined): Skin {
  return (key && BY_KEY.get(key)) || SKINS[0];
}

/** 解锁条件的中文说明（卡片上「未解锁」时显示） */
export function unlockText(skin: Skin): string {
  const u = skin.unlock;
  switch (u.kind) {
    case 'free': return '免费领取';
    case 'kills': return `累计击杀 ${u.n}`;
    case 'level': return `最高等级 Lv.${u.n}`;
    case 'score': return `单局 ${u.n} 分`;
  }
}

/** 条件达成的进度 0~1（免费恒为 1） */
export function unlockProgress(skin: Skin, s: CareerStats): number {
  const u = skin.unlock;
  let cur = 0;
  let need = 1;
  if (u.kind === 'free') return 1;
  if (u.kind === 'kills') { cur = s.kills; need = u.n; }
  else if (u.kind === 'level') { cur = s.bestLevel; need = u.n; }
  else { cur = s.bestScore; need = u.n; }
  return Math.max(0, Math.min(1, cur / Math.max(1, need)));
}

export type SkinState = 'owned' | 'ready' | 'locked';

/**
 * 某套皮肤现在是什么状态。
 * `owned` = 已领取（可以直接穿）；`ready` = 条件已满足但还没点「领取」；`locked` = 还差条件。
 */
export function skinState(skin: Skin, stats: CareerStats, claimed: string[]): SkinState {
  if (claimed.includes(skin.key)) return 'owned';
  return unlockProgress(skin, stats) >= 1 ? 'ready' : 'locked';
}

/**
 * 把皮肤套到玩家的某个等级外观上（**只改颜色，不改形状与倍率**）。
 * 经典皮肤（`palette: null`）原样返回，保留 8 段配色。
 */
export function playerKindWithSkin(kind: FishKind, skin: Skin): FishKind {
  if (!skin.palette) return kind;
  return {
    ...kind,
    body: skin.palette.body,
    belly: skin.palette.belly,
    fin: skin.palette.fin,
    pattern: skin.palette.pattern ?? kind.pattern,
  };
}

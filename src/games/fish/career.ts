/**
 * 生涯存档（`GM-fish-11`）：皮肤解锁与选择都记在 `localStorage`。
 *
 * 只存四类东西：累计击杀、最高等级、最高分、已领取的皮肤 + 当前皮肤。
 * 没有账号体系，清缓存就重来 —— 和这个项目的其它小游戏保持一致。
 */
import { DEFAULT_SKIN_KEY, SKINS, type CareerStats } from './skins';

export interface Career extends CareerStats {
  /** 玩过几局 */
  runs: number;
  /** 已领取的皮肤 key */
  claimed: string[];
  /** 当前穿的皮肤 key */
  skin: string;
}

const CAREER_KEY = 'fish:career';
/** 旧版本的「最高分」键，第一次读存档时迁移过来 */
const LEGACY_BEST_KEY = 'fish:best';

export function defaultCareer(): Career {
  return {
    kills: 0,
    bestLevel: 1,
    bestScore: 0,
    runs: 0,
    claimed: [SKINS[0].key],
    skin: DEFAULT_SKIN_KEY,
  };
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null; // 隐私模式 / 禁用存储
  }
}

export function readCareer(): Career {
  const s = storage();
  const base = defaultCareer();
  if (!s) return base;
  let raw: string | null = null;
  try {
    raw = s.getItem(CAREER_KEY);
  } catch {
    return base;
  }
  if (!raw) {
    // 迁移旧版最高分：老玩家不该因为改存档结构就丢记录
    try {
      const legacy = Number(s.getItem(LEGACY_BEST_KEY) || 0) || 0;
      if (legacy > 0) base.bestScore = legacy;
    } catch { /* 忽略 */ }
    return base;
  }
  try {
    const j = JSON.parse(raw) as Partial<Career>;
    return {
      kills: Math.max(0, Number(j.kills) || 0),
      bestLevel: Math.max(1, Number(j.bestLevel) || 1),
      bestScore: Math.max(0, Number(j.bestScore) || 0),
      runs: Math.max(0, Number(j.runs) || 0),
      claimed: Array.isArray(j.claimed)
        ? j.claimed.filter(k => SKINS.some(sk => sk.key === k))
        : base.claimed,
      skin: typeof j.skin === 'string' ? j.skin : base.skin,
    };
  } catch {
    return base;
  }
}

export function writeCareer(c: Career): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(CAREER_KEY, JSON.stringify(c));
  } catch { /* 配额/隐私模式忽略 */ }
}

/**
 * 一局结束后合并战绩。
 *
 * 击杀是**累加**（生涯），等级和分数取**最大值**（纪录）——
 * 皮肤解锁条件就是按这两个语义定的，混用会让「累计击杀 40」变成「单局 40」。
 */
export function mergeRun(
  c: Career,
  run: { kills: number; level: number; score: number },
): Career {
  return {
    ...c,
    runs: c.runs + 1,
    kills: c.kills + Math.max(0, run.kills),
    bestLevel: Math.max(c.bestLevel, run.level),
    bestScore: Math.max(c.bestScore, run.score),
  };
}

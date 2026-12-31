/**
 * 拾取物（食物 / 道具 / 残骸）的精灵绘制（从 `Scene2D.ts` 拆出，行为不变）。
 *
 * 与场景类解耦：只吃「类型 / 半径 / 档位 / 缩放 / dpr / 已预加载的贴图」，
 * 自己负责开一块离屏 canvas 画好返回。地图里的缓存由 `Scene2D` 管。
 */
import { SNAKE_KIND_CORPSE, SNAKE_KIND_FOOD, SNAKE_KIND_MAGNET, SNAKE_KIND_STAR } from './Logic';
import { TAU } from './sceneMath';

/** 普通食物：三档（小的多、大的少），越值钱越大越亮 */
export const FOOD_COLORS = ['#ff7a7a', '#ff5d5d', '#ff3b3b'];
/** 尸体残骸：暗灰红 */
export const CORPSE_COLOR = '#9b6b6b';
/** 道具配色：磁铁（蓝）、星星（黄） */
export const ITEM_COLORS: Record<number, string> = {
  [SNAKE_KIND_MAGNET]: '#60a5fa',
  [SNAKE_KIND_STAR]: '#fbbf24',
};

export const FOOD_TIERS = ['small', 'mid', 'big'] as const;

/**
 * 食物档位：直接读服务端下发的 tier（0 小 / 1 中 / 2 大）。
 * 档位由服务端判定后随快照下发 —— 客户端不再按 radius 反推。
 */
export function foodTierIndex(tier: number | undefined): number {
  if (tier === 1) return 1;
  if (tier === 2) return 2;
  return 0;
}

export function foodTierOf(tier: number | undefined): string {
  return FOOD_TIERS[foodTierIndex(tier)] || 'small';
}

export interface FoodSpriteOptions {
  kind: number;
  radius: number;
  tier: number;
  /** 皮肤资源 id；没有配图就用矢量绘制 */
  assetId?: string | null;
  /** 半径的倍率：地图上跟 zoom 走；buff 徽标里固定 1（与缩放无关） */
  scale: number;
  dpr: number;
  /**
   * 紧凑画布（`GM-snake-50`）：只留图形本身那一点边，不带脉动余量。
   * 徽标里的图标是静态的，留那圈空白等于把图形缩小到 2/3。
   */
  tight?: boolean;
  /** 已预加载的贴图；null/缺省 = 走矢量绘制 */
  image?: HTMLImageElement | null;
}

/** 精灵画布边长（CSS 像素）。抽出来便于单测「紧凑画布确实更小」。 */
export function foodSpriteSize(radius: number, scale: number, tight = false): number {
  const r = radius * scale;
  // 不留光晕的余量（GM-snake-45）：实体 2.05r + 脉动余量（1.12 倍），3.1r 就够。
  return Math.ceil(r * (tight ? 2.35 : 3.1));
}

/**
 * 按类型与档位生成精灵：普通食物分三档（越小越暗）、残骸暗红、磁铁/星星画图标。
 * 资源包给了皮肤图就直接贴图（光晕仍按配色画，保证大小/脉动/占位一致）。
 */
export function buildFoodSprite(o: FoodSpriteOptions): { canvas: HTMLCanvasElement; size: number } | null {
  if (typeof document === 'undefined') return null;
  const { kind, radius, tier, assetId = null, scale, dpr, tight = false, image } = o;
  const r = radius * scale;
  const size = foodSpriteSize(radius, scale, tight);
  const c = document.createElement('canvas');
  c.width = c.height = Math.ceil(size * dpr);
  const g = c.getContext('2d');
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const mid = size / 2;
  const color = kind === SNAKE_KIND_CORPSE
    ? CORPSE_COLOR
    : (kind === SNAKE_KIND_FOOD ? FOOD_COLORS[foodTierIndex(tier)] : (ITEM_COLORS[kind] || FOOD_COLORS[0]));

  // GM-snake-46：道具**不画彩色底圆**（磁铁的蓝底被当成"蓝色边框"，星星的黄底同问题），
  // 只留放大的白色图标；食物/残骸仍是实体圆（它们是"能吃的东西"，需要圆的身形）。
  const isItem = kind === SNAKE_KIND_MAGNET || kind === SNAKE_KIND_STAR;
  if (!isItem) {
    g.beginPath();
    g.arc(mid, mid, r, 0, TAU);
    g.fillStyle = color;
    g.fill();
  }

  if (image) {
    // 皮肤图画满主体圆（留一圈光晕），比矢量图标更有主题感
    const d = r * 2.05;
    g.drawImage(image, mid - d / 2, mid - d / 2, d, d);
    return { canvas: c, size };
  }

  if (kind === SNAKE_KIND_MAGNET) {
    // 马蹄形磁铁（`GM-snake-51`）：**一半蓝一半红** + 两腿末端一小段灰白磁极，
    // 与 `public/skins/arcade/snake/items/magnet.svg` 同一套配色和比例。
    // 不再画外围那圈深色描边 —— 它让 U 形看起来像个圆环（用户：「不要外围的圈」）。
    const R = r * 0.95;
    const lw = R * 0.48;
    const cx = mid;
    const cy = mid + R * 0.1;
    const arcR = R * 0.58;
    const legH = R * 0.62;
    // 左右两半各画一遍**完整的** U（弧 + 两条腿），靠 clip 在中线硬切：
    // 只画各自的半弧会露出断口，画两遍再切就正好在顶点接上。
    const half = (left: boolean, fill: string) => {
      g.save();
      g.beginPath();
      g.rect(left ? 0 : cx, 0, cx, size);
      g.clip();
      g.beginPath();
      g.arc(cx, cy, arcR, Math.PI, 0);
      g.strokeStyle = fill;
      g.lineWidth = lw;
      g.lineCap = 'butt';
      g.stroke();
      g.fillStyle = fill;
      g.fillRect(cx - arcR - lw / 2, cy, lw, legH);
      g.fillRect(cx + arcR - lw / 2, cy, lw, legH);
      g.restore();
    };
    half(true, '#3b82f6');   // 左：蓝（S 极）
    half(false, '#ef4444');  // 右：红（N 极）
    // 磁极：两腿末端的一小段灰白（约两成腿长）
    const capH = legH * 0.26;
    g.fillStyle = '#e2e8f0';
    g.fillRect(cx - arcR - lw / 2, cy + legH - capH, lw, capH);
    g.fillRect(cx + arcR - lw / 2, cy + legH - capH, lw, capH);
  } else if (kind === SNAKE_KIND_STAR) {
    // 五角星（无敌）：**描边（线框）**类型（`GM-snake-51`）——
    // 不填实心、不垫底色，只留一圈同色轮廓 + 10% 的淡填充（纯空心在小尺寸下会糊成一条线）。
    const drawStar = (rr: number, inner: number) => {
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI) / 5;
        const rad = i % 2 === 0 ? rr : inner;
        const px = mid + Math.cos(ang) * rad;
        const py = mid + Math.sin(ang) * rad;
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.closePath();
    };
    g.lineJoin = 'round';
    g.lineCap = 'round';
    drawStar(r * 0.9, r * 0.38);
    g.fillStyle = 'rgba(252,211,77,0.10)';
    g.fill();
    g.strokeStyle = '#fcd34d';
    g.lineWidth = Math.max(2, r * 0.2);
    g.stroke();
  } else {
    // 食物 / 残骸：高光
    g.beginPath();
    g.arc(mid - r * 0.28, mid - r * 0.28, r * 0.32, 0, TAU);
    g.fillStyle = 'rgba(255,255,255,0.55)';
    g.fill();
  }
  return { canvas: c, size };
}

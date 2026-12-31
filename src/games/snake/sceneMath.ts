/**
 * 贪吃蛇场景的纯几何/布局计算（从 `Scene2D.ts` 拆出，行为不变）。
 *
 * 这里的函数**不吃 `this`、不碰 canvas/DOM**：镜头窗口、裁剪、摇杆换算、小地图布局、
 * 画质档位都能直接单测。`Scene2D.ts` 只负责把它们接到渲染循环上。
 */

/** 相机缩放：按屏幕尺寸自适应，保证不同设备看到的"世界范围"接近 */
export const ZOOM_MIN = 0.7;
export const ZOOM_MAX = 1.35;
/** 镜头跟随的平滑系数（毫秒） */
export const CAM_LAG = 90;
/** 远端蛇的插值收敛时间（毫秒）：快照 20Hz，靠它补成 60fps */
export const SMOOTH_LAG = 60;
/** 触屏死区（像素）：按下后至少移动这么远才开始算方向 */
export const TOUCH_DEAD_ZONE = 4;
/** 摇杆圆心离屏幕边缘的距离 / 半径范围（CSS 像素） */
export const JOY_MARGIN = 38;
export const JOY_R_MIN = 54;
export const JOY_R_MAX = 78;
/**
 * 贴边时允许镜头越过世界边界的余量（世界像素）。
 *
 * 需求：「靠近边界时，边界不要紧贴屏幕，允许边界离屏幕有一定距离」——
 * 之前 clampCam 把视野死死钳在世界内，蛇贴墙时墙线正好压在屏幕边缘，
 * 加上小地图/排行榜都盖在屏幕角上，墙的死亡区几乎看不见。
 * 现在允许镜头多探出去一段，墙线就落在屏幕内侧，危险区可见。
 */
export const CAM_EDGE_OVERSCAN = 220;
/** 局部绘制窗口相对视口的外扩比例：留出提前量，镜头滚动时不会露出突兀的断头 */
export const VIEW_MARGIN = 0.2;
/** 高分屏上限：手机 3x DPI 下 2x 全屏填充很贵，1.5x 对高速运动画面足够清晰 */
export const DPR_MAX = 1.5;
/**
 * 自适应分辨率下限：**不能低于 1.0**。
 *
 * 之前是 0.75：canvas 位图只有 CSS 显示尺寸的 0.75 倍，浏览器只能拉伸插值
 * → 画面被拉糊。而自适应是"只降不升"的（掉帧 45 帧降 0.25，升档要 180 帧），
 * 于是一局玩下来画质一路掉到 0.75，手机端就**越玩越糊**。
 * 下限锁到 1.0 = 位图永远不小于显示尺寸，最差也只是"不够锐"，不会"糊"。
 */
export const DPR_MIN = 1;
/** 帧间隔超过这个值算"掉帧"（60fps 预算 16.7ms，留 20% 余量） */
export const FRAME_BUDGET_MS = 20;
/** 连续掉帧多少帧才降档（避免偶发抖动就降画质） */
export const DOWNGRADE_FRAMES = 45;
/**
 * 连续流畅多少帧才升档。
 * 之前是 180（3 秒）—— 降档快、升档慢，越玩越糊。
 * 现在 60 帧（1 秒）就升回去，掉一次档很快能恢复。
 */
export const UPGRADE_FRAMES = 60;

/**
 * 目标渲染帧间隔（ms）：约 60fps。
 * 120Hz 屏幕上按这个间隔只画一半的帧 —— 游戏本身是 60fps 节奏，
 * 多画的那一半只会把 GPU/合成开销翻倍（移动端尤其明显），观感没有区别。
 */
export const TARGET_FRAME_MS = 15.5;
export const TAU = Math.PI * 2;

/**
 * 画质档位（纯函数）：掉帧降一档、流畅升一档。
 *
 * 关键约束：**永远不低于 1.0**。低于 1.0 时 canvas 位图比 CSS 显示尺寸小，
 * 浏览器只能拉伸插值 → 画面变糊（手机上尤其明显）。
 */
export function snakeRenderScale(scale: number, slowFrames: number, fastFrames: number): number {
  if (slowFrames >= DOWNGRADE_FRAMES && scale > DPR_MIN) return Math.max(DPR_MIN, scale - 0.25);
  if (fastFrames >= UPGRADE_FRAMES && scale < DPR_MAX) return Math.min(DPR_MAX, scale + 0.25);
  return scale;
}

/**
 * 控件布局（纯函数）：只吃画布尺寸，不吃镜头/蛇头/世界坐标 —— 控制与场景彻底解耦。
 * 左下角虚拟摇杆、右下角加速按钮，两者不重叠。
 */
export function snakeControlsLayout(cssW: number, cssH: number) {
  const br = Math.max(34, Math.min(44, Math.round(Math.min(cssW, cssH) * 0.07)));
  const jr = Math.max(JOY_R_MIN, Math.min(JOY_R_MAX, Math.round(Math.min(cssW, cssH) * 0.11)));
  return {
    boost: { x: cssW - br - 22, y: cssH - br - 22, r: br },
    joy: { x: jr + JOY_MARGIN, y: cssH - jr - JOY_MARGIN, r: jr },
  };
}

export interface WorldRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * 微缩地图放在**右上角关闭键下方**（左上角让给排行榜）。
 * 顶端一行按钮是「玩家与聊天 / 设置 / 关闭」，地图右对齐压在关闭键正下方。
 * topInset 是刘海屏的安全区高度：全屏对局时画布顶边 = 屏幕顶边，必须让开。
 */
export function snakeMinimapLayout(cssW: number, cssH: number, topInset = 0) {
  const w = Math.max(88, Math.min(150, Math.round(cssW * 0.26)));
  const h = Math.round(w * 0.72);
  // GM-snake-46：关闭键删掉后右上角整排按钮不再占位，小地图直接顶到顶部，
  // 只和安全区留 10px（原来为了躲关闭键要往下让 60px，一半屏幕高度被地图吃掉）
  return { x: Math.max(12, cssW - w - 12), y: topInset + 10, w, h };
}

/** 世界坐标 → 微缩地图坐标（纯函数，便于校验"自己的位置"） */
export function minimapPoint(layout: { x: number; y: number; w: number; h: number }, worldW: number, worldH: number, x: number, y: number) {
  return [layout.x + (x / worldW) * layout.w, layout.y + (y / worldH) * layout.h] as [number, number];
}

/** 小地图只标自己：入参里没有食物/镜头/其他玩家，位置完全由自己的世界坐标决定 */
export function snakeMinimapSelfPoint(cssW: number, cssH: number, worldW: number, worldH: number, x: number, y: number, topInset = 0) {
  const m = snakeMinimapLayout(cssW, cssH, topInset);
  return minimapPoint({ x: m.x + 6, y: m.y + 6, w: m.w - 12, h: m.h - 12 }, worldW, worldH, x, y);
}

/**
 * 排行榜取前 N 名（纯函数）。自己一定在列表里 —— 否则掉出前 10 就看不到自己的名次。
 * 名次按完整排序算，所以替换进末尾的那条也能显示真实排名。
 */
export function rankTopSnakes<T extends { score: number; mine?: boolean }>(
  snakes: readonly T[],
  limit = 10,
): { snake: T; rank: number }[] {
  if (limit <= 0) return [];
  const ranked = [...snakes].sort((a, b) => (b.score || 0) - (a.score || 0));
  const top = ranked.slice(0, limit);
  if (ranked.length > limit) {
    const meIdx = ranked.findIndex(x => x.mine);
    if (meIdx >= limit) top[limit - 1] = ranked[meIdx];
  }
  return top.map(snake => ({ snake, rank: ranked.indexOf(snake) + 1 }));
}

/**
 * 稳定的蛇身配色槽位：按玩家 id **首次出现顺序**分配，已有 id 保留原槽位。
 *
 * 原来按 `state.snakes` 数组下标取色：别人离场时服务端 splice 一下，下标位移，
 * 剩下的人集体变色；榜单圆点更是按名次下标取色，别人一死排名一变，
 * 自己名字旁边的圆点颜色就变了（和蛇身色还对不上）。
 */
export function snakeColorSlots(slots: Map<string, number>, ids: readonly string[]): Map<string, number> {
  for (const id of ids) {
    if (!slots.has(id)) slots.set(id, slots.size);
  }
  return slots;
}

/**
 * 当前镜头对应的"局部绘制窗口"：视口向四周各外扩 margin 比例，再钳到世界内。
 * 蛇头移动 → 镜头移动 → 这个窗口跟着更新，窗口外的路径/食物不进 Canvas。
 */
export function snakeViewport(
  cam: { x: number; y: number },
  cssW: number,
  cssH: number,
  zoom: number,
  worldW: number,
  worldH: number,
  margin = 0.2,
): WorldRect {
  const halfW = cssW / (2 * zoom);
  const halfH = cssH / (2 * zoom);
  return {
    x0: Math.max(0, cam.x - halfW * (1 + margin)),
    y0: Math.max(0, cam.y - halfH * (1 + margin)),
    x1: Math.min(worldW, cam.x + halfW * (1 + margin)),
    y1: Math.min(worldH, cam.y + halfH * (1 + margin)),
  };
}

/**
 * 把一条长路径裁成若干段，只保留与局部窗口相交的部分。
 * 段之间用独立 moveTo 断开，避免蛇绕回来时把屏幕外的一段连成一条直线。
 */
export function clipSnakeSegments(pts: [number, number][], r: WorldRect): [number, number][][] {
  const segments: [number, number][][] = [];
  let cur: [number, number][] | null = null;
  let prevIn = false;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const inside = p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
    if (inside) {
      if (!prevIn) {
        cur = i > 0 ? [pts[i - 1]] : [];
        cur.push(p);
      } else {
        cur!.push(p);
      }
    } else if (prevIn && cur) {
      cur.push(p);
      segments.push(cur);
      cur = null;
    }
    prevIn = inside;
  }
  if (cur && cur.length > 1) segments.push(cur);
  return segments;
}

/**
 * 裁剪的零分配版本：把可见段的"起止下标"写进 out（[start, end, start, end…]），
 * 返回段数。绘制时从 start-1 画到 end+1（两端各多带一个窗口外的点，路径才不断）。
 * 每帧不再新建段数组与点数组。
 */
export function clipSnakeSegmentRanges(pts: [number, number][], r: WorldRect, out: number[]): number {
  out.length = 0;
  let prevIn = false;
  let start = -1;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const inside = p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
    if (inside) {
      if (!prevIn) start = i;
    } else if (prevIn) {
      out.push(start, i - 1);
      start = -1;
    }
    prevIn = inside;
  }
  if (prevIn && start >= 0) out.push(start, pts.length - 1);
  return out.length / 2;
}

/**
 * 摇杆 → 世界绝对朝向的换算（纯函数）：只依赖固定圆心和手指屏幕坐标，
 * 与镜头位置、蛇头坐标、世界大小毫无关系。圆心附近返回 null（不给方向）。
 */
export function joystickAngle(joy: { x: number; y: number; r: number }, px: number, py: number): number | null {
  const dx = px - joy.x;
  const dy = py - joy.y;
  if (Math.hypot(dx, dy) < 8) return null;
  return Math.atan2(dy, dx);
}

/**
 * 摇杆手柄相对圆心的偏移（纯函数）。
 * - knob 为 null（松手/未操作）→ 回中 {0,0}，与蛇的朝向无关：
 *   摇杆是输入设备，只显示"手指把它推到哪"，不是蛇当前姿态的仪表盘。
 * - 拖动中 → 用手指位置，并 clamp 在半径内。
 */
export function joystickKnobOffset(
  joy: { x: number; y: number; r: number },
  knob: { x: number; y: number } | null,
  maxRatio = 0.82,
) {
  if (!knob) return { dx: 0, dy: 0 };
  const dx = knob.x - joy.x;
  const dy = knob.y - joy.y;
  const d = Math.hypot(dx, dy) || 1;
  const clamped = Math.min(d, joy.r * maxRatio);
  return { dx: (dx / d) * clamped, dy: (dy / d) * clamped };
}


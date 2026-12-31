// 贪吃蛇 2D 场景：世界层用 Canvas 2D，UI 层用 DOM/CSS
// - 世界 3600×2600 像素，屏幕只显示一部分：镜头平滑跟随自己的蛇头，移动时场景滚动
// - 蛇 = 一条有宽度的折线（round join/cap），按路径绘制，不是格子
// - 只画镜头附近：世界很大，但每帧只把视口外扩一圈的局部路径/食物送进 Canvas
// - 输入与场景解耦：方向由屏幕固定位置的虚拟摇杆给"世界绝对角度"，
//   镜头怎么滚动、蛇贴不贴边，操作含义都一样。摇杆是"因"（控制蛇的目标朝向），
//   蛇怎么走是"果"；摇杆手柄只反映手指输入，松手就回中，绝不镜像蛇的朝向。
// - 动画统一走 requestAnimationFrame：世界层逐帧画蛇/食物；HUD/小地图/摇杆/按钮
//   等 UI 是 DOM，在同一个 rAF 里按变化更新（transform/text），不再有 UI 节流。
import LogicSnake, {
  SNAKE_KIND_CORPSE,
  SNAKE_KIND_FOOD,
  SNAKE_KIND_MAGNET,
  SNAKE_KIND_STAR,
  SNAKE_ITEM_KEYS,
  type SnakeView,
  normalizeAngle,
} from './Logic';
import { assetAltImage, assetHeadImage, assetImage, assetTailImage, defaultSkinAsset, equippedAsset, foodAssetId, itemAssetId, skinAccent, skinIsRound, skinTile } from '../../services/assets';
import { buildFoodSprite, foodTierOf } from './sceneSprites';
import { SnakeHud, type SnakeUi } from './sceneHud';
import { drawSnakeHead } from './head';
import {
  TAIL_SPAN,
  bodyBand,
  bodySegments,
  skinCell,
  tailPose,
  trimTail,
  type SkinCell,
} from './skin';

const BG = '#0b0b14';
const OUTSIDE = '#06060b';
const GRID = 'rgba(104,116,170,0.10)';
const GRID_STRONG = 'rgba(120,136,205,0.18)';
/** 边界：墙线本身偏红，配合内侧辉光提示"这是死区" */
const BORDER = 'rgba(248,113,113,0.55)';
/** 边界内辉光：靠墙最亮、向场内渐隐 */
const BORDER_GLOW_RGB = '248,113,113';

/** 无敌护盾：出生保护与星星道具**同一套**边色（GM-snake-46） */
const SHIELD_RGB = '96,165,250';
/**
 * 头圈在「头本体」之外再外扩的**固定屏幕像素**（`GM-snake-48/49`）。
 *
 * 护盾只罩蛇头（用户口径：`GM-snake-49` 从整身 AABB 改回只加在头部），
 * 半径 = `身半径 × 1.5`（包住 2.3R 宽的头图，还留出一圈呼吸位 —— `GM-snake-50` 从 1.25 放大）
 * + 这个固定像素。
 * 固定像素而不是「按身宽比例」：手机竖屏 zoom 大时按比例会胖出一大圈，拉远了又贴太紧。
 */
const SHIELD_PAD_PX = 8;
const SNAKE_COLORS = ['#4ade80', '#60a5fa', '#f472b6', '#fbbf24', '#a78bfa', '#34d399'];
/**
 * 皮肤资源查找：manifest 里 `food` / `items` 是「档位/道具 key → asset_id」，
 * 拿到 asset_id 再取已预解码的图。**不是**用 `food.small` 这种字符串，
 * 因为同一个 key 在不同资源包里指向不同资源，只有 id 唯一。
 * 取不到图就回退矢量绘制，画面不会缺口。
 */
const GAME_SLUG = 'snake';
/**
 * 团队模式的队伍配色：同一队伍所有蛇用同一个颜色，方便一眼分清敌我。
 * 队伍名与服务端 games/snake/teams.ts 保持一致（红/蓝/黄/绿/紫/橙）。
 */
const TEAM_COLORS: Record<string, string> = {
  红队: '#ef4444',
  蓝队: '#3b82f6',
  黄队: '#eab308',
  绿队: '#22c55e',
  紫队: '#a855f7',
  橙队: '#f97316',
};
/** 队伍配色回退：服务端出现未知队名时按顺序取色 */
const TEAM_FALLBACK_COLORS = Object.values(TEAM_COLORS);

/** 未知队名的稳定序号（同名永远同色） */
function teamColorIndex(team: string): number {
  let h = 0;
  for (let i = 0; i < team.length; i++) h = (h * 31 + team.charCodeAt(i)) >>> 0;
  return h;
}

/** #rrggbb → 与白色混合 `t`（0..1）后的颜色（用于头部高光） */
import {
  TAU,
  ZOOM_MIN,
  ZOOM_MAX,
  CAM_LAG,
  SMOOTH_LAG,
  TOUCH_DEAD_ZONE,
  CAM_EDGE_OVERSCAN,
  DPR_MAX,
  FRAME_BUDGET_MS,
  TARGET_FRAME_MS,
  VIEW_MARGIN,
  snakeRenderScale,
  snakeControlsLayout,
  type WorldRect,
  snakeMinimapLayout,
  minimapPoint,
  snakeMinimapSelfPoint,
  rankTopSnakes,
  snakeColorSlots,
  snakeViewport,
  clipSnakeSegments,
  clipSnakeSegmentRanges,
  joystickAngle,
  joystickKnobOffset,
} from './sceneMath';

// 纯几何函数与常量继续从这里导出：外部（测试/其他模块）的导入路径不变
export * from './sceneMath';

interface Camera {
  x: number;
  y: number;
}


interface DispSnake {
  x: number;
  y: number;
  angle: number;
  pts: [number, number][];
}


export default class Scene2DSnake {
  logic: LogicSnake;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  inited = false;
  dpr = 1;
  cssW = 800;
  cssH = 600;
  zoom = 1;

  private state: SnakeView;
  private cam: Camera = { x: 1800, y: 1300 };
  private camInited = false;
  private raf = 0;
  private ro: ResizeObserver | null = null;
  private lastFrame = 0;
  /** 帧率节流用：上一次 rAF 的时间戳与累加器 */
  private lastLoopAt = 0;
  private frameAccum = 0;
  private startedAt = 0;
  /** 远端蛇的平滑显示状态 */
  private disp = new Map<string, DispSnake>();
  /** 蛇身/榜单圆点的稳定配色槽位（按玩家 id 首次出现顺序，GM-snake-23） */
  private colorSlots = new Map<string, number>();
  /** 食物/道具预渲染精灵：按 (类型, 半径) 缓存，避免每帧为每颗画多层圆 */
  private foodSprites = new Map<string, { canvas: HTMLCanvasElement; size: number }>();
  /**
   * 头圈护盾的**出现系数**（0~1，`GM-snake-49`）：只有半径需要过渡，圆心就是蛇头。
   *
   * 圆心不再平滑：圈跟着头走，一旦滞后就会拖在头后面（快速移动 / 加速时最明显）。
   * 半径从 0.2 撑到 1（τ=60ms），生效瞬间是「圈从头上扩散出来」而不是凭空出现。
   */
  private shieldScales = new Map<string, number>();
  /** 上一次看到的重生计数：变了说明整条蛇瞬移，镜头要直接对齐（-1 = 还没见过） */
  private lastRespawns = -1;
  /** 边界内辉光的四条渐变条：null=还没建，undefined=当前环境建不了（无 document） */
  private glowSprites: Record<'left' | 'right' | 'top' | 'bottom', HTMLCanvasElement> | null | undefined = null;
  /** 指针坐标缓存：pointermove 不再每次读 getBoundingClientRect 触发强制布局 */
  private rectCache: { left: number; top: number } | null = null;
  /** DOM UI 层 */
  private ui: SnakeUi | null = null;
  /** 按住加速的 pointerId（松手/取消时收到同一个 id 才停） */
  private boostPointerId: number | null = null;
  /** 当前渲染缩放（DPR 上限）：掉帧时自动下调，恢复后回升 */
  private renderScale = DPR_MAX;
  /** 刘海屏顶部安全区（px）：全屏对局里画布顶边 = 屏幕顶边，DOM 控件要给状态栏/刘海让位 */
  private safeTop = 0;
  /** 上一帧到本帧的间隔（ms）：用来判断是否掉帧 */
  private lastFrameGap = 0;
  /** 连续掉帧 / 连续流畅的帧数（自适应分辨率的迟滞计数） */
  private slowFrames = 0;
  private fastFrames = 0;
  /** 路径裁剪用的复用缓冲：避免每帧新建段数组 */
  private segRanges: number[] = [];
  /** 昵称索引：避免每条蛇每帧都线性查 players */
  private nameMap = new Map<string, string>();
  /** 存活蛇 id 集合（复用，避免每帧新建） */
  private aliveIds = new Set<string>();
  /** DOM HUD 层（排行榜 / buff / 小地图 / 摇杆 / 弹框 / 帧率）：拆到 sceneHud.ts */
  private hud = new SnakeHud();

  // 输入状态（全部是屏幕坐标，与镜头/世界无关）
  /** 正在拖摇杆的那根手指 */
  private joyPointerId: number | null = null;
  /** 手指当前位置（决定手柄偏移；松手置 null → 手柄回中） */
  private joyKnob: { x: number; y: number } | null = null;
  /** 触屏按下点：移动超过死区才真正开始瞄准 */
  private touchStart: { x: number; y: number } | null = null;
  private touchLocked = false;

  private onKey = (e: KeyboardEvent) => {
    this.handleKey(e);
  };
  /**
   * 键盘松手：加速是「按住」语义，keydown 加速、keyup 必须减速。
   * 之前只监听 keydown，松手没有任何处理 → 按下加速后就一直加速，
   * 直到身长耗尽或死亡。
   */
  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space' || e.key === 'Shift') this.logic.setBoost(false);
  };
  /** 切窗口 / 失焦：强制释放加速，避免回来时蛇还在全速跑 */
  private onBlur = () => this.logic.setBoost(false);
  private onResize = () => this.resize();
  private onCanvasDown = (e: PointerEvent) => this.handleCanvasDown(e);
  private onCanvasMove = (e: PointerEvent) => this.handleCanvasMove(e);
  private onContextMenu = (e: Event) => e.preventDefault();

  private onJoyDown = (e: PointerEvent) => this.handleJoyDown(e);
  private onJoyMove = (e: PointerEvent) => this.handleJoyMove(e);
  private onJoyUp = (e: PointerEvent) => this.handleJoyUp(e);
  private onBoostDown = (e: PointerEvent) => this.handleBoostDown(e);
  private onBoostUp = (e: PointerEvent) => this.handleBoostUp(e);

  constructor(canvas: HTMLCanvasElement, logic: LogicSnake) {
    this.canvas = canvas;
    this.logic = logic;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.state = logic.view();
    logic.on('state', (s: SnakeView) => { this.state = s; });
  }

  async init() {
    if (this.inited) return;
    this.inited = true;
    this.startedAt = performance.now();
    this.canvas.style.touchAction = 'none';
    (this.canvas.style as any).webkitUserSelect = 'none';
    this.buildUi();

    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.canvas.addEventListener('pointerdown', this.onCanvasDown);
    this.canvas.addEventListener('pointermove', this.onCanvasMove);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(this.canvas);
    }
    this.resize();
    this.loop();
  }

  dispose() {
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.canvas.removeEventListener('pointerdown', this.onCanvasDown);
    this.canvas.removeEventListener('pointermove', this.onCanvasMove);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    this.ro?.disconnect();
    this.ro = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.ui?.root.remove();
    this.ui = null;
    this.foodSprites.clear();
    this.shieldScales.clear();
    this.rectCache = null;
    this.inited = false;
    this.joyPointerId = null;
    this.joyKnob = null;
    this.touchStart = null;
    this.touchLocked = false;
  }

  // ===== DOM UI 构建 =====
  private buildUi() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string) => {
      const node = document.createElement(tag);
      node.className = cls;
      return node;
    };
    const root = el('div', 'snake-dom-ui');
    const hud = el('div', 'snake-hud');
    const hudMode = el('div', 'snake-hud-mode');
    const hudScores = el('div', 'snake-hud-scores');
    // 顶部显示**全游戏今日最高分**（GM-snake-46）：玩家自己的分数在下面的榜单里，
    // 顶部留一个「今天最高到过多少」的目标值。
    const hudBestLabel = el('span', 'snake-hud-best-label');
    hudBestLabel.textContent = '今日最高';
    const hudScore = el('span', 'snake-hud-score');
    hudScores.append(hudBestLabel, hudScore);
    const hudPlayers = el('div', 'snake-hud-players');
    // buff 状态条（GM-snake-45）：加速 / 磁吸 / 无敌 改成排行榜下方的文字牌，
    // 不再在蛇身上叠半透明光环（那东西在深色地图上反而看不清，还挡蛇头）
    const buffs = el('div', 'snake-buffs');
    hud.append(hudMode, hudScores, hudPlayers, buffs);

    const minimap = el('div', 'snake-minimap');
    const minimapDot = el('div', 'snake-minimap-dot');
    minimap.appendChild(minimapDot);

    const boost = el('div', 'snake-boost');
    const boostRing = el('div', 'snake-boost-ring');
    const boostIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    boostIcon.setAttribute('viewBox', '0 0 24 24');
    boostIcon.setAttribute('class', 'snake-boost-icon');
    boostIcon.setAttribute('aria-hidden', 'true');
    // 闪电：上尖下宽的折线形，填充用 currentColor 跟随按钮状态色
    const bolt = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    bolt.setAttribute('d', 'M13.4 2 5.6 13.1h4.3L9.4 22l8.2-11.4h-4.6L13.4 2Z');
    bolt.setAttribute('fill', 'currentColor');
    boostIcon.appendChild(bolt);
    boost.append(boostRing, boostIcon);

    const joystick = el('div', 'snake-joystick');
    const joyBase = el('div', 'snake-joy-base');
    const joyKnob = el('div', 'snake-joy-knob');
    joystick.append(joyBase, joyKnob);

    const hint = el('div', 'snake-hint');
    hint.textContent = '左下摇杆控方向 · 鼠标/WASD 亦可 · 右下加速';

    const overlay = el('div', 'snake-overlay');
    const death = el('div', 'snake-death');
    const deathScore = el('div', 'snake-death-score');
    const deathActions = el('div', 'snake-death-actions');
    const deathRespawn = el('button', 'snake-death-btn primary');
    deathRespawn.textContent = '重生';
    const deathExit = el('button', 'snake-death-btn');
    deathExit.textContent = '退出';
    deathActions.append(deathRespawn, deathExit);
    const deathTitle = el('div', 'snake-death-title');
    deathTitle.textContent = '已出局';
    const deathNote = el('div', 'snake-death-note');
    deathNote.textContent = '分数已记入排行榜';
    death.append(deathTitle, deathScore, deathNote, deathActions);

    root.append(hud, minimap, boost, joystick, hint, overlay, death);

    // 帧率诊断浮层：URL 带 ?fps=1 才显示，方便在真机上核对帧率/画质档位
    let fps: HTMLDivElement | null = null;
    try {
      if (new URLSearchParams(window.location.search).get('fps') === '1') {
        fps = el('div', 'snake-fps');
        fps.textContent = 'fps --';
        root.appendChild(fps);
      }
    } catch { /* ignore */ }

    parent.appendChild(root);
    this.ui = {
      root, hud, hudMode, hudScore, hudPlayers, buffs,
      minimap, minimapDot, boost, boostRing, boostIcon,
      joystick, joyBase, joyKnob, hint, overlay,
      death, deathScore, deathNote, deathRespawn, deathExit, fps,
    };

    joystick.addEventListener('pointerdown', this.onJoyDown);
    joystick.addEventListener('pointermove', this.onJoyMove);
    joystick.addEventListener('pointerup', this.onJoyUp);
    joystick.addEventListener('pointercancel', this.onJoyUp);
    joystick.addEventListener('pointerleave', this.onJoyUp);
    boost.addEventListener('pointerdown', this.onBoostDown);
    boost.addEventListener('pointerup', this.onBoostUp);
    boost.addEventListener('pointercancel', this.onBoostUp);
    deathRespawn.addEventListener('click', () => {
      this.deathReset();
      this.logic.respawn();
    });
    deathExit.addEventListener('click', () => {
      this.deathReset();
      this.logic.exit();
    });
  }

  private deathReset() {
    this.joyPointerId = null;
    this.joyKnob = null;
    this.touchStart = null;
    this.touchLocked = false;
  }

  // ===== 布局 =====
  private resize() {
    if (!this.inited) return;
    const rect = this.canvas.getBoundingClientRect();
    this.cssW = Math.max(1, Math.round(rect.width || 800));
    this.cssH = Math.max(1, Math.round(rect.height || 600));
    this.rectCache = { left: rect.left, top: rect.top };
    this.dpr = Math.min(this.renderScale, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    this.foodSprites.clear();
    this.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min(this.cssW / 900, this.cssH / 720)));
    this.layoutUi();
  }

  /**
   * 自适应分辨率：低端机 / 大屏设备上全屏 canvas 的光栅化是主要开销，
   * 掉帧时把渲染缩放降一档（DPR_MAX 1.5 → 1.25 → 1.0），
   * 帧率恢复后再逐步升回去。迟滞计数避免来回抖动。
   *
   * 下限是 1.0：位图永远不小于 CSS 显示尺寸（不然就是拉伸插值的"糊"）。
   */
  private checkQuality() {
    const gap = this.lastFrameGap;
    if (gap > FRAME_BUDGET_MS) {
      this.slowFrames++;
      this.fastFrames = 0;
    } else if (gap > 0 && gap < FRAME_BUDGET_MS - 2) {
      this.fastFrames++;
      this.slowFrames = 0;
    }
    const next = snakeRenderScale(this.renderScale, this.slowFrames, this.fastFrames);
    if (next !== this.renderScale) {
      this.renderScale = next;
      this.slowFrames = 0;
      this.fastFrames = 0;
      this.resize();
    }
  }

  /** DOM 控件的尺寸/位置依赖画布尺寸，resize 时放一次；位置连续变化的部分每帧写 transform */
  private layoutUi() {
    const ui = this.ui;
    if (!ui) return;
    this.measureSafeTop();
    const { boost, joy } = snakeControlsLayout(this.cssW, this.cssH);
    const m = snakeMinimapLayout(this.cssW, this.cssH, this.safeTop);
    Object.assign(ui.joystick.style, {
      left: `${joy.x - joy.r}px`, top: `${joy.y - joy.r}px`,
      width: `${joy.r * 2}px`, height: `${joy.r * 2}px`,
    });
    Object.assign(ui.boost.style, {
      left: `${boost.x - boost.r}px`, top: `${boost.y - boost.r}px`,
      width: `${boost.r * 2}px`, height: `${boost.r * 2}px`,
    });
    Object.assign(ui.minimap.style, {
      left: `${m.x}px`, top: `${m.y}px`, width: `${m.w}px`, height: `${m.h}px`,
    });
    // 玩家/聊天抽屉要落在小地图下方：把地图底边暴露成 CSS 变量（只在 resize 时写一次）
    document.documentElement.style.setProperty('--snake-minimap-bottom', `${m.y + m.h}px`);
  }

  /**
   * 读一次刘海屏顶部安全区高度。
   * CSS env() 只能在样式里用，这里用一个 height:env(...) 的探针把它量成像素，
   * 免得为了一个数值在 JS 里硬编码机型。resize 时读一次即可，不算热点。
   */
  private measureSafeTop() {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;'
      + 'height:env(safe-area-inset-top, 0px);pointer-events:none;visibility:hidden';
    document.body.appendChild(probe);
    this.safeTop = Math.round(probe.getBoundingClientRect().height) || 0;
    probe.remove();
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    if (!this.lastLoopAt) {
      this.lastLoopAt = now;
      this.render();
      return;
    }
    let delta = now - this.lastLoopAt;
    this.lastLoopAt = now;
    // 切后台再回来时不要"补帧"，直接丢掉这一段
    if (delta > 250) delta = TARGET_FRAME_MS;
    this.frameAccum += delta;
    if (this.frameAccum < TARGET_FRAME_MS) return;
    this.frameAccum = Math.max(0, this.frameAccum - TARGET_FRAME_MS);
    this.render();
  };

  // ===== 输入 =====
  private handleKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement | null;
    const tag = el?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable) return;

    if (e.code === 'Space' || e.key === 'Shift') {
      e.preventDefault();
      // 按住生效：keydown 加速、keyup（onKeyUp）减速。
      // 键盘自动重复会多次触发 keydown，Logic.setBoost 内部按值去重，不会重复发包。
      this.logic.setBoost(true);
      return;
    }
    const map: Record<string, 'up' | 'down' | 'left' | 'right'> = {
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
      w: 'up', W: 'up', s: 'down', S: 'down', a: 'left', A: 'left', d: 'right', D: 'right',
    };
    const dir = map[e.key];
    if (!dir) return;
    e.preventDefault();
    this.logic.aimDir(dir);
  }

  private joystick() {
    return snakeControlsLayout(this.cssW, this.cssH).joy;
  }

  private pointerXY(e: PointerEvent) {
    const r = this.rectCache;
    return r
      ? { x: e.clientX - r.left, y: e.clientY - r.top }
      : { x: e.clientX - this.canvas.getBoundingClientRect().left, y: e.clientY - this.canvas.getBoundingClientRect().top };
  }

  /** 摇杆角度 → 目标朝向（因），蛇怎么走是果；摇杆手柄不读这个角度 */
  private aimFromJoystick(px: number, py: number) {
    const angle = joystickAngle(this.joystick(), px, py);
    if (angle !== null) this.logic.aim(angle);
  }

  /** 鼠标：以屏幕中心为固定参考点给绝对朝向；小地图区域跳过，避免误改方向 */
  private aimFromPointer(px: number, py: number) {
    const m = snakeMinimapLayout(this.cssW, this.cssH, this.safeTop);
    if (px >= m.x - 8 && px <= m.x + m.w + 8 && py >= m.y - 8 && py <= m.y + m.h + 8) return;
    const dx = px - this.cssW / 2;
    const dy = py - this.cssH / 2;
    if (Math.hypot(dx, dy) < 24) return;
    this.logic.aim(Math.atan2(dy, dx));
  }

  private handleCanvasDown(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    this.rectCache = { left: rect.left, top: rect.top };
    if (e.pointerType === 'mouse') {
      const { x, y } = this.pointerXY(e);
      this.aimFromPointer(x, y);
    }
    // 触屏的控制全部交给 DOM 摇杆/加速按钮，画布空白触摸不改方向
  }

  private handleCanvasMove(e: PointerEvent) {
    if (e.pointerType !== 'mouse') return;
    const { x, y } = this.pointerXY(e);
    this.aimFromPointer(x, y);
  }

  private handleJoyDown(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    this.rectCache = { left: rect.left, top: rect.top };
    e.preventDefault();
    e.stopPropagation();
    this.joyPointerId = e.pointerId;
    this.touchStart = { x: e.clientX, y: e.clientY };
    this.touchLocked = false;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    // 按下即让手柄跟手（鼠标点击摇杆也能立即指向）
    const { x, y } = this.pointerXY(e);
    const j = this.joystick();
    if (Math.hypot(x - j.x, y - j.y) >= TOUCH_DEAD_ZONE) {
      this.touchLocked = true;
      this.joyKnob = { x, y };
      this.aimFromJoystick(x, y);
    }
  }

  private handleJoyMove(e: PointerEvent) {
    if (this.joyPointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    if (!this.touchLocked && this.touchStart) {
      const d = Math.hypot(e.clientX - this.touchStart.x, e.clientY - this.touchStart.y);
      if (d < TOUCH_DEAD_ZONE) return;
      this.touchLocked = true;
    }
    const { x, y } = this.pointerXY(e);
    this.joyKnob = { x, y };
    this.aimFromJoystick(x, y);
  }

  private handleJoyUp(e: PointerEvent) {
    if (this.joyPointerId !== null && e.pointerId !== this.joyPointerId) return;
    // 松手：手柄回中（knob=null），但蛇保持最后的目标朝向继续前进
    this.joyPointerId = null;
    this.joyKnob = null;
    this.touchStart = null;
    this.touchLocked = false;
  }

  /** 加速键：按下即加速，松开（或指针离开/取消）立即停 —— 无 CD */
  private handleBoostDown(e: PointerEvent) {
    e.preventDefault();
    e.stopPropagation();
    this.boostPointerId = e.pointerId;
    (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
    this.logic.setBoost(true);
  }

  private handleBoostUp(e: PointerEvent) {
    if (this.boostPointerId !== null && e.pointerId !== this.boostPointerId) return;
    this.boostPointerId = null;
    this.logic.setBoost(false);
  }

  // ===== 坐标换算（世界 → 屏幕） =====
  private sx(wx: number) {
    return (wx - this.cam.x) * this.zoom + this.cssW / 2;
  }

  private sy(wy: number) {
    return (wy - this.cam.y) * this.zoom + this.cssH / 2;
  }

  // ===== 渲染 =====
  private render() {
    if (!this.inited) return;
    const ctx = this.ctx;
    const now = performance.now();
    const dt = this.lastFrame ? Math.min(64, now - this.lastFrame) : 16;
    this.lastFrameGap = this.lastFrame ? now - this.lastFrame : 0;
    this.lastFrame = now;
    this.checkQuality();

    // 每帧重新取视图：本地预测按"距快照经过的时间"前推，必须逐帧算才顺滑。
    // 快照在 view() 里消化（GM-snake-49：socket 回调只登记、不处理），
    // 所以「重生」的检测也放到这里 —— `on('state')` 不再逐帧触发。
    this.state = this.logic.view();
    const meNow = this.state.snakes.find(x => x.mine);
    const respawnsNow = meNow?.respawns ?? 0;
    if (meNow && this.lastRespawns >= 0 && respawnsNow !== this.lastRespawns) this.camInited = false;
    this.lastRespawns = respawnsNow;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.updateCamera(dt);
    this.smoothRemote(dt);

    const view = snakeViewport(
      this.cam, this.cssW, this.cssH, this.zoom,
      this.state.w, this.state.h, VIEW_MARGIN,
    );
    this.drawWorld(view);
    this.drawFood(now, view);
    this.drawSnakes(now, view, dt);

    // UI 在同一个 rAF 里更新：连续量每帧写 transform/opacity，静态内容按脏检查写
    this.syncUi(now);
  }

  /**
   * 把镜头中心钳在"视野不越出世界太多"的范围内。
   *
   * 与旧版的区别：允许越过边界 CAM_EDGE_OVERSCAN 个世界像素。
   * 蛇贴墙时墙线会落在屏幕内侧而不是压在屏幕边缘上，
   * 小地图和排行榜盖住的部分就少了，红色死亡区也看得见。
   */
  private clampCam(p: Camera): Camera {
    const halfW = this.cssW / (2 * this.zoom);
    const halfH = this.cssH / (2 * this.zoom);
    const { w, h } = this.state;
    // 余量按视野比例封顶：小屏上不能探太多出去，否则蛇离墙太远反而不直观
    const over = Math.min(CAM_EDGE_OVERSCAN, halfW * 0.4, halfH * 0.4);
    const minX = halfW - over;
    const maxX = w - halfW + over;
    const minY = halfH - over;
    const maxY = h - halfH + over;
    // 世界比视野（含余量）还小的时候居中，不做钳制
    const x = minX >= maxX ? w / 2 : Math.min(Math.max(p.x, minX), maxX);
    const y = minY >= maxY ? h / 2 : Math.min(Math.max(p.y, minY), maxY);
    return { x, y };
  }

  private updateCamera(dt: number) {
    const me = this.state.snakes.find(s => s.mine);
    if (!me) {
      if (!this.camInited) {
        this.cam = this.clampCam({ x: this.state.w / 2, y: this.state.h / 2 });
        this.camInited = true;
      }
      return;
    }
    const target = this.clampCam({ x: me.x, y: me.y });
    if (!this.camInited) {
      this.cam = target;
      this.camInited = true;
      return;
    }
    const k = Math.min(1, dt / CAM_LAG);
    this.cam.x += (target.x - this.cam.x) * k;
    this.cam.y += (target.y - this.cam.y) * k;
    this.cam = this.clampCam(this.cam);
  }

  /**
   * 远端蛇：蛇头位置与朝向做缓动（20Hz → 60fps 更顺滑）。
   *
   * **身体折线不再在这里插值** —— Logic 层已经为远端蛇维护了连续的本地路径
   * （每帧自己往前推，尾巴贴着身体连续滑动）。若这里再按点索引向快照目标
   * 插值，会把这层连续性抹掉，尾巴又变成"每 50ms 跳一格"。
   */
  private smoothRemote(dt: number) {
    const k = Math.min(1, dt / SMOOTH_LAG);
    for (const s of this.state.snakes) {
      if (s.mine) continue;
      const cur = this.disp.get(s.id);
      if (!cur) {
        this.disp.set(s.id, { x: s.x, y: s.y, angle: s.angle, pts: s.pts.map(p => [p[0], p[1]] as [number, number]) });
        continue;
      }
      if (!s.alive) continue;
      cur.x += (s.x - cur.x) * k;
      cur.y += (s.y - cur.y) * k;
      cur.angle = cur.angle + shortestArc(cur.angle, s.angle) * k;
      // 身体：直接采用 Logic 给的连续路径。
      // 点数会随本地路径推进而变，所以按长度重建会让整条蛇每帧闪一下 ——
      // 这里改成"就地复用数组、长度变了就补齐/截断"。
      const pts = cur.pts;
      const n = Math.min(pts.length, s.pts.length);
      for (let i = 0; i < n; i++) {
        pts[i][0] = s.pts[i][0];
        pts[i][1] = s.pts[i][1];
      }
      if (pts.length < s.pts.length) {
        for (let i = pts.length; i < s.pts.length; i++) pts.push([s.pts[i][0], s.pts[i][1]]);
      } else if (pts.length > s.pts.length) {
        pts.length = s.pts.length;
      }
    }
    // 回收已经离场的蛇：复用同一个 Set（clear + 重新填），避免每帧新建数组/集合
    this.aliveIds.clear();
    for (const s of this.state.snakes) this.aliveIds.add(s.id);
    if (this.disp.size !== this.aliveIds.size) {
      for (const id of [...this.disp.keys()]) if (!this.aliveIds.has(id)) this.disp.delete(id);
    }
  }

  private drawWorld(view: WorldRect) {
    const ctx = this.ctx;
    const { w, h } = this.state;
    const x0 = this.sx(0);
    const y0 = this.sy(0);
    const x1 = this.sx(w);
    const y1 = this.sy(h);

    // 先整屏铺"世界外"底色，再在世界矩形上铺"世界内"底色：
    // 两次填充覆盖全屏，没有重叠区域，比"全屏 + 4 块世界外矩形"少 3 次大面积填充。
    ctx.fillStyle = OUTSIDE;
    ctx.fillRect(0, 0, this.cssW, this.cssH);
    if (x1 > 0 && y1 > 0 && x0 < this.cssW && y0 < this.cssH) {
      ctx.fillStyle = BG;
      ctx.fillRect(
        Math.max(0, x0), Math.max(0, y0),
        Math.min(this.cssW, x1) - Math.max(0, x0),
        Math.min(this.cssH, y1) - Math.max(0, y0),
      );
    }

    const step = 100;
    const left = view.x0;
    const right = view.x1;
    const top = view.y0;
    const bottom = view.y1;

    ctx.lineWidth = 1;
    ctx.strokeStyle = GRID;
    ctx.beginPath();
    for (let gx = Math.max(0, Math.floor(left / step) * step); gx <= Math.min(w, right); gx += step) {
      const x = Math.round(this.sx(gx)) + 0.5;
      ctx.moveTo(x, Math.max(0, y0));
      ctx.lineTo(x, Math.min(this.cssH, y1));
    }
    for (let gy = Math.max(0, Math.floor(top / step) * step); gy <= Math.min(h, bottom); gy += step) {
      const y = Math.round(this.sy(gy)) + 0.5;
      ctx.moveTo(Math.max(0, x0), y);
      ctx.lineTo(Math.min(this.cssW, x1), y);
    }
    ctx.stroke();

    ctx.strokeStyle = GRID_STRONG;
    ctx.beginPath();
    for (let gx = Math.max(0, Math.floor(left / 500) * 500); gx <= Math.min(w, right); gx += 500) {
      const x = Math.round(this.sx(gx)) + 0.5;
      ctx.moveTo(x, Math.max(0, y0));
      ctx.lineTo(x, Math.min(this.cssH, y1));
    }
    for (let gy = Math.max(0, Math.floor(top / 500) * 500); gy <= Math.min(h, bottom); gy += 500) {
      const y = Math.round(this.sy(gy)) + 0.5;
      ctx.moveTo(Math.max(0, x0), y);
      ctx.lineTo(Math.min(this.cssW, x1), y);
    }
    ctx.stroke();

    // 边界内辉光：四面各贴一条"靠墙最亮、向场内渐隐"的渐变条，
    // 让玩家在远处就能看出墙在哪（撞墙即死，得有个明显的危险区提示）。
    // 渐变做成 64px 的小 sprite 一次性缓存，每帧只是 4 次 drawImage，不建 gradient 对象。
    const glow = this.edgeGlowSprites();
    if (glow) {
      const t = Math.max(12, Math.min(30, Math.round(Math.min(this.cssW, this.cssH) * 0.045)));
      const gx0 = Math.max(0, x0);
      const gy0 = Math.max(0, y0);
      const gx1 = Math.min(this.cssW, x1);
      const gy1 = Math.min(this.cssH, y1);
      if (gx1 > gx0 && gy1 > gy0) {
        if (x0 > -t && x0 < this.cssW) ctx.drawImage(glow.left, x0, gy0, t, gy1 - gy0);
        if (x1 > 0 && x1 < this.cssW + t) ctx.drawImage(glow.right, x1 - t, gy0, t, gy1 - gy0);
        if (y0 > -t && y0 < this.cssH) ctx.drawImage(glow.top, gx0, y0, gx1 - gx0, t);
        if (y1 > 0 && y1 < this.cssH + t) ctx.drawImage(glow.bottom, gx0, y1 - t, gx1 - gx0, t);
      }
    }

    ctx.strokeStyle = BORDER;
    ctx.lineWidth = 2;
    ctx.strokeRect(x0 + 1, y0 + 1, x1 - x0 - 2, y1 - y0 - 2);
  }

  /**
   * 边界内辉光用的四条渐变条（左/右/上/下），只在首次绘制时建一次。
   * 每条都是 64px 的单向渐变再按需拉伸：alpha 沿墙的法线方向线性衰减，
   * 拉伸后依然是同一条渐变，与边界长度/厚度无关。
   */
  private edgeGlowSprites() {
    if (this.glowSprites !== null) return this.glowSprites || undefined;
    if (typeof document === 'undefined') {
      this.glowSprites = undefined;
      return undefined;
    }
    const build = (horizontal: boolean, fromOuter: boolean) => {
      const n = 64;
      const c = document.createElement('canvas');
      c.width = horizontal ? n : 1;
      c.height = horizontal ? 1 : n;
      const g = c.getContext('2d');
      if (!g) return c;
      const grad = horizontal ? g.createLinearGradient(0, 0, n, 0) : g.createLinearGradient(0, 0, 0, n);
      const stops: [number, string][] = [
        [0, `rgba(${BORDER_GLOW_RGB},${fromOuter ? 0.52 : 0})`],
        [0.35, `rgba(${BORDER_GLOW_RGB},${fromOuter ? 0.18 : 0.18})`],
        [1, `rgba(${BORDER_GLOW_RGB},${fromOuter ? 0 : 0.52})`],
      ];
      for (const [at, color] of stops) grad.addColorStop(at, color);
      g.fillStyle = grad;
      g.fillRect(0, 0, c.width, c.height);
      return c;
    };
    this.glowSprites = {
      left: build(true, true),
      right: build(true, false),
      top: build(false, true),
      bottom: build(false, false),
    };
    return this.glowSprites;
  }

  /** 食物三层圆只画一次到精灵，之后每帧一次 drawImage */
  private getFoodSprite(kind: number, radius: number, tier: number): { canvas: HTMLCanvasElement; size: number } | null {
    if (typeof document === 'undefined') return null;
    const assetId = this.foodAssetOf(kind, tier);
    // 换主题（asset_id 变）后缓存键跟着变，不用手动清缓存
    const key = `${kind}:${radius}:${tier}:${assetId || '-'}`;
    let s = this.foodSprites.get(key);
    if (!s) {
      const built = buildFoodSprite({
        kind, radius, tier, assetId, scale: this.zoom, dpr: this.dpr,
        image: this.skinImage(assetId),
      });
      if (!built) return null;
      s = built;
      this.foodSprites.set(key, s);
    }
    return s;
  }

  /** 该拾取物对应的皮肤资源 id；没有配图返回 ''（走矢量绘制） */
  private foodAssetOf(kind: number, tier: number): string {
    if (kind === SNAKE_KIND_CORPSE) return equippedAsset(GAME_SLUG, 'corpse');
    if (kind === SNAKE_KIND_FOOD) return foodAssetId(GAME_SLUG, foodTierOf(tier));
    const key = SNAKE_ITEM_KEYS[kind];
    return key ? itemAssetId(GAME_SLUG, key) : '';
  }

  /** 皮肤图（已预加载）；未加载/不存在时返回 null */
  private skinImage(assetId: string | null | undefined): HTMLImageElement | null {
    return assetId ? assetImage(GAME_SLUG, assetId) : null;
  }

  private drawFood(now: number, view: WorldRect) {
    const ctx = this.ctx;
    // 普通食物轻微脉动，道具脉动更明显（要一眼看见）
    const foodPulse = 1 + 0.05 * (0.5 + 0.5 * Math.sin(now / 300));
    const itemPulse = 1 + 0.12 * (0.5 + 0.5 * Math.sin(now / 220));
    for (const f of this.state.food) {
      const sprite = this.getFoodSprite(f.k, f.r, f.t ?? 0);
      if (!sprite) continue;
      const rr = f.r * this.zoom;
      if (f.x < view.x0 - rr || f.x > view.x1 + rr || f.y < view.y0 - rr || f.y > view.y1 + rr) continue;
      const isItem = f.k === SNAKE_KIND_MAGNET || f.k === SNAKE_KIND_STAR;
      const size = sprite.size * (isItem ? itemPulse : foodPulse);
      const half = size / 2;
      ctx.drawImage(sprite.canvas, this.sx(f.x) - half, this.sy(f.y) - half, size, size);
    }
  }

  /**
   * 身体贴图：按弧长逐节贴整张图，**圆贴图直接叠圆**（`GM-snake-44` 定稿方案）。
   *
   * 这是评审稿 `.review/snake-skin-chain.html` ②「弧长重采样」的对局实现：
   * - 锚点沿头部走过的路径按弧长取，节距 `2R × (1 − 18%)`；
   * - 每节只做两件事：平移到锚点、按切向旋转（切向取前后各 1.2R，折点不跳）；
   * - **从尾向头画**：靠头的一张压住靠尾的一张（前方覆盖后方）；
   * - 圆贴图直径 = 身宽，**不裁剪也不填色**，四角透明直接落在轮廓外。
   *
   * 为什么不用 `CanvasPattern` 描边：图案是屏幕坐标、不跟蛇身转，
   * 蛇只有 2R 宽 —— 96px 的贴图只被截到一小块，蛇一转向露出的那块就变了。
   *
   * 满幅贴图（熔岩/霓虹/默认）四角不透明，仍然裁到身宽带子里（`cell.clip`），
   * 否则方块按各自朝向旋转后会露出直角；圆形贴图不走裁剪 ——
   * 那圈扇贝边就是「一个个圆叠起来」本来的样子。
   *
   * 视口外的锚点直接跳过 —— 一局几十节 × 10 条蛇全画会掉帧。
   */
  private drawBodySkin(
    ctx: CanvasRenderingContext2D,
    pts: [number, number][],
    body: CanvasImageSource,
    alt: CanvasImageSource | null,
    view: WorldRect,
    cell: SkinCell,
  ) {
    const worldR = this.state.radius;
    // 切向取前后各 1.2 个身宽：折点处不会整段跳（画面抖动的根因之一）
    const segs = bodySegments(pts, cell.step, alt ? 2 : 1, worldR * 1.2);
    if (!segs.length) return;

    // 正方形贴图：宽高都是 cell.size
    const w = cell.size * this.zoom;
    const h = w;
    const halfW = w / 2;
    const halfH = h / 2;
    const reach = cell.size;

    if (cell.clip) {
      // 只有满幅贴图才裁：方块的四角不会戳出轮廓，尾端也是圆的。
      // 半径传**世界坐标**的 r（下面的坐标会再乘一次 zoom）。
      const band = bodyBand(pts, worldR);
      if (band.length < 3) return;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(this.sx(band[0][0]), this.sy(band[0][1]));
      for (let i = 1; i < band.length; i++) ctx.lineTo(this.sx(band[i][0]), this.sy(band[i][1]));
      ctx.closePath();
      ctx.clip();
    }

    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i];
      if (s.x < view.x0 - reach || s.x > view.x1 + reach) continue;
      if (s.y < view.y0 - reach || s.y > view.y1 + reach) continue;
      const img = s.slot === 0 ? body : alt;
      if (!img) continue;
      ctx.save();
      ctx.translate(this.sx(s.x), this.sy(s.y));
      // 部件图约定「图像上方（-Y）对准前进方向」→ 高度那一边沿着蛇长
      ctx.rotate(s.angle + Math.PI / 2);
      ctx.drawImage(img, -halfW, -halfH, w, h);
      ctx.restore();
    }
    if (cell.clip) ctx.restore();
  }

  /**
   * 头圈护盾的出现系数（`GM-snake-49`）。
   *
   * 用户口径：「无敌罩还是改为只加在头部吧」—— 圈只包住蛇头，不再罩整条身体：
   * - 圆心 = 蛇头（不平滑，圈必须跟着头，不能拖在后面）；
   * - 半径 = 头的半径 + 固定像素（见 `SHIELD_PAD_PX`），与蛇长、朝向、45° 走位都无关，
   *   所以也就不存在「头跑到圈外」这件事；
   * - 只剩这个系数做过渡：生效时 0.2 → 1（τ=60ms），消失时直接删掉，下次重新扩散。
   */
  private shieldGrow(id: string, dt: number): number {
    const cur = this.shieldScales.get(id) ?? 0;
    const next = cur + (1 - cur) * (1 - Math.exp(-dt / 60));
    this.shieldScales.set(id, next);
    // 不从 0 起：第一帧是个点会闪一下，0.2 起步看着就是「从头上扩出来」
    return 0.2 + 0.8 * next;
  }

  /**
   * 尾巴贴图（`GM-snake-48` 重写旋转中心）。
   *
   * 老代码把画布原点放在**图心**（贴着尾尖）再旋转 —— 角度一变，靠身体那一端的接缝
   * 就横着扫过去，帝王这种长尾皮肤一转弯就看得到尾巴和身体错开一道缝，像在甩尾。
   * 现在原点放在**关节**（身体截断点 = 尾巴与身体的接缝），旋转钉在关节上：
   * 接缝严丝合缝，转弯时只有尾尖在甩，和身体一样流畅。见 `tailPose`。
   */
  private drawTailSkin(
    ctx: CanvasRenderingContext2D,
    pts: [number, number][],
    img: CanvasImageSource,
  ) {
    const R = this.state.radius;
    const pose = tailPose(pts, R, TAIL_SPAN * R);
    if (!pose) return;
    // 2.3 而不是 2.12：尾图是 64 画布里画 r=30 的圆（留 2px 透明边），
    // 放大一点才能盖满尾巴那一段，不露出后面的身体/背景
    const d = R * 2.3 * this.zoom;
    const off = pose.offset * this.zoom;
    const jx = this.sx(pose.x);
    const jy = this.sy(pose.y);
    // 图心 = 关节沿尾巴方向（朝尾尖）退 off；视口裁剪按图心算，别用关节
    const cx = jx - Math.cos(pose.angle) * off;
    const cy = jy - Math.sin(pose.angle) * off;
    if (cx < -d || cx > this.cssW + d || cy < -d || cy > this.cssH + d) return;
    ctx.save();
    ctx.translate(jx, jy);
    // 图像上方对准前进方向（朝头）；该局部系的 +y 因此指向尾尖
    ctx.rotate(pose.angle + Math.PI / 2);
    ctx.drawImage(img, -d / 2, off - d / 2, d, d);
    ctx.restore();
  }

  /** 刷新配色槽位：按玩家 id 首次出现顺序分配，已有 id 保留原槽位（GM-snake-23） */
  private syncColorSlots() {
    snakeColorSlots(this.colorSlots, this.state.snakes.map(s => s.id));
  }

  /** 取色：团队按队伍，无尽按玩家固定槽位（蛇身与榜单圆点共用，GM-snake-23） */
  private colorOf(snake: SnakeView['snakes'][number]): string {
    if (snake.team) {
      return TEAM_COLORS[snake.team]
        || TEAM_FALLBACK_COLORS[teamColorIndex(snake.team) % TEAM_FALLBACK_COLORS.length];
    }
    const slot = this.colorSlots.get(snake.id) ?? 0;
    return SNAKE_COLORS[slot % SNAKE_COLORS.length];
  }

  private drawSnakes(now: number, view: WorldRect, dt: number) {
    const ctx = this.ctx;
    const radius = this.state.radius * this.zoom;
    const margin = radius / this.zoom * 2;

    // 昵称索引：避免每条蛇每帧线性查 players
    this.nameMap.clear();
    for (const p of this.state.players) this.nameMap.set(p.id, p.nickname);

    // 配色槽位每帧刷新一次：按玩家 id 首次出现顺序，别人离场不会让自己的颜色变
    this.syncColorSlots();

    this.state.snakes.forEach((snake) => {
      // 死掉的蛇直接不画：死亡瞬间身体已经沿路径变成了残骸食物，
      // 再叠一层半透明的旧蛇身就是"残影"（残骸和尸体两条形状重叠，看着像没死透）。
      if (!snake.alive) return;
      // 团队模式按队伍取色（队友同色），无尽模式按玩家固定槽位取色
      const color = this.colorOf(snake);
      // 没装备（人机/游客）就用默认皮肤：四个部件都按这个 id 取图，
      // 否则默认皮肤被换成多段式时（头/尾/交替），空 skin 的蛇只有身体没有头尾。
      const skinId = snake.skin || defaultSkinAsset(GAME_SLUG);
      const disp = snake.mine ? null : this.disp.get(snake.id);
      const pts = disp ? disp.pts : snake.pts;
      if (!pts.length) return;

      // 有尾图的皮肤：身体截到尾巴前面，尾巴那一段**只有尾图**（GM-snake-40）
      const tailImg = assetTailImage(GAME_SLUG, skinId);
      const bodyPts = tailImg ? trimTail(pts, TAIL_SPAN * this.state.radius) : pts;
      const bodyImg = this.skinImage(skinId);
      const altImg = assetAltImage(GAME_SLUG, skinId);
      const headImg = assetHeadImage(GAME_SLUG, skinId);
      // 位图缓存 + 透明角填色（GM-snake-42）：每帧只是缩放一张已光栅化的图，
      // 身体贴图额外把四角的透明像素填成自身边缘色 —— 去掉描边后蛇身才不露缝
      const bodyBmp = skinTile(bodyImg);
      const altBmp = skinTile(altImg);
      const headBmp = skinTile(headImg);
      const tailBmp = skinTile(tailImg);
      // 一节贴图的尺寸（GM-snake-44）：圆贴图 = 身宽、不裁；满幅贴图放大 1.5 倍再裁。
      // 节距恒为 `2R × (1 − 18%)`，换皮肤不会改变身体的节数。
      const roundBody = skinIsRound(bodyImg);
      const cell = skinCell(this.state.radius, roundBody);

      const segCount = bodyPts.length >= 2 ? clipSnakeSegmentRanges(bodyPts, {
        x0: view.x0 - margin, y0: view.y0 - margin,
        x1: view.x1 + margin, y1: view.y1 + margin,
      }, this.segRanges) : 0;

      const head = pts[0];
      const hx = this.sx(head[0]);
      const hy = this.sy(head[1]);
      const headVisible = head[0] >= view.x0 - margin && head[0] <= view.x1 + margin
        && head[1] >= view.y0 - margin && head[1] <= view.y1 + margin
        && hx > -radius * 3 && hx < this.cssW + radius * 3
        && hy > -radius * 3 && hy < this.cssH + radius * 3;

      // GM-snake-42：不再先描一圈黑边、再描一层平均色底、最后加一道白色高光。
      // 身体就是「配置的那套皮肤」，贴图自己已经有描边/渐变/花纹，
      // 再套一层深色外圈只会让蛇变细一圈、颜色也被压暗。
      // 没有贴图（资源没配/还在解码）时才用玩家配色画一条纯色身体兜底。
      if (!bodyBmp && segCount) {
        ctx.beginPath();
        for (let s = 0; s < segCount; s++) {
          const from = Math.max(0, this.segRanges[s * 2] - 1);
          const to = Math.min(bodyPts.length - 1, this.segRanges[s * 2 + 1] + 1);
          if (to <= from) continue;
          ctx.moveTo(this.sx(bodyPts[from][0]), this.sy(bodyPts[from][1]));
          for (let i = from + 1; i <= to; i++) ctx.lineTo(this.sx(bodyPts[i][0]), this.sy(bodyPts[i][1]));
        }
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = color;
        ctx.lineWidth = radius * 2;
        ctx.stroke();
      }
      // 身体贴图：一张图 = 一节蛇身，沿路径逐节贴（所有皮肤类型同一条路，GM-snake-40）
      if (bodyBmp && segCount) {
        this.drawBodySkin(ctx, bodyPts, bodyBmp, altBmp, view, cell);
      }
      // 尾巴：画在身体之上、蛇头之前（身体已截短，这一段只有尾图）
      if (tailBmp) this.drawTailSkin(ctx, pts, tailBmp);

      // 加速 / 磁吸不再在蛇头上画半透明光环与吸附范围圈（GM-snake-45）：
      // 深色地图上那层半透明边太虚，还会把蛇头本身的颜色压暗；
      // 改成排行榜下方的 buff 文字牌（见 syncUi / renderBuffs）。

      if (headVisible) {
        const angle = disp ? disp.angle : snake.angle;
        // GM-snake-42：头也不再铺队伍色圆底、不再描一圈白边 —— 头就是配置的那张头图。
        // GM-snake-46：整套画法抽到 `head.ts`，皮肤预览用的是同一个函数，
        // 否则预览里糖果头还是旧样子（花纹贴图 + 眼睛靠下），跟对局对不上。
        drawSnakeHead(ctx, hx, hy, angle, {
          head: headBmp,
          body: bodyBmp,
          roundBody,
          spriteSize: cell.size * this.zoom,
          radius,
          accent: bodyImg ? skinAccent(bodyImg) : '#e2e8f0',
          fallbackColor: color,
        });

        // 无敌：只罩**蛇头**（`GM-snake-49` 按用户口径从整身改回头部）。
        // 圆心 = 蛇头、半径 = 头的一圈多 + 固定像素；圈的大小与蛇长/朝向无关，
        // 也就不会再出现「蛇头在圈外」。出生护盾与星星道具同一套视觉（同色同形）。
        if (snake.alive && (snake.star > 0 || snake.invincible > 0)) {
          const grow = this.shieldGrow(snake.id, dt);
          const cx = hx;
          const cy = hy;
          const pulse = 0.5 + 0.5 * Math.sin(now / 320);
          // GM-snake-50：1.25 → 1.5，圈再大一圈（头图外留出明显空隙，不贴着脖子）
          const rr = (this.state.radius * 1.5 * this.zoom + SHIELD_PAD_PX) * grow * (1 + 0.01 * pulse);
          // 内圈完全透明、越靠边越亮：整圆铺色会把蛇身糊成一片
          const g = ctx.createRadialGradient(cx, cy, rr * 0.55, cx, cy, rr);
          g.addColorStop(0, `rgba(${SHIELD_RGB},0)`);
          g.addColorStop(0.7, `rgba(${SHIELD_RGB},${(0.04 + 0.03 * pulse).toFixed(3)})`);
          g.addColorStop(0.94, `rgba(${SHIELD_RGB},${(0.16 + 0.08 * pulse).toFixed(3)})`);
          g.addColorStop(1, `rgba(${SHIELD_RGB},${(0.30 + 0.12 * pulse).toFixed(3)})`);
          ctx.beginPath();
          ctx.arc(cx, cy, rr, 0, TAU);
          ctx.fillStyle = g;
          ctx.fill();
          // 外面再压一条亮边：深色地图上单靠渐变边界发虚，得有一根清晰的线
          ctx.beginPath();
          ctx.arc(cx, cy, rr, 0, TAU);
          ctx.strokeStyle = `rgba(${SHIELD_RGB},${(0.38 + 0.18 * pulse).toFixed(3)})`;
          ctx.lineWidth = Math.max(1.5, 2.2 * this.zoom);
          ctx.stroke();
        } else {
          // 护盾消失：清掉系数，下次生效重新从 0.2 扩散
          this.shieldScales.delete(snake.id);
        }

        ctx.globalAlpha = 1;
        if (!snake.mine) {
          const name = this.nameMap.get(snake.id);
          if (name) {
            // 团队模式：名字前面挂队伍标签，方便一眼分清敌我
            const label = snake.team ? `[${snake.team}] ${name}` : name;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.font = '11px system-ui, sans-serif';
            ctx.fillStyle = 'rgba(10,10,18,0.55)';
            ctx.fillText(label, hx, hy - radius * 1.5 + 1);
            ctx.fillStyle = snake.team ? color : 'rgba(226,232,248,0.75)';
            ctx.fillText(label, hx, hy - radius * 1.5);
            ctx.textAlign = 'left';
          }
        }
      }
      ctx.globalAlpha = 1;
    });
  }

  // ===== DOM UI 同步（同一个 rAF 内；写入策略/签名去重都在 sceneHud.ts） =====
  private syncUi(now: number) {
    const ui = this.ui;
    if (!ui) return;
    this.hud.sync({
      ui,
      state: this.state,
      cssW: this.cssW,
      cssH: this.cssH,
      safeTop: this.safeTop,
      dpr: this.dpr,
      joyKnob: this.joyKnob,
      joyPointerId: this.joyPointerId,
      touchLocked: this.touchLocked,
      startedAt: this.startedAt,
      renderScale: this.renderScale,
      lastFrameGap: this.lastFrameGap,
      joystick: () => this.joystick(),
      deathReset: () => this.deathReset(),
      colorOf: snake => this.colorOf(snake),
      syncColorSlots: () => this.syncColorSlots(),
      foodAssetOf: (kind, tier) => this.foodAssetOf(kind, tier),
      skinImage: assetId => this.skinImage(assetId),
    }, now);
  }
}

/** 两个角度之间的最短弧（-π, π]），用于角度插值 */
function shortestArc(from: number, to: number): number {
  let diff = normalizeAngle(to - from);
  if (diff > Math.PI) diff -= Math.PI * 2;
  return diff;
}

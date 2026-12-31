/**
 * 贪吃蛇的 DOM HUD 层（从 `Scene2D.ts` 拆出，行为不变）。
 *
 * 只做一件事：把一帧的 `SnakeView` 落到 DOM 上 —— 排行榜、buff 徽标、小地图白点、
 * 加速按钮、摇杆手柄、开场提示、中央提示 / 出局弹框、帧率诊断。
 * 世界层（蛇 / 食物 / 边界）还在 `Scene2D.ts`，纯几何在 `sceneMath.ts`，
 * 拾取物精灵在 `sceneSprites.ts` —— 这里一行 Canvas 都不碰。
 *
 * 写入策略保持原样：
 * - **连续量每帧直接写**（`transform` / `opacity` / `stroke-dashoffset`）；
 * - **结构量先算签名再重建**（榜单行、buff 节点、弹框内容），签名没变就不碰 DOM。
 *
 * 所有「宿主」状态（当前 view / 尺寸 / 摇杆输入 / 皮肤查找）通过 `HudContext` 传进来，
 * 本类不持有场景对象，也就不需要知道 `Scene2D` 的任何细节。
 */
import { SNAKE_KIND_MAGNET, SNAKE_KIND_STAR, type SnakeView } from './Logic';
import { joystickKnobOffset, rankTopSnakes, snakeMinimapLayout, snakeMinimapSelfPoint } from './sceneMath';
import { buildFoodSprite } from './sceneSprites';

/**
 * buff 徽标里的三个回退图标（`GM-snake-46`：只留图标，不写文案）。
 * `GM-snake-50` 统一加 `snake-buff-icon` 类：`.snake-buff svg` 这种后代选择器
 * 会把倒计时环那层 `<svg>` 也命中，一改尺寸环就跟着变形。
 */
export const BUFF_ICONS = {
  boost: '<svg class="snake-buff-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M13.6 2 5.4 13.4h4.5L8.9 22l8.2-11.4h-4.5L13.6 2Z" fill="currentColor"/></svg>',
  // GM-snake-51：与 items/magnet.svg 对齐 —— 左蓝右红、两腿末端灰白磁极
  magnet: '<svg class="snake-buff-icon" viewBox="0 0 24 24" aria-hidden="true">'
    + '<defs><linearGradient id="snake-magnet-half" x1="0" y1="0" x2="1" y2="0">'
    + '<stop offset="0.5" stop-color="#3b82f6"/><stop offset="0.5" stop-color="#ef4444"/>'
    + '</linearGradient></defs>'
    + '<path d="M6 21V11a6 6 0 0 1 12 0v10" fill="none" stroke="url(#snake-magnet-half)" stroke-width="5"/>'
    + '<rect x="3.5" y="18" width="5" height="3" fill="#e2e8f0"/>'
    + '<rect x="15.5" y="18" width="5" height="3" fill="#e2e8f0"/></svg>',
  // GM-snake-51：描边（线框）类型，不再实心填充
  star: '<svg class="snake-buff-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.4l2.96 6 6.64.97-4.8 4.68 1.13 6.6L12 17.55 6.07 20.65l1.13-6.6-4.8-4.68 6.64-.97L12 2.4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
} as const;

/**
 * DOM 写入去重：只有值真的变了才写样式。
 * 之前每帧无条件写 transform / opacity / display / background / class，
 * 即使值没变也会让浏览器做一次样式失效 + 重绘（conic-gradient 那条尤其贵）。
 */
export class DomWriter {
  private styles = new WeakMap<HTMLElement, Map<string, string>>();
  private classes = new WeakMap<HTMLElement, Map<string, boolean>>();

  style(el: HTMLElement, prop: string, value: string) {
    let m = this.styles.get(el);
    if (!m) { m = new Map(); this.styles.set(el, m); }
    if (m.get(prop) === value) return;
    m.set(prop, value);
    (el.style as unknown as Record<string, string>)[prop] = value;
  }

  cls(el: HTMLElement, name: string, on: boolean) {
    let m = this.classes.get(el);
    if (!m) { m = new Map(); this.classes.set(el, m); }
    if (m.get(name) === on) return;
    m.set(name, on);
    el.classList.toggle(name, on);
  }
}

/** UI 层 DOM 节点集合 */
export interface SnakeUi {
  root: HTMLDivElement;
  hud: HTMLDivElement;
  hudMode: HTMLDivElement;
  hudScore: HTMLSpanElement;
  hudPlayers: HTMLDivElement;
  /** 排行榜下方的 buff 条（加速 / 磁吸 / 无敌） */
  buffs: HTMLDivElement;
  minimap: HTMLDivElement;
  minimapDot: HTMLDivElement;
  boost: HTMLDivElement;
  boostRing: HTMLDivElement;
  /** 闪电图标（SVG）：按钮上不显示文字 */
  boostIcon: SVGSVGElement;
  joystick: HTMLDivElement;
  joyBase: HTMLDivElement;
  joyKnob: HTMLDivElement;
  hint: HTMLDivElement;
  overlay: HTMLDivElement;
  death: HTMLDivElement;
  deathScore: HTMLDivElement;
  /** 弹框底部提示（"\u5206\u6570\u5df2\u8bb0\u5165\u6392\u884c\u699c"） */
  deathNote: HTMLDivElement;
  deathRespawn: HTMLButtonElement;
  deathExit: HTMLButtonElement;
  /** 可选的帧率诊断浮层（?fps=1 开启） */
  fps: HTMLDivElement | null;
}

/** 榜单圆点 / 蛇身共用的配色目标：只需要 id + team */
type ColorTarget = SnakeView['snakes'][number];

/**
 * 一帧的宿主状态。由 `Scene2D` 组好后传进来 —— HUD 不缓存它，
 * 所以尺寸变化 / 状态切换都不需要额外同步。
 */
export interface HudContext {
  ui: SnakeUi;
  state: SnakeView;
  cssW: number;
  cssH: number;
  /** 刘海屏顶部安全区（px） */
  safeTop: number;
  dpr: number;
  joyKnob: { x: number; y: number } | null;
  joyPointerId: number | null;
  touchLocked: boolean;
  startedAt: number;
  renderScale: number;
  lastFrameGap: number;
  /** 摇杆几何（圆心 + 半径） */
  joystick(): { x: number; y: number; r: number };
  /** 死亡瞬间松开输入，避免复活后手柄卡在旧位置 */
  deathReset(): void;
  /** 玩家固定色槽（与蛇身同色）：按名次取色会让人一死就变色 */
  colorOf(snake: ColorTarget): string;
  /** 登记新出现的玩家色槽（首次进榜时调用） */
  syncColorSlots(): void;
  /** 该拾取物对应的皮肤资源 id；没有配图返回 ''（走矢量绘制） */
  foodAssetOf(kind: number, tier: number): string;
  /** 皮肤图（已预加载）；未加载/不存在时返回 null */
  skinImage(assetId: string | null | undefined): HTMLImageElement | null;
}

export class SnakeHud {
  /** DOM 写入去重器：连续量每帧都会走一遍 `style()`，值没变就不落地 */
  private dom = new DomWriter();
  /** buff 徽标里的道具图标（`GM-snake-49`）：与地图道具同一套画法，按 kind+皮肤缓存 */
  private buffIcons = new Map<string, HTMLCanvasElement>();
  /** UI 脏检查签名：只有内容变化才写 DOM，连续量（位置/透明度）每帧直接写 transform/opacity */
  private hudSig = '';
  private overlaySig = '';
  private boostLabelSig = '';
  private hudPlayersSig = '';
  /** buff 条的**结构**签名（哪几个 buff 亮着）：只有它变了才重建 DOM */
  private buffKey = '';
  /** buff 徽标缓存：倒计时每帧只改属性，不重建元素 */
  private buffChips = new Map<string, HTMLSpanElement>();
  /** 倒计时环里那根进度弧（`GM-snake-50` SVG 方案）：每帧只改 stroke-dashoffset */
  private buffBars = new Map<string, SVGCircleElement>();
  /**
   * buff 满值（剩余时间见过的最大值）—— 倒计时环 100% 的基准。
   *
   * 时长由服务端道具规则决定（磁吸 9s / 无敌 4s），客户端不硬编码一份：
   * 看到 buff 的第一帧剩余量就是满值；中途又吃一个续上更长的，基准自动抬高、环回满。
   * buff 消失时清零，下一轮重新起算（`GM-snake-48`）。
   */
  private buffPeak: Record<'magnet' | 'star', number> = { magnet: 0, star: 0 };
  /** 帧率诊断：统计窗口内的帧数 */
  private fpsFrames = 0;
  private fpsSince = 0;
  private fpsText = '';

  /**
   * 每帧调用一次（和世界层在同一个 rAF 里）。
   *
   * 传入 `now` 而不是自己读时间：开场提示淡出、等待态「连接中…」的 3s 门槛
   * 都要和场景用同一个时间基准。
   */
  sync(ctx: HudContext, now: number) {
    const ui = ctx.ui;
    const s = ctx.state;
    const showControls = s.status === 'playing' && !s.awaiting && s.alive;

    // --- HUD 文本：脏检查 ---
    // 标题只留「排行榜」，团队模式追加剩余时间（按秒量化，只在秒变化时写 DOM）
    const left = s.endsIn > 0 ? Math.ceil(s.endsIn / 1000) : 0;
    const clock = left > 0
      ? ` · ${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`
      : '';
    const hudSig = `${s.todayBest}|${clock}`;
    if (hudSig !== this.hudSig) {
      ui.hudMode.textContent = `🏆 排行榜${clock}`;
      // 顶部是今日全游戏最高分；自己的分数看下面榜单里高亮的那一行
      ui.hudScore.textContent = String(s.todayBest || 0);
      this.hudSig = hudSig;
    }
    // 排行榜签名：按分数排序后取前 10（分数/生死/名字任一变化才重建 DOM）
    const top = s.snakes.length > 1 ? rankTopSnakes(s.snakes, 10) : [];
    const playersSig = top
      .map(({ snake }) => {
        const name = s.players.find(p => p.id === snake.id)?.nickname || '';
        return `${snake.id}:${name}:${snake.score}:${snake.alive ? 1 : 0}`;
      }).join('|');
    if (playersSig !== this.hudPlayersSig) {
      this.renderPlayers(ctx, ui.hudPlayers, s);
      this.hudPlayersSig = playersSig;
    }

    // --- buff 状态条（GM-snake-45 / 46 / 48）：排行榜下方的图标徽标 ---
    const meSnake = s.snakes.find(x => x.mine);
    const magnetLeft = meSnake && meSnake.alive ? Math.max(0, meSnake.magnet) : 0;
    const starLeft = meSnake && meSnake.alive ? Math.max(0, meSnake.star) : 0;
    const boostOn = !!s.boosting && !!s.alive;
    // 每帧都刷：倒计时环是连续量（100% → 0%），量化到 100ms 会一格一格掉；
    // renderBuffs 内部只在「哪几个 buff 亮着」变化时重建 DOM，其余帧只改一个 CSS 变量。
    this.renderBuffs(
      ctx,
      ui.buffs,
      boostOn,
      magnetLeft,
      starLeft,
      this.buffFrac('magnet', magnetLeft),
      this.buffFrac('star', starLeft),
    );

    // --- 小地图：只标自己，白点位置变了才写 transform ---
    const showMap = !!s.w && !!s.h && s.status !== 'waiting';
    this.dom.style(ui.minimap, 'display', showMap ? '' : 'none');
    if (showMap) {
      const me = s.snakes.find(snake => snake.mine);
      const m = snakeMinimapLayout(ctx.cssW, ctx.cssH, ctx.safeTop);
      if (me && m.w > 12 && m.h > 12) {
        const [px, py] = snakeMinimapSelfPoint(ctx.cssW, ctx.cssH, s.w, s.h, me.x, me.y, ctx.safeTop);
        // 白点绝对定位在 minimap 容器内：换算成容器内的相对偏移（snakeMinimapSelfPoint 已含 6px 内边距）
        // 量化到 0.5px：肉眼无差别，但能少写很多次 transform
        const dx = Math.round((px - m.x) * 2) / 2;
        const dy = Math.round((py - m.y) * 2) / 2;
        this.dom.style(ui.minimapDot, 'transform', `translate(${dx}px, ${dy}px) translate(-50%, -50%)`);
        this.dom.style(ui.minimapDot, 'display', '');
      } else {
        this.dom.style(ui.minimapDot, 'display', 'none');
      }
    }

    // --- 加速按钮：按住即加速（无 CD），手指还按着就一直亮着，不会被身长扣到下限搞灰 ---
    this.dom.style(ui.boost, 'display', showControls ? '' : 'none');
    if (showControls) {
      // 「按住」= 本地手指意图（boostHeld）；「生效」= 服务端物理判定（boosting）。
      // 两个都要有：按住中但身长不足时加速不生效，按钮却仍然是亮的（不能变灰）。
      const held = !!s.boostHeld;
      // 加速门槛（可加速的最低身长）由服务端下发，客户端不硬编码
      const enough = (s.length || 0) > (s.params?.boostMinLen ?? 120);
      const effective = !!s.boosting;
      this.dom.cls(ui.boost, 'ready', held || enough);
      this.dom.cls(ui.boost, 'held', held);
      this.dom.cls(ui.boost, 'boosting', effective);
      this.dom.style(ui.boostRing, 'background', effective
        ? 'rgba(56,189,248,0.55)'
        : (held ? 'rgba(56,189,248,0.38)' : (enough ? 'rgba(56,189,248,0.22)' : 'rgba(148,163,184,0.15)')));
      // 按钮上不显示文字，只有闪电图标；状态文案放到 title 里（悬停可见 + 读屏可读）
      const label = held
        ? (effective ? '松开停止加速' : '按住中 · 身长不足，暂不加速')
        : (enough ? '按住加速' : '按住加速 · 身长不足时不加速');
      if (label !== this.boostLabelSig) {
        ui.boost.title = label;
        ui.boost.setAttribute('aria-label', label);
        this.boostLabelSig = label;
      }
    }

    // --- 摇杆：手柄只由 joyKnob（手指输入）决定；松手回中，绝不镜像蛇朝向 ---
    this.dom.style(ui.joystick, 'display', showControls ? '' : 'none');
    if (showControls) {
      // 没在拖动时手柄停在圆心（写一次即可，靠 CSS transition 平滑回中）；
      // 拖动时才每帧跟随手指。
      const j = ctx.joystick();
      if (ctx.joyKnob) {
        const off = joystickKnobOffset(j, ctx.joyKnob);
        this.dom.style(ui.joyKnob, 'transform', `translate(${(j.r + off.dx).toFixed(1)}px, ${(j.r + off.dy).toFixed(1)}px) translate(-50%, -50%)`);
      } else {
        this.dom.style(ui.joyKnob, 'transform', `translate(${j.r}px, ${j.r}px) translate(-50%, -50%)`);
      }
      this.dom.cls(ui.joystick, 'active', ctx.joyPointerId !== null && ctx.touchLocked);
    } else if (ctx.joyPointerId !== null) {
      // 死亡瞬间松开输入，避免复活后手柄卡在旧位置
      ctx.deathReset();
    }

    // --- 开场提示：7s 淡出（透明度量化到 0.05，变化时才写） ---
    if (s.status === 'playing' && s.alive) {
      const age = now - ctx.startedAt;
      const alpha = age > 7000 ? 0 : (age < 5500 ? 1 : Math.max(0, 1 - (age - 5500) / 1500));
      const q = Math.round(alpha * 20) / 20;
      this.dom.style(ui.hint, 'opacity', q.toFixed(2));
      this.dom.style(ui.hint, 'display', q > 0 ? '' : 'none');
    } else {
      this.dom.style(ui.hint, 'display', 'none');
    }

    // --- 中央提示 / 死亡卡片：按状态签名切换 ---
    this.syncOverlay(ctx, ui, s, now);

    // --- 帧率诊断（?fps=1 才显示）：fps / 帧耗时 / 当前画质档位 ---
    if (ui.fps) {
      this.fpsFrames++;
      if (!this.fpsSince) this.fpsSince = now;
      const span = now - this.fpsSince;
      if (span >= 500) {
        const fps = Math.round(this.fpsFrames * 1000 / span);
        const text = `fps ${fps} · ${ctx.lastFrameGap.toFixed(1)}ms · 画质 ${ctx.renderScale.toFixed(2)}x`;
        if (text !== this.fpsText) {
          this.fpsText = text;
          ui.fps.textContent = text;
        }
        this.fpsFrames = 0;
        this.fpsSince = now;
      }
    }
  }

  /** 剩余时间 → 倒计时环占比（0~1）。buff 消失时基准清零，下一轮从 100% 起 */
  private buffFrac(kind: 'magnet' | 'star', left: number): number {
    if (!(left > 0)) {
      this.buffPeak[kind] = 0;
      return 0;
    }
    if (left > this.buffPeak[kind]) this.buffPeak[kind] = left;
    const peak = this.buffPeak[kind];
    return peak > 0 ? Math.min(1, left / peak) : 1;
  }

  /**
   * buff 徽标里的道具图标（`GM-snake-49`）。
   *
   * 用户口径：「磁吸和无敌的 buff 使用道具的皮肤」—— 不另画一套图标，
   * 直接复用地图道具的精灵生成（`buildFoodSprite`）：manifest 配了道具皮肤图就贴图，
   * 没配就是磁铁 / 五角星的矢量画法，和场上那颗长得**一模一样**。
   * 半径固定 8px、倍率 1（与地图 zoom 解耦），按 `kind + 皮肤 id` 缓存一张画布。
   * `GM-snake-50`：走 tight 画布 —— 徽标只要图形本身，不要那圈为脉动预留的空白。
   */
  private buffIcon(kind: number, ctx: HudContext): HTMLCanvasElement | null {
    const assetId = ctx.foodAssetOf(kind, 0);
    const key = `${kind}:${assetId || '-'}`;
    const hit = this.buffIcons.get(key);
    if (hit) return hit;
    const built = buildFoodSprite({
      kind, radius: 8, tier: 0, assetId, scale: 1, dpr: ctx.dpr, tight: true,
      image: ctx.skinImage(assetId),
    });
    if (!built) return null;
    this.buffIcons.set(key, built.canvas);
    return built.canvas;
  }

  /**
   * buff 状态条：加速（按住即生效，不算剩余时间）/ 磁吸 / 无敌（带剩余秒数）。
   *
   * 为什么放在这里：原来加速是头部一圈半透明光环、磁吸是头部一圈很大的
   * 半透明圆（半径 220px）—— 深色地图上两个都看不清，还会把蛇头压暗。
   * 改成排行榜下方的文字牌，当前有哪些 buff、剩多久一目了然。
   * 没有 buff 时整条隐藏 —— 它挂在榜单下面，空着会白占一块。
   */
  /**
   * buff 徽标（`GM-snake-46` 只留图标；`GM-snake-48` 加倒计时外环）。
   *
   * 时效性 buff（磁吸 / 无敌）的外环从 100% 顺时针收到 0%，到 0 时整块消失 ——
   * 环就是剩余时间，比数字直观，也不用再往徽标里塞秒数。
   * 加速是「按住就加速、没有时长」，所以没有环。
   */
  private renderBuffs(
    ctx: HudContext,
    container: HTMLDivElement,
    boost: boolean,
    magnetMs: number,
    starMs: number,
    magnetFrac: number,
    starFrac: number,
  ) {
    // GM-snake-49：磁吸 / 无敌不再用内联 SVG，改成**道具自己的皮肤**
    // （地图上那颗道具怎么画，徽标里就怎么画；没配图时就是磁铁 / 五角星的矢量画法）
    const chips: {
      cls: string;
      title: string;
      icon: string;
      art: HTMLCanvasElement | null;
      frac: number;
      /** 有时长 → 带倒计时环（加速是按住即生效，没有时长） */
      timed: boolean;
    }[] = [];
    if (boost) {
      chips.push({
        cls: 'snake-buff boost',
        title: '加速中',
        icon: BUFF_ICONS.boost,
        art: null,
        frac: 1,
        timed: false,
      });
    }
    if (magnetMs > 0) {
      chips.push({
        cls: 'snake-buff magnet timed',
        title: '磁吸中',
        icon: BUFF_ICONS.magnet,
        art: this.buffIcon(SNAKE_KIND_MAGNET, ctx),
        frac: magnetFrac,
        timed: true,
      });
    }
    if (starMs > 0) {
      chips.push({
        cls: 'snake-buff star timed',
        title: '无敌中',
        icon: BUFF_ICONS.star,
        art: this.buffIcon(SNAKE_KIND_STAR, ctx),
        frac: starFrac,
        timed: true,
      });
    }

    // 结构只在「哪几个 buff 亮着」变了才重建：倒计时是每帧改一个属性，不碰 DOM 结构
    const key = chips.map(c => c.cls).join(',');
    if (key !== this.buffKey) {
      this.buffKey = key;
      this.buffChips.clear();
      this.buffBars.clear();
      container.replaceChildren();
      for (const c of chips) {
        const chip = document.createElement('span');
        chip.className = c.cls;
        chip.title = c.title;
        chip.setAttribute('aria-label', c.title);
        // 内容先画，环最后盖上去 —— `innerHTML` 会清空已有子节点
        if (c.art) {
          // 画布是缓存复用的：换 chip 时只是把它挪到新节点里
          c.art.className = 'snake-buff-art';
          chip.appendChild(c.art);
        } else {
          chip.innerHTML = c.icon;
        }
        if (c.timed) {
          const bar = this.buildBuffRing(chip);
          this.buffBars.set(c.cls, bar);
        }
        container.appendChild(chip);
        this.buffChips.set(c.cls, chip);
      }
    }
    // 倒计时环：每帧只写 `stroke-dashoffset`（100 = 空，0 = 满）
    for (const c of chips) {
      const bar = this.buffBars.get(c.cls);
      if (!bar) continue;
      const left = Math.max(0, Math.min(1, c.frac));
      bar.setAttribute('stroke-dashoffset', String(((1 - left) * 100).toFixed(2)));
    }
    // 每帧都会走到这里，display 只在真的变了才写（避免每帧一次无意义的样式失效）
    const want = chips.length ? '' : 'none';
    if (container.style.display !== want) container.style.display = want;
  }

  /**
   * 倒计时环（`GM-snake-50`）：一层 SVG，两条同心圆 —— 暗色轨道 + 进度弧。
   *
   * 为什么不再用 `conic-gradient`：它按角度切断，端点必然是**直角**（做不出圆头），
   * 而且要靠 `mask` 抠细边，最细也就 3px，26px 的框上看着又粗又闷。
   * SVG 弧用 `stroke-linecap: round` 两头直接是圆的，线宽 2px 想多细都行；
   * `pathLength="100"` 之后 `stroke-dasharray: 100` 的单位就是「整圈的 1%」，
   * 每帧只需要写 `stroke-dashoffset = (1 - 占比) × 100`。
   *
   * @returns 进度弧节点，交给 `buffBars` 缓存，每帧更新
   */
  private buildBuffRing(chip: HTMLElement): SVGCircleElement {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'snake-buff-ring');
    svg.setAttribute('viewBox', '0 0 26 26');
    svg.setAttribute('aria-hidden', 'true');
    let bar: SVGCircleElement | null = null;
    for (const cls of ['track', 'bar'] as const) {
      const circle = document.createElementNS(NS, 'circle');
      circle.setAttribute('class', cls);
      circle.setAttribute('cx', '13');
      circle.setAttribute('cy', '13');
      // r=11.5 + 半根线宽 1 = 12.5，留 0.5 余量，圆头不会顶到视口边界被切
      circle.setAttribute('r', '11.5');
      if (cls === 'bar') {
        circle.setAttribute('pathLength', '100');
        circle.setAttribute('stroke-dasharray', '100');
        circle.setAttribute('stroke-dashoffset', '100');
        bar = circle;
      }
      svg.appendChild(circle);
    }
    chip.appendChild(svg);
    return bar!;
  }

  private renderPlayers(ctx: HudContext, container: HTMLDivElement, s: SnakeView) {
    container.replaceChildren();
    if (s.snakes.length <= 1) return;
    // 排行榜：按分数从高到低取前 10 名（自己一定在里面 —— 否则看不到自己的名次）
    ctx.syncColorSlots();
    const top = rankTopSnakes(s.snakes, 10);
    top.forEach(({ snake, rank }, i) => {
      const row = document.createElement('div');
      row.className = 'snake-player-row'
        + (snake.mine ? ' me' : '')
        + (snake.alive ? '' : ' dead');
      const rankEl = document.createElement('span');
      rankEl.className = 'snake-player-rank';
      rankEl.textContent = String(rank);
      const dot = document.createElement('span');
      dot.className = 'snake-player-dot';
      // 圆点用玩家固定色槽（与蛇身同色）：按名次取色会让人一死就变色
      dot.style.background = ctx.colorOf(snake);
      const name = document.createElement('span');
      name.className = 'snake-player-name' + (snake.mine ? ' me' : '');
      const raw = s.players.find(p => p.id === snake.id)?.nickname || `玩家${i + 1}`;
      // 团队模式：名字前挂队伍标签
      name.textContent = snake.team
        ? `${snake.team}·${raw.length > 7 ? `${raw.slice(0, 7)}…` : raw}`
        : (raw.length > 8 ? `${raw.slice(0, 8)}…` : raw);
      const score = document.createElement('span');
      score.className = 'snake-player-score';
      // 死掉的蛇照样显示分数（死亡瞬间已结算上榜），不再写"等待重生"：
      // 那样一旦有人/人机离场后没被清掉，榜单上会永远挂一行等待重生的僵尸条目。
      score.textContent = String(snake.score);
      row.append(rankEl, dot, name, score);
      container.appendChild(row);
    });
  }

  private syncOverlay(ctx: HudContext, ui: SnakeUi, s: SnakeView, now: number) {
    let kind = '';
    let title = '';
    let sub = '';
    if (s.status === 'waiting') {
      if (s.variant === 'endless') {
        if (now - ctx.startedAt >= 3000) {
          kind = 'notice'; title = '连接中…'; sub = '正在进入对局';
        }
      } else {
        kind = 'notice'; title = '等待对局开始'; sub = '进入房间后会自动开局';
      }
    } else if (s.status === 'over') {
      kind = 'notice';
      if (s.variant === 'team') {
        const winner = s.snakes.find(x => x.id === s.winner);
        const name = winner ? (s.players.find(p => p.id === winner.id)?.nickname || '玩家') : '';
        const team = winner?.team || '';
        title = name ? `${team ? team + ' ' : ''}${name} 获胜` : '平局';
      } else {
        title = '本局结束';
      }
      sub = `本局最高 ${s.best} 分`;
    } else if (!s.alive && (s.snakes.some(x => x.mine) || s.variant === 'team')) {
      // 团队模式下即使服务端把死蛇摘掉了也要给弹框：关闭键已删除，
      // 没有弹框就没有任何退出口（`GM-snake-45` 的收尾）。
      // 自己死了 → 出局弹框（GM-snake-45）。
      // 无尽模式有「重生 / 退出」；团队模式本局对玩家已经结束（不会复活），
      // 弹框里只有「退出」。对战屏幕已经去掉关闭键，
      // 这个弹框是对局中唯一的出口。
      kind = 'death';
    } else if (!s.alive) {
      // 没有自己的蛇（观战者）：只提示，不给操作
      kind = 'notice'; title = '已出局'; sub = '对局已结束';
    }
    // 无敌不再用顶部文字提示：蛇头的半透明遮罩圆已经表达了（GM-snake-36）

    // 出局卡片里的名次/分数会随结算变化，签名要带上，否则弹框停在第一帧的数字上
    const myScore = s.snakes.find(x => x.mine)?.score ?? s.score;
    const myRank = myScore > 0
      ? 1 + s.snakes.filter(x => (x.score || 0) > myScore).length
      : 0;
    const sig = `${kind}|${title}|${sub}|${myScore}|${myRank}|${s.snakes.length}|${s.todayBest}`;
    if (sig === this.overlaySig) return;
    this.overlaySig = sig;

    ui.overlay.replaceChildren();
    ui.overlay.className = 'snake-overlay';
    ui.overlay.style.display = kind ? '' : 'none';
    ui.death.style.display = kind === 'death' ? '' : 'none';
    if (kind === 'death') {
      // GM-snake-46：弹框里补上**名次**（用户反馈「弹框里没数据」就是要看排名），
      // 名次按场上所有蛇的分数算，跟左侧榜单口径一致。
      const total = s.snakes.length;
      ui.deathScore.textContent = myRank > 0 && total > 1
        ? `第 ${myRank} 名 / 共 ${total} 条蛇 · 本局 ${myScore} 分`
        : `本局得分 ${myScore} · 最高 ${s.best}`;
      ui.deathNote.textContent = s.variant === 'team'
        ? `本局已结束，分数已记入排行榜${s.todayBest > 0 ? ` · 今日最高 ${s.todayBest}` : ''}`
        : `分数已记入排行榜${s.todayBest > 0 ? ` · 今日最高 ${s.todayBest}` : ''}`;
      // 只有无尽模式能重生；团队模式出局就是真出局，留一个「重生」只会被点到不生效
      const canRespawn = s.variant === 'endless' && s.awaiting;
      ui.deathRespawn.style.display = canRespawn ? '' : 'none';
    } else if (kind === 'notice') {
      const card = document.createElement('div');
      card.className = 'snake-notice-card';
      const t = document.createElement('div');
      t.className = 'snake-notice-title';
      t.textContent = title;
      card.appendChild(t);
      if (sub) {
        const d = document.createElement('div');
        d.className = 'snake-notice-sub';
        d.textContent = sub;
        card.appendChild(d);
      }
      ui.overlay.appendChild(card);
    }
  }
}

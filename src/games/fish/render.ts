/**
 * 鱼吃鱼：渲染层（只读 `FishLogic.state`，不做任何玩法判定）。
 *
 * 全部程序化绘制 —— 没有贴图依赖，配色/体型改 `config.ts` 立刻生效。
 *
 * 输入（`GM-fish-07`）：
 * - **触屏**：左半屏任意位置按下 = 浮动摇杆（基座出现在按下点），右侧 DOM 按钮咬/加速；
 * - **鼠标**：按住左键朝指针方向游、按住时实时跟随，右键咬；
 * - **键盘**：空格咬，Shift 加速，Esc 暂停（暂停由页面处理）。
 */
import { ARENA, BITE, CORAL, MEAT, BOOST, MAX_LEVEL, kindByKey, xpToNext } from './config';
import { Backdrop, type BackdropView } from './backdrop';
import { playerKindWithSkin, skinByKey, type Skin } from './skins';
import type { FishLogic } from './logic';
import type { Fish, FishEvent, Meat } from './types';

interface Particle {
  kind: 'text' | 'spark' | 'bubble' | 'ring';
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  ttl: number;
  size: number;
  color: string;
  text?: string;
}

const DANGER = {
  up: '#f87171',
  same: '#e2e8f0',
  down: '#4ade80',
};

const TAU = Math.PI * 2;

export class FishScene {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private logic: FishLogic;
  private backdrop = new Backdrop();

  private raf = 0;
  private last = 0;
  paused = false;
  /**
   * 准备态（`GM-fish-11`）：开始页上先跑一个「活的海」当封面 ——
   * 鱼照游，但不打玩家、不计时。点「开始游戏」才把它关掉。
   */
  ready = false;
  /** 当前皮肤（只影响玩家鱼的配色） */
  private skin: Skin = skinByKey(null);
  /** 结算回调（只触发一次） */
  onOver: (() => void) | null = null;
  private overFired = false;

  private cssW = 0;
  private cssH = 0;
  private dpr = 1;

  private camX = ARENA.w / 2;
  private camY = ARENA.h / 2;
  private zoom = 1.15;
  private camInit = false;

  /** 鼠标：屏幕坐标 + 左键是否按住 */
  private mouse = { x: 0, y: 0, down: false };
  /** 触屏摇杆（浮动基座） */
  private stick = { id: -1, cx: 0, cy: 0, dx: 0, dy: 0, on: false };
  /** 移动端加速按钮按住状态 */
  private btnBoost = false;
  private keyBoost = false;
  private queuedBite = false;
  private queuedMissile = false;
  /** 触屏是否用过摇杆（没用过时画一个幽灵提示） */
  private stickSeen = false;
  /** 粗指针设备（触屏）：桌面上不画幽灵摇杆，免得挡住海景 */
  private coarse = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches;

  private particles: Particle[] = [];
  private shake = 0;
  private time = 0;
  private hpLag = 1;
  private hintT = 7;
  private trailT = 0;
  /** 加速视觉强度（从逻辑层同步，带缓冲由逻辑层给） */
  private rush = 0;

  private onResize = () => this.resize();
  private onKey = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      e.preventDefault();
      this.queuedBite = true;
    } else if (e.key === 'Shift') {
      this.keyBoost = true;
    } else if (e.code === 'KeyQ' || e.code === 'KeyF') {
      e.preventDefault();
      this.queuedMissile = true;
    }
  };
  private onKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'Shift') this.keyBoost = false;
  };
  private onPointerMove = (e: PointerEvent) => {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (e.pointerType === 'mouse') {
      this.mouse.x = x;
      this.mouse.y = y;
      return;
    }
    if (this.stick.on && e.pointerId === this.stick.id) this.updateStick(x, y);
  };
  private onPointerDown = (e: PointerEvent) => {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (e.pointerType === 'mouse') {
      this.mouse.x = x;
      this.mouse.y = y;
      if (e.button === 2) {
        this.queuedBite = true; // 右键 = 攻击
        return;
      }
      if (e.button === 0) this.mouse.down = true;
      return;
    }
    // 触屏：左半屏起摇杆（右半屏留给 DOM 按钮，这里不抢）
    this.coarse = true;
    if (x < this.cssW * 0.52 && !this.stick.on) {
      this.beginStick(e.pointerId, x, y);
    }
  };
  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      if (e.button === 0) this.mouse.down = false;
      return;
    }
    if (this.stick.on && e.pointerId === this.stick.id) this.endStick();
  };
  private onContextMenu = (e: Event) => e.preventDefault();
  /** 手指滑出画布 / 切后台：摇杆别卡住 */
  private onBlur = () => {
    this.mouse.down = false;
    this.keyBoost = false;
    this.btnBoost = false;
    this.endStick();
  };

  constructor(canvas: HTMLCanvasElement, logic: FishLogic, skin?: string) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context 不可用');
    this.ctx = ctx;
    this.logic = logic;
    this.skin = skinByKey(skin);
    this.resize();
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('resize', this.onResize);
  }

  start() {
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.time += dt;
      if (!this.paused) this.tick(dt);
      this.draw();
    };
    this.raf = requestAnimationFrame(loop);
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this.last = performance.now();
  }

  /** 外部（移动端按钮 / 键盘）请求咬一口 */
  bite() {
    this.queuedBite = true;
  }

  /** 外部请求发射导弹（没弹药时逻辑层会拒绝，这里不用管） */
  fire() {
    this.queuedMissile = true;
  }

  /** 换皮肤（开始页选中就换，回到对局不用重建） */
  setSkin(key: string) {
    this.skin = skinByKey(key);
  }

  /** 现在有几发导弹（按钮显示数字用） */
  get missiles(): number {
    return this.logic.player.missiles;
  }

  /** 外部（移动端加速按钮）按住 / 松开 */
  boost(on: boolean) {
    this.btnBoost = on;
  }

  /** 给页面轮询的能量值（按钮做进度环） */
  get boostLevel(): number {
    return this.logic.player.boost;
  }

  /** 现在按下去能不能点火（冷却中 / 能量见底时按钮要变灰） */
  get boostReady(): boolean {
    const p = this.logic.player;
    return p.boosting || (p.boostCd <= 0 && p.boost >= BOOST.minStart);
  }

  get boosting(): boolean {
    return this.logic.player.boosting;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('resize', this.onResize);
  }

  // ===== 摇杆 =====

  private get stickR(): number {
    return Math.max(46, Math.min(78, Math.min(this.cssW, this.cssH) * 0.16));
  }

  private beginStick(id: number, x: number, y: number) {
    const R = this.stickR;
    this.stick.on = true;
    this.stick.id = id;
    this.stick.cx = Math.max(R + 12, Math.min(this.cssW - R - 12, x));
    this.stick.cy = Math.max(R + 12, Math.min(this.cssH - R - 12, y));
    this.stick.dx = 0;
    this.stick.dy = 0;
    this.stickSeen = true;
  }

  private updateStick(x: number, y: number) {
    const R = this.stickR;
    let dx = x - this.stick.cx;
    let dy = y - this.stick.cy;
    const len = Math.hypot(dx, dy);
    if (len > R) {
      dx = (dx / len) * R;
      dy = (dy / len) * R;
    }
    this.stick.dx = dx / R;
    this.stick.dy = dy / R;
  }

  private endStick() {
    this.stick.on = false;
    this.stick.id = -1;
    this.stick.dx = 0;
    this.stick.dy = 0;
  }

  // ===== 尺寸 =====

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.cssW = Math.max(320, rect.width);
    this.cssH = Math.max(240, rect.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  // ===== 帧推进 =====

  /** 把各种输入源揉成一份 `FishInput` */
  private readInput() {
    const player = this.logic.player;
    let dirX = 0;
    let dirY = 0;
    let active = false;

    if (this.stick.on) {
      const len = Math.hypot(this.stick.dx, this.stick.dy);
      active = true;
      // 死区：手指几乎没推的时候保持直行，别让鱼随抖动打转
      if (len > 0.24) {
        dirX = this.stick.dx / len;
        dirY = this.stick.dy / len;
      }
    } else if (this.mouse.down) {
      // 朝「指针相对鱼头的方向」游：镜头跟着动也不会指偏
      const px = this.sx(player.x);
      const py = this.sy(player.y);
      const dx = this.mouse.x - px;
      const dy = this.mouse.y - py;
      active = true;
      if (Math.hypot(dx, dy) > player.r * this.zoom * 0.6) {
        dirX = dx;
        dirY = dy;
      }
    }

    let bite = false;
    if (this.queuedBite) {
      this.queuedBite = false;
      bite = !this.logic.state.over;
    }
    let missile = false;
    if (this.queuedMissile) {
      this.queuedMissile = false;
      missile = !this.logic.state.over;
    }

    return {
      dirX, dirY, active, bite,
      boost: this.btnBoost || this.keyBoost,
      missile,
      ready: this.ready,
    };
  }

  private tick(dt: number) {
    const player = this.logic.player;
    const input = this.readInput();

    this.logic.update(dt, input);
    this.consumeEvents();
    this.rush += (player.boostT - this.rush) * Math.min(1, dt * 14);

    // 加速尾流：鱼尾后面拖一串气泡
    if (player.boosting && !player.dead) {
      this.trailT -= dt;
      if (this.trailT <= 0) {
        this.trailT = 0.045;
        const a = player.angle + Math.PI + (Math.random() - 0.5) * 0.6;
        const d = player.r * 1.1;
        this.particles.push({
          kind: 'bubble',
          x: player.x + Math.cos(a) * d,
          y: player.y + Math.sin(a) * d,
          vx: Math.cos(a) * 40 + (Math.random() - 0.5) * 30,
          vy: Math.sin(a) * 40 - 26,
          life: 0.5, ttl: 0.5,
          size: 1.6 + Math.random() * 2.4,
          color: 'rgba(210,240,255,0.7)',
        });
      }
    }

    // 镜头：跟随玩家，按等级缓慢拉远；冲刺时再拉一点，速度感更足。
    // 100 级时体型是 1 级的 6 倍（`GM-fish-10`），镜头系数必须跟着放缓 ——
    // 旧公式 `1.15 - 0.055×(lv-1)` 在 18 级就撞到 0.72 的下限，之后再也拉不远。
    const baseZoom = Math.max(0.52, 1.15 - 0.0055 * (player.level - 1));
    const targetZoom = baseZoom * (1 - 0.06 * this.rush);
    this.zoom += (targetZoom - this.zoom) * Math.min(1, dt * 4);

    // 朝行进方向前视一点：前面看得更多，追猎物也更好瞄
    const look = 44 + 70 * this.rush;
    const followX = player.x + Math.cos(player.angle) * look;
    const followY = player.y + Math.sin(player.angle) * look;
    if (!this.camInit) {
      this.camX = followX;
      this.camY = followY;
      this.camInit = true;
    } else {
      const k = Math.min(1, dt * 7);
      this.camX += (followX - this.camX) * k;
      this.camY += (followY - this.camY) * k;
    }
    const halfH = this.cssH / 2 / this.zoom;
    // 横向不再夹镜头（`GM-fish-12`）：世界往两边无限延伸，夹住就等于把玩家按在原地。
    // 纵向仍然是真实边界（海面到海底），到顶/到底就停住，不会露出天外的空白。
    this.camY = halfH * 2 >= ARENA.h ? ARENA.h / 2 : Math.max(halfH, Math.min(ARENA.h - halfH, this.camY));

    // 粒子
    for (const p of this.particles) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'text') p.vy += 26 * dt;
      if (p.kind === 'spark') { p.vx *= 0.94; p.vy *= 0.94; }
      if (p.kind === 'bubble') p.x += Math.sin(this.time * 6 + p.x) * 8 * dt;
      if (p.kind === 'ring') p.size += 220 * dt;
    }
    this.particles = this.particles.filter(p => p.life > 0);

    this.shake *= Math.exp(-dt / 0.09);
    this.hintT = Math.max(0, this.hintT - dt);

    // 血条滞后条：掉血时白条慢慢追下来，给「刚被咬了多少」一个余像
    const hpFrac = Math.max(0, player.hp / player.maxHp);
    this.hpLag += (hpFrac - this.hpLag) * Math.min(1, dt * 3.5);
    if (this.hpLag < hpFrac) this.hpLag = hpFrac;

    if (this.logic.state.over && !this.overFired) {
      this.overFired = true;
      this.onOver?.();
    }
  }

  private consumeEvents() {
    for (const e of this.logic.drainEvents()) this.onEvent(e);
  }

  private onEvent(e: FishEvent) {
    switch (e.type) {
      case 'bite':
        // 咬空也有水花：一口下去有反馈，玩家才知道「这口生效了」
        for (let i = 0; i < 4; i++) {
          const a = Math.random() * TAU;
          const sp = 40 + Math.random() * 60;
          this.particles.push({
            kind: 'bubble', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
            life: 0.34, ttl: 0.34, size: 1.5 + Math.random() * 2, color: 'rgba(200,235,255,0.6)',
          });
        }
        break;
      case 'hit':
        this.particles.push({
          kind: 'text', x: e.x, y: e.y, vx: (Math.random() - 0.5) * 18, vy: -46,
          life: 0.75, ttl: 0.75, size: 15, color: e.player ? '#fde68a' : '#fecaca',
          text: `-${e.value ?? 0}`,
        });
        for (let i = 0; i < 6; i++) {
          const a = Math.random() * TAU;
          const sp = 70 + Math.random() * 110;
          this.particles.push({
            kind: 'spark', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
            life: 0.32, ttl: 0.32, size: 1.6 + Math.random() * 2, color: '#fca5a5',
          });
        }
        // 咬中：一圈白色冲击环
        this.particles.push({
          kind: 'ring', x: e.x, y: e.y, vx: 0, vy: 0,
          life: 0.26, ttl: 0.26, size: 8, color: 'rgba(255,255,255,0.85)',
        });
        if (e.player) this.shake = Math.min(9, this.shake + 5);
        break;
      case 'kill':
        for (let i = 0; i < 14; i++) {
          const a = Math.random() * TAU;
          const sp = 30 + Math.random() * 90;
          this.particles.push({
            kind: 'bubble', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30,
            life: 0.9, ttl: 0.9, size: 2 + Math.random() * 3, color: 'rgba(210,235,255,0.75)',
          });
        }
        if (e.player) {
          this.particles.push({
            kind: 'text', x: e.x, y: e.y - 24, vx: 0, vy: -20,
            life: 1, ttl: 1, size: 17, color: '#fca5a5', text: '击杀',
          });
        }
        break;
      case 'levelup':
        this.particles.push({
          kind: 'ring', x: e.x, y: e.y, vx: 0, vy: 0,
          life: 0.65, ttl: 0.65, size: 18, color: 'rgba(253,224,71,0.9)',
        });
        this.particles.push({
          kind: 'text', x: e.x, y: e.y - 34, vx: 0, vy: -26,
          life: 1.1, ttl: 1.1, size: 20, color: '#fde047', text: `Lv.${e.value}`,
        });
        break;
      case 'eat':
        // 咬到肉才有的反馈：回血是绿字，经验是青字 —— 一眼能分出「这块肉干了什么」。
        // `GM-fish-12` 起一口只给一部分，数字全是整数（逻辑层已取整），不会出现浮点尾巴。
        this.particles.push({
          kind: 'text', x: e.x, y: e.y, vx: (Math.random() - 0.5) * 12, vy: -42,
          life: 0.7, ttl: 0.7, size: e.heal ? 13 : 12,
          color: e.heal ? '#86efac' : '#5eead4',
          text: e.heal ? `+${e.value ?? 0} 血` : `+${e.value ?? 0}`,
        });
        // 每咽一口都掉一点碎屑：大块肉要好几口，得有「咬到了」的即时手感
        for (let i = 0; i < 4; i++) {
          const a = Math.random() * TAU;
          const sp = 30 + Math.random() * 70;
          this.particles.push({
            kind: 'spark', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
            life: 0.3, ttl: 0.3, size: 1.2 + Math.random() * 1.8, color: '#fca5a5',
          });
        }
        break;
      case 'pickup':
        // 捡到导弹：一圈金色扩散环 + 「导弹 +1」
        this.particles.push({
          kind: 'ring', x: e.x, y: e.y, vx: 0, vy: 0,
          life: 0.5, ttl: 0.5, size: 14, color: 'rgba(253,224,71,0.9)',
        });
        this.particles.push({
          kind: 'text', x: e.x, y: e.y - 26, vx: 0, vy: -28,
          life: 1, ttl: 1, size: 15, color: '#fde047', text: `导弹 ${e.value ?? 1}`,
        });
        break;
      case 'fire':
        this.shake = Math.min(7, this.shake + 2.5);
        for (let i = 0; i < 8; i++) {
          const a = Math.random() * TAU;
          this.particles.push({
            kind: 'spark', x: e.x, y: e.y, vx: Math.cos(a) * 90, vy: Math.sin(a) * 90,
            life: 0.3, ttl: 0.3, size: 1.6 + Math.random() * 2, color: '#fbbf24',
          });
        }
        break;
      case 'boom':
        this.shake = 13;
        for (let i = 0; i < 26; i++) {
          const a = Math.random() * TAU;
          const sp = 60 + Math.random() * 240;
          this.particles.push({
            kind: 'spark', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
            life: 0.35 + Math.random() * 0.35, ttl: 0.7,
            size: 2 + Math.random() * 3,
            color: i % 3 === 0 ? '#fff7cc' : i % 3 === 1 ? '#fdba74' : '#f87171',
          });
        }
        for (let i = 0; i < 3; i++) {
          this.particles.push({
            kind: 'ring', x: e.x, y: e.y, vx: 0, vy: 0,
            life: 0.4 + i * 0.12, ttl: 0.4 + i * 0.12,
            size: 18 + i * 14, color: `rgba(255,${i === 0 ? 245 : 190},150,${0.85 - i * 0.22})`,
          });
        }
        break;
      case 'bump':
        // 撞珊瑚：轻微震屏 + 几点碎屑，告诉玩家「这里有东西」
        this.shake = Math.min(6, this.shake + 3);
        for (let i = 0; i < 5; i++) {
          const a = Math.random() * TAU;
          this.particles.push({
            kind: 'spark', x: e.x, y: e.y, vx: Math.cos(a) * 50, vy: Math.sin(a) * 50,
            life: 0.4, ttl: 0.4, size: 1.4 + Math.random() * 2, color: 'rgba(255,190,170,0.85)',
          });
        }
        break;
      case 'death':
        this.shake = 14;
        break;
      default:
        break;
    }
  }

  // ===== 绘制 =====

  private sx(x: number): number {
    return (x - this.camX) * this.zoom + this.cssW / 2;
  }

  private sy(y: number): number {
    return (y - this.camY) * this.zoom + this.cssH / 2;
  }

  private view(): BackdropView {
    return {
      camX: this.camX,
      camY: this.camY,
      zoom: this.zoom,
      w: this.cssW,
      h: this.cssH,
      time: this.time,
      rush: this.rush,
    };
  }

  private draw() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    this.backdrop.drawBack(ctx, this.view());

    ctx.save();
    if (this.shake > 0.2) {
      ctx.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
    }
    this.drawCoral();
    this.drawMeat();
    this.drawPickups();
    this.drawFish();
    // 嘴里那块肉画在鱼之后：不然整条鱼把它盖住，玩家看不到「还剩几口」
    this.drawMeatOnTop();
    this.drawMissiles();
    this.drawParticles();
    this.backdrop.drawFront(ctx, this.view());
    ctx.restore();

    this.drawVignette();
    this.drawRushLines();
    if (!this.ready) {
      this.drawHud();
      this.drawStick();
    }
  }

  private drawVignette() {
    const ctx = this.ctx;
    const vg = ctx.createRadialGradient(
      this.cssW / 2, this.cssH / 2, Math.min(this.cssW, this.cssH) * 0.36,
      this.cssW / 2, this.cssH / 2, Math.max(this.cssW, this.cssH) * 0.75,
    );
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,8,18,0.55)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, this.cssW, this.cssH);
  }

  /**
   * 加速速度线：**贴着屏幕边缘**往外拉。
   *
   * 第一版从「半径 0.5×对角」开始，结果细线横穿画面中间，像玻璃上的划痕。
   * 现在按每个角度到屏幕边框的距离算起点，只在最外圈出现，才有「往外冲」的感觉。
   */
  private drawRushLines() {
    const a = this.rush;
    if (a < 0.04) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const cx = this.cssW / 2;
    const cy = this.cssH / 2;
    for (let i = 0; i < 34; i++) {
      const ang = (i / 34) * TAU + Math.sin(this.time * 1.2 + i) * 0.03;
      const ca = Math.abs(Math.cos(ang));
      const sa = Math.abs(Math.sin(ang));
      // 该方向上屏幕边框到中心的距离（超椭圆近似，够用）
      const rEdge = Math.min(ca > 1e-3 ? cx / ca : 1e9, sa > 1e-3 ? cy / sa : 1e9);
      const t2 = 0.5 + 0.5 * Math.sin(this.time * 8 + i * 2.7);
      const r0 = rEdge * (0.8 + 0.14 * t2);
      const len = Math.min(150, rEdge * 0.24) * a * (0.5 + t2 * 0.8);
      ctx.strokeStyle = `rgba(190,240,255,${0.22 * a * (0.3 + t2 * 0.7)})`;
      ctx.lineWidth = 1.4 + t2 * 1.4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      ctx.lineTo(cx + Math.cos(ang) * (r0 + len), cy + Math.sin(ang) * (r0 + len));
      ctx.stroke();
    }
    // 边缘蓝光：冲刺时水管壁往后刷的感觉
    const vg = ctx.createRadialGradient(cx, cy, Math.min(cx, cy) * 0.7, cx, cy, Math.hypot(cx, cy));
    vg.addColorStop(0, 'rgba(90,190,255,0)');
    vg.addColorStop(1, `rgba(120,210,255,${0.14 * a})`);
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, this.cssW, this.cssH);
    ctx.restore();
  }

  /**
   * 肉块（`GM-fish-12`：分口吃）。
   *
   * 视觉上要能一眼看出「这块还没吃完」：
   * - 每咽下一口，肉块缩一圈（`bitesLeft / bites`）；
   * - 外圈一道青色**咀嚼进度弧**（这一口嚼了多少）；
   * - 环上剩下几个小圆点 = 还要几口。
   *
   * **正在嚼的那块要画在鱼身上层**（`drawMeatOnTop`）：它就在鱼嘴里，
   * 画在鱼下面会被整条鱼盖掉 —— 玩家看不到肉在变小、也看不到进度。
   */
  private drawMeat() {
    const chewing = this.logic.player.chewOn;
    for (const m of this.logic.state.meat) {
      if (m.id === chewing) continue; // 留给 `drawMeatOnTop`
      this.drawOneMeat(m, false);
    }
  }

  /** 正在嚼的那块 + 它的进度环：压在鱼上面画，才不会被鱼头盖住 */
  private drawMeatOnTop() {
    const chewing = this.logic.player.chewOn;
    if (!chewing) return;
    const m = this.logic.state.meat.find(o => o.id === chewing);
    if (m) this.drawOneMeat(m, true);
  }

  private drawOneMeat(m: Meat, chewing: boolean) {
    const ctx = this.ctx;
    const x = this.sx(m.x);
    const y = this.sy(m.y);
    const eaten = 1 - m.bitesLeft / Math.max(1, m.bites);
    const r = m.r * this.zoom * (1 - 0.35 * eaten);
    if (x < -60 || x > this.cssW + 60 || y < -60 || y > this.cssH + 60) return;
    const fade = m.ttl < MEAT.fade ? 0.35 + 0.65 * Math.abs(Math.sin(m.ttl * 9)) : 1;
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.translate(x, y);
    // 正在嚼：跟着咬合节奏抖一下，比静止的肉块「有生命」
    const chomp = chewing ? 1 + 0.12 * Math.abs(Math.sin(this.time * 16)) : 1;
    const pulse = (1 + 0.05 * Math.sin(this.time * 3 + m.phase)) * chomp;
    ctx.scale(pulse, pulse);
    ctx.rotate(m.phase);

    // 不规则肉块：10 个方向轻微抖动（±12%），是「撕下来的肉」而不是尖角锥体
    ctx.beginPath();
    const n = 10;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const rr = r * (0.94 + 0.12 * Math.sin(m.phase * 3 + i * 2.1));
      const px = Math.cos(a) * rr;
      const py = Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    const grad = ctx.createRadialGradient(-r * 0.2, -r * 0.3, r * 0.15, 0, 0, r * 1.05);
    grad.addColorStop(0, m.from === 'corpse' ? '#ff8a8a' : '#f07a7a');
    grad.addColorStop(1, m.from === 'corpse' ? '#b32020' : '#a02626');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,210,210,0.55)';
    ctx.lineWidth = Math.max(1, r * 0.1);
    ctx.stroke();
    // 筋膜高光
    ctx.beginPath();
    ctx.moveTo(-r * 0.35, -r * 0.1);
    ctx.quadraticCurveTo(0, r * 0.28, r * 0.35, -r * 0.05);
    ctx.strokeStyle = 'rgba(255,235,235,0.5)';
    ctx.lineWidth = Math.max(1, r * 0.14);
    ctx.stroke();

    // 已经被啃掉的缺口：按剩余比例露出「骨头」的暗色弧
    if (eaten > 0.05) {
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, -Math.PI / 2, -Math.PI / 2 + TAU * eaten);
      ctx.strokeStyle = 'rgba(60,10,14,0.55)';
      ctx.lineWidth = Math.max(2, r * 0.5);
      ctx.stroke();
    }
    ctx.restore();

    // 下面这些画在屏幕空间（不跟着肉块旋转/缩放），小字才不歪
    const ringR = r * 1.12 + 2;
    if (m.chew > 0.02) {
      const p = Math.max(0, Math.min(1, m.chew / MEAT.chew));
      ctx.beginPath();
      ctx.arc(x, y, ringR, -Math.PI / 2, -Math.PI / 2 + TAU * p);
      ctx.strokeStyle = chewing ? 'rgba(94,234,212,0.95)' : 'rgba(94,234,212,0.45)';
      ctx.lineWidth = chewing ? 3 : 2;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    if (m.bites > 1) {
      // 剩余口数：环上一圈小点，吃得越少点越少
      for (let i = 0; i < m.bitesLeft; i++) {
        const a = -Math.PI / 2 + (i / Math.max(1, m.bites)) * TAU + TAU / (m.bites * 2);
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * (ringR + 5), y + Math.sin(a) * (ringR + 5), 1.9, 0, TAU);
        ctx.fillStyle = 'rgba(255,228,232,0.8)';
        ctx.fill();
      }
    }
  }

  /**
   * 珊瑚（`GM-fish-11` / `GM-fish-12`）。
   *
   * 它们**不在视差背景里** —— 是实体障碍，必须和鱼用同一套坐标（因子 1），
   * 否则「看着撞上了却没挡住」。v1.5 起横轴无限，礁石按区块生长：
   * 进入活动范围时用 `age` 做一个「从礁座里长出来」的动画，游远了整块被回收。
   */
  private drawCoral() {
    const ctx = this.ctx;
    for (const c of this.logic.state.coral) {
      const x = this.sx(c.x);
      const y = this.sy(c.y);
      const r = c.r * this.zoom;
      const m = r * 2.8;
      if (x < -m || x > this.cssW + m || y < -m || y > this.cssH + m) continue;
      const sway = Math.sin(this.time * 0.9 + c.phase) * 0.06;
      // 三套配色：粉珊瑚 / 紫珊瑚 / 青珊瑚 —— 和背景那些灰蓝礁石区分开
      const deep = c.tone < 0.36 ? '#b0463f' : c.tone < 0.7 ? '#7b3fa3' : '#1f7d76';
      const light = c.tone < 0.36 ? '#ef8a76' : c.tone < 0.7 ? '#c79bef' : '#67dcc4';

      // 生长动画：刚进入视野时从礁座里冒出来（不是「啪」地贴在海底）
      const grow = Math.max(0.05, Math.min(1, c.age / CORAL.grow));
      ctx.save();
      ctx.globalAlpha = 0.25 + 0.75 * grow;
      ctx.translate(x, y);
      ctx.scale(0.72 + 0.28 * grow, 0.4 + 0.6 * grow);
      ctx.rotate(sway);
      // 底部礁座：暗色台座，明示「这玩意儿是硬的」
      ctx.beginPath();
      ctx.ellipse(0, r * 0.66, r * 0.94, r * 0.36, 0, 0, TAU);
      ctx.fillStyle = 'rgba(9,28,42,0.62)';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, r * 0.56, r * 0.7, r * 0.24, 0, 0, TAU);
      ctx.fillStyle = 'rgba(28,62,80,0.9)';
      ctx.fill();

      ctx.lineCap = 'round';
      const n = c.arms;
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (i - (n - 1) / 2) * 0.46 + Math.sin(c.phase + i) * 0.08;
        const len = r * (0.86 + 0.24 * Math.sin(c.phase * 2 + i * 1.7));
        const tipX = Math.cos(a) * len;
        const tipY = Math.sin(a) * len * 1.06 + r * 0.3;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r * 0.1, r * 0.34);
        ctx.quadraticCurveTo(
          Math.cos(a) * len * 0.42 + Math.sin(c.phase + i) * r * 0.12,
          Math.sin(a) * len * 0.5 + r * 0.2,
          tipX, tipY,
        );
        ctx.strokeStyle = deep;
        ctx.lineWidth = Math.max(2.5, r * 0.2);
        ctx.stroke();
        // 枝头珊瑚虫
        ctx.beginPath();
        ctx.arc(tipX, tipY, Math.max(2, r * 0.13), 0, TAU);
        ctx.fillStyle = light;
        ctx.fill();
        // 一根小分叉
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(
          tipX + Math.cos(a + 0.85) * len * 0.26,
          tipY + Math.sin(a + 0.85) * len * 0.26,
        );
        ctx.lineWidth = Math.max(2, r * 0.12);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** 地上的导弹道具：金光照一圈 + 一枚悬停的鱼雷 */
  private drawPickups() {
    const ctx = this.ctx;
    for (const k of this.logic.state.pickups) {
      const x = this.sx(k.x);
      const y = this.sy(k.y) + Math.sin(this.time * 2.2 + k.phase) * 4;
      const r = Math.max(10, k.r * this.zoom);
      if (x < -80 || x > this.cssW + 80 || y < -80 || y > this.cssH + 80) continue;
      const fade = k.ttl < 6 ? 0.35 + 0.65 * Math.abs(Math.sin(k.ttl * 8)) : 1;
      ctx.save();
      ctx.globalAlpha = fade;
      const halo = ctx.createRadialGradient(x, y, r * 0.3, x, y, r * 3.2);
      halo.addColorStop(0, 'rgba(255,214,102,0.45)');
      halo.addColorStop(1, 'rgba(255,214,102,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(x - r * 3.2, y - r * 3.2, r * 6.4, r * 6.4);
      // 一圈呼吸的虚环：「这是能捡的东西」，和肉块区分开
      ctx.beginPath();
      ctx.arc(x, y, r * (1.55 + 0.2 * Math.sin(this.time * 2.6 + k.phase)), 0, TAU);
      ctx.strokeStyle = 'rgba(255,226,130,0.45)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.translate(x, y);
      ctx.rotate(-Math.PI / 4 + Math.sin(this.time * 1.3 + k.phase) * 0.14);
      this.torpedoBody(Math.max(17, r * 1.5));
      ctx.restore();
    }
  }

  /** 鱼雷弹体（道具与飞行中的导弹共用，局部坐标：头朝 +x） */
  private torpedoBody(L: number) {
    const ctx = this.ctx;
    const W = L * 0.3;
    // 尾翼
    ctx.fillStyle = '#8494a8';
    ctx.beginPath();
    ctx.moveTo(-L * 0.34, 0);
    ctx.lineTo(-L * 0.54, -W * 1.5);
    ctx.lineTo(-L * 0.46, 0);
    ctx.lineTo(-L * 0.54, W * 1.5);
    ctx.closePath();
    ctx.fill();
    // 弹体
    ctx.beginPath();
    ctx.moveTo(L * 0.5, 0);
    ctx.quadraticCurveTo(L * 0.3, -W * 0.9, -L * 0.1, -W * 0.7);
    ctx.lineTo(-L * 0.5, -W * 0.5);
    ctx.lineTo(-L * 0.5, W * 0.5);
    ctx.lineTo(-L * 0.1, W * 0.7);
    ctx.quadraticCurveTo(L * 0.3, W * 0.9, L * 0.5, 0);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, -W, 0, W);
    g.addColorStop(0, '#e8eef7');
    g.addColorStop(0.55, '#a8b6c8');
    g.addColorStop(1, '#6f7d90');
    ctx.fillStyle = g;
    ctx.fill();
    // 弹头
    ctx.beginPath();
    ctx.moveTo(L * 0.5, 0);
    ctx.quadraticCurveTo(L * 0.3, -W * 0.9, L * 0.12, -W * 0.62);
    ctx.lineTo(L * 0.12, W * 0.62);
    ctx.quadraticCurveTo(L * 0.3, W * 0.9, L * 0.5, 0);
    ctx.closePath();
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    // 舷窗
    ctx.beginPath();
    ctx.arc(-L * 0.08, 0, L * 0.09, 0, TAU);
    ctx.fillStyle = 'rgba(140,220,255,0.9)';
    ctx.fill();
  }

  /** 飞行中的导弹：尾焰 + 弹体（屏幕空间固定大小，多远都看得见） */
  private drawMissiles() {
    const ctx = this.ctx;
    for (const m of this.logic.state.missiles) {
      const x = this.sx(m.x);
      const y = this.sy(m.y);
      if (x < -90 || x > this.cssW + 90 || y < -90 || y > this.cssH + 90) continue;
      const L = 26;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(m.angle);
      // 尾焰
      const fl = 14 + Math.random() * 10;
      const fg = ctx.createLinearGradient(-L * 0.45, 0, -L * 0.45 - fl, 0);
      fg.addColorStop(0, 'rgba(255,246,200,0.95)');
      fg.addColorStop(0.4, 'rgba(255,170,70,0.7)');
      fg.addColorStop(1, 'rgba(255,120,40,0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.moveTo(-L * 0.45, -4.5);
      ctx.lineTo(-L * 0.45 - fl, 0);
      ctx.lineTo(-L * 0.45, 4.5);
      ctx.closePath();
      ctx.fill();
      this.torpedoBody(L);
      ctx.restore();

      // 拖尾烟（跟随世界坐标，所以用粒子更像「飞过的轨迹」）。
      // 暂停时不喷：tick 停了、粒子不会衰减，会一路堆到内存里。
      if (!this.paused) {
        this.particles.push({
          kind: 'bubble', x: m.x, y: m.y,
          vx: (Math.random() - 0.5) * 20, vy: (Math.random() - 0.5) * 20 - 12,
          life: 0.45, ttl: 0.45, size: 1.5 + Math.random() * 2, color: 'rgba(255,220,170,0.55)',
        });
      }
    }
  }

  private drawFish() {
    const player = this.logic.player;
    const list = this.logic.state.fish
      .filter(f => {
        const x = this.sx(f.x);
        const y = this.sy(f.y);
        const m = f.r * this.zoom * 3;
        return x > -m && x < this.cssW + m && y > -m && y < this.cssH + m;
      })
      .sort((a, b) => a.r - b.r);

    for (const f of list) this.drawOneFish(f, player);
  }

  private drawOneFish(f: Fish, player: Fish) {
    const ctx = this.ctx;
    const x = this.sx(f.x);
    const y = this.sy(f.y);
    const r = f.r * this.zoom;
    // 玩家：皮肤只覆盖配色/花纹，外形分档仍然看等级（`GM-fish-11`）
    const kind = f.isPlayer ? playerKindWithSkin(kindByKey(f.kind), this.skin) : kindByKey(f.kind);
    const alpha = f.dead ? Math.max(0, f.deadT / 0.6) : 1;
    if (alpha <= 0) return;

    const shape = kind.shape;
    const halfLen =
      shape === 'long' ? r * 1.95
        : shape === 'shark' ? r * 1.8
          : shape === 'flat' ? r * 1.35
            : shape === 'round' ? r * 1.2
              : shape === 'puffer' ? r * 1.02
                : r * 1.52;
    const halfH =
      shape === 'long' ? r * 0.6
        : shape === 'shark' ? r * 0.8
          : shape === 'flat' ? r * 1.02
            : shape === 'round' ? r * 0.96
              : shape === 'puffer' ? r * 1.0
                : r * 0.86;

    // 张嘴（0=闭 1=全开）：窗口一开始就全开，最后 40% 迅速合上 —— 是「咬」不是「慢慢张」
    const biteT = f.biteT / BITE.window;
    const gape = f.biteT > 0 ? Math.min(1, biteT * 2.5) : 0;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.rotate(f.angle);
    // 朝左时**垂直镜像**，而不是接着转 180°：转到 180° 鱼头朝左的同时肚子也朝上了，
    // 看起来像条翻肚的死鱼（`GM-fish-11` 的「应该镜像而不是旋转」）。
    // 镜像开关带滞回（`Fish.face`），垂直上下游时不会疯狂翻转。
    ctx.scale(1, f.face || 1);

    // 冲刺 / 加速时身体沿轴向拉长、横向收窄（挤压拉伸）
    const stretchX = 1 + 0.16 * f.lunge + 0.12 * (f.isPlayer ? this.rush : 0) + 0.07 * gape;
    const stretchY = 1 - 0.07 * f.lunge - 0.05 * (f.isPlayer ? this.rush : 0) - 0.03 * gape;
    ctx.scale(stretchX, stretchY);

    const wagSpeed = f.isPlayer ? (this.rush > 0.3 ? 15 : 9) : 7;
    const wag = Math.sin(this.time * wagSpeed + f.phase) * 0.36;

    // 尾巴（先画，压在身体下面）
    this.tailPath(shape, halfLen, r, wag);
    ctx.fillStyle = kind.fin;
    ctx.fill();

    // 背鳍
    if (shape === 'shark') {
      ctx.beginPath();
      ctx.moveTo(-halfLen * 0.16, -halfH * 0.94);
      ctx.lineTo(halfLen * 0.18, -halfH * 1.95);
      ctx.lineTo(halfLen * 0.5, -halfH * 0.9);
      ctx.closePath();
      ctx.fillStyle = kind.fin;
      ctx.fill();
    } else {
      // 背鳍：**压在身体上**的弧形三角。早先是个独立小椭圆，
      // 在 Lv1 那种十几像素的鱼身上会被看成「柠檬蒂」，完全不像鳍。
      ctx.beginPath();
      ctx.moveTo(halfLen * 0.40, -halfH * 0.56);
      ctx.quadraticCurveTo(halfLen * 0.06, -halfH * (1.34 + wag * 0.16), -halfLen * 0.38, -halfH * 0.64);
      ctx.quadraticCurveTo(-halfLen * 0.02, -halfH * 0.5, halfLen * 0.40, -halfH * 0.56);
      ctx.closePath();
      ctx.fillStyle = kind.fin;
      ctx.globalAlpha = alpha * 0.92;
      ctx.fill();
      ctx.globalAlpha = alpha;
    }

    // 河豚的刺
    if (shape === 'puffer') {
      ctx.fillStyle = '#e0a11b';
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        const px = Math.cos(a) * r * 0.98;
        const py = Math.sin(a) * r * 0.98;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(Math.cos(a + 0.12) * r * 0.9 + Math.cos(a) * r * 0.2, Math.sin(a + 0.12) * r * 0.9 + Math.sin(a) * r * 0.2);
        ctx.lineTo(Math.cos(a - 0.12) * r * 0.9, Math.sin(a - 0.12) * r * 0.9);
        ctx.closePath();
        ctx.fill();
      }
    }

    // 身体
    const grad = ctx.createLinearGradient(0, -halfH, 0, halfH);
    grad.addColorStop(0, kind.body);
    grad.addColorStop(0.58, kind.body);
    grad.addColorStop(1, kind.belly);
    this.bodyPath(shape, halfLen, halfH);
    ctx.fillStyle = grad;
    ctx.fill();
    // 极淡的暗描边：定义轮廓，避免小体型糊成一团色块
    ctx.strokeStyle = 'rgba(2,12,24,0.22)';
    ctx.lineWidth = Math.max(1, r * 0.07);
    ctx.stroke();

    // 体表花纹（`GM-fish-10`）：40 种鱼光靠配色分不清泰半，条纹/斑点给一点识别度。
    // 所有坐标都由固定的 `f.phase` 决定，不随帧变化 —— 否则斑点在鱼身上乱爬。
    if (kind.pattern === 'stripe') {
      ctx.save();
      this.bodyPath(shape, halfLen, halfH);
      ctx.clip();
      ctx.fillStyle = kind.key === 'clown' ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.5)';
      for (const ox of [-0.42, 0.02, 0.44]) {
        ctx.save();
        ctx.translate(halfLen * ox, 0);
        ctx.rotate(0.16);
        ctx.fillRect(-halfLen * 0.065, -halfH, halfLen * 0.13, halfH * 2);
        ctx.restore();
      }
      ctx.restore();
    } else if (kind.pattern === 'spot') {
      ctx.save();
      this.bodyPath(shape, halfLen, halfH);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      for (let i = 0; i < 7; i++) {
        const a = i * 2.399963 + f.phase;
        const rr = 0.26 + 0.44 * ((i % 3) / 2);
        ctx.beginPath();
        ctx.arc(Math.cos(a) * halfLen * rr, Math.sin(a) * halfH * rr, Math.max(1.2, r * 0.11), 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    // 受击闪白
    if (f.hurt > 0) {
      this.bodyPath(shape, halfLen, halfH);
      ctx.fillStyle = `rgba(255,255,255,${Math.min(0.85, f.hurt * 6)})`;
      ctx.fill();
    }

    // 胸鳍
    ctx.beginPath();
    ctx.ellipse(halfLen * 0.12, halfH * 0.42, halfLen * 0.22, halfH * 0.2, 0.5, 0, TAU);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fill();

    // 眼睛
    const eyeX = halfLen * 0.56;
    const eyeY = -halfH * 0.3;
    const eyeR = Math.max(1.9, r * 0.19);
    ctx.beginPath();
    ctx.arc(eyeX, eyeY, eyeR, 0, TAU);
    ctx.fillStyle = '#f8fbff';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(eyeX + eyeR * 0.32, eyeY, eyeR * 0.55, 0, TAU);
    ctx.fillStyle = '#0b1220';
    ctx.fill();

    this.drawMouth(f, halfLen, halfH, r, kind.shape, gape);

    ctx.restore();

    // 危险描边：只给 AI（玩家自己有金色描边）
    if (!f.isPlayer && !f.dead) {
      const diff = f.level - player.level;
      const color = diff >= 1 ? DANGER.up : diff === 0 ? DANGER.same : DANGER.down;
      ctx.save();
      ctx.globalAlpha = alpha * 0.7;
      ctx.strokeStyle = color;
      ctx.lineWidth = diff >= 1 ? 2 : 1.4;
      ctx.beginPath();
      ctx.ellipse(x, y, halfLen * 1.1, halfH * 1.32, f.angle, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }
    if (f.isPlayer) {
      ctx.save();
      ctx.globalAlpha = alpha * 0.9;
      ctx.strokeStyle = this.rush > 0.25 ? 'rgba(160,235,255,0.9)' : 'rgba(255,215,120,0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(x, y, halfLen * 1.12, halfH * 1.36, f.angle, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    // 等级数字（小鱼不画，避免糊）
    //
    // 偏移取「身体半长 + 0.3r」：比身体略高，又不至于像含尾巴那样飞出去太远
    // （100 级的鱼连尾巴有 4.6r 长，按尾巴算标签会飘到 140px 外，看不出属于哪条鱼）。
    // 尾巴偶尔会扫到标签，所以下面加了深色描边兜底。
    const halfMax = Math.max(halfLen, halfH) + r * 0.3;
    const labelY = y - halfMax - Math.max(8, r * 0.2);
    if (r > 12 && !f.dead) {
      ctx.save();
      ctx.globalAlpha = alpha * 0.95;
      ctx.font = `600 ${Math.max(10, Math.round(r * 0.5))}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // 描边：100 级时鱼比标签还宽，数字难免贴着身体，没描边就糊在鳞片上了
      ctx.lineWidth = Math.max(2, r * 0.18);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(2,10,22,0.72)';
      ctx.strokeText(String(f.level), x, labelY);
      ctx.fillStyle = f.isPlayer ? '#ffe9a8' : f.level > player.level ? '#ffd0d0' : '#e6f0ff';
      ctx.fillText(String(f.level), x, labelY);
      ctx.restore();
    }

    // 血条：只在掉血时显示
    if (!f.dead && f.hp < f.maxHp) {
      const w = r * 2.4;
      const bx = x - w / 2;
      const by = labelY - Math.max(13, r * 0.3);
      ctx.fillStyle = 'rgba(4,12,22,0.65)';
      ctx.fillRect(bx, by, w, 4);
      ctx.fillStyle = 'rgba(248,113,113,0.95)';
      ctx.fillRect(bx, by, w * Math.max(0, f.hp / f.maxHp), 4);
    }
  }

  /**
   * 身体轮廓（`GM-fish-10`）。
   *
   * 40 种鱼如果都用同一个椭圆，剪影上只剩「长宽比 + 配色」两个变量，远看还是同一条鱼换皮。
   * 按体型分两类：
   * - `shark` / `long`：鱼雷形 —— 前端收成一点（不是纯椭圆的圆头）、后端收到尾柄
   * - 其余：正椭圆（圆胖/扁宽靠 `halfLen : halfH` 的比例区分）
   *
   * 注意：`pattern` 的 clip 与受击闪白也走这个路径，否则条纹/斑点会糊到身体轮廓外面。
   */
  private bodyPath(shape: string, halfLen: number, halfH: number) {
    const ctx = this.ctx;
    ctx.beginPath();
    if (shape === 'shark' || shape === 'long') {
      ctx.moveTo(halfLen * 0.99, 0);
      ctx.quadraticCurveTo(halfLen * 0.52, -halfH * 1.12, -halfLen * 0.36, -halfH * 0.96);
      ctx.quadraticCurveTo(-halfLen * 0.88, -halfH * 0.68, -halfLen * 0.98, 0);
      ctx.quadraticCurveTo(-halfLen * 0.88, halfH * 0.68, -halfLen * 0.36, halfH * 0.96);
      ctx.quadraticCurveTo(halfLen * 0.52, halfH * 1.12, halfLen * 0.99, 0);
      ctx.closePath();
    } else {
      ctx.ellipse(0, 0, halfLen, halfH, 0, 0, TAU);
    }
  }

  /**
   * 尾巴（`GM-fish-10`）。
   *
   * - `shark`：**歪尾** —— 上叶更长更高、下叶短、中间内凹。这是鲨鱼剪影里最好认的一段，
   *   之前所有鱼共用扇形尾，沙丁鱼和巨齿鲨的尾巴一模一样。
   * - `long`：窄叉尾（两片尖叶），配合细长身体像梭鱼/鳗鱼。
   * - 其余：原来的扇形尾。
   *
   * 三套都要跟着 `wag` 摆，否则「身体在动、尾巴不动」。
   */
  private tailPath(shape: string, halfLen: number, r: number, wag: number) {
    const ctx = this.ctx;
    const tailX = -halfLen * 0.86;
    ctx.beginPath();
    if (shape === 'shark') {
      ctx.moveTo(tailX + r * 0.1, 0);
      // 上叶：更长更高
      ctx.quadraticCurveTo(tailX - r * 0.8, wag * r * 0.5 - r * 0.5, tailX - r * 1.26, wag * r * 1.6 - r * 1.16);
      // 内凹回尾柄
      ctx.quadraticCurveTo(tailX - r * 0.7, wag * r * 0.5 - r * 0.14, tailX - r * 0.34, 0);
      // 下叶：短一些
      ctx.quadraticCurveTo(tailX - r * 0.66, wag * r * 0.5 + r * 0.2, tailX - r * 1.02, wag * r * 1.6 + r * 0.82);
      ctx.quadraticCurveTo(tailX - r * 0.6, wag * r * 0.4 + r * 0.22, tailX + r * 0.1, 0);
    } else if (shape === 'long') {
      ctx.moveTo(tailX + r * 0.12, 0);
      ctx.lineTo(tailX - r * 1.14, wag * r * 1.5 - r * 0.86);
      ctx.lineTo(tailX - r * 0.7, wag * r * 0.4);
      ctx.lineTo(tailX - r * 1.14, wag * r * 1.5 + r * 0.86);
      ctx.closePath();
    } else {
      ctx.moveTo(tailX, 0);
      ctx.quadraticCurveTo(tailX - r * 0.5, wag * r * 0.7, tailX - r * 1.05, wag * r * 1.5 - r * 0.72);
      ctx.quadraticCurveTo(tailX - r * 0.62, wag * r * 0.5, tailX - r * 1.05, wag * r * 1.5 + r * 0.72);
      ctx.closePath();
    }
  }

  /**
   * 嘴（`GM-fish-08`）：闭合时是一条唇线，张开时露出暗红口腔 + 上下两排牙，
   * 张开的瞬间还带一道白色咬合弧。鱼「做动作」全靠这里 —— 之前只有一根竖线，看不出在咬。
   */
  private drawMouth(
    f: Fish, halfLen: number, halfH: number, r: number, shape: string, gape: number,
  ) {
    const ctx = this.ctx;
    const tipX = halfLen * 0.99;
    const teeth = shape === 'shark' || shape === 'long' || f.isPlayer;

    if (gape < 0.05) {
      // 闭合：一条微微上扬的唇线
      ctx.beginPath();
      ctx.moveTo(tipX - halfLen * 0.16, -halfH * 0.06);
      ctx.quadraticCurveTo(tipX, halfH * 0.04, tipX - halfLen * 0.14, halfH * 0.2);
      ctx.strokeStyle = 'rgba(18,28,44,0.5)';
      ctx.lineWidth = Math.max(1, r * 0.09);
      ctx.stroke();
      return;
    }

    const gapeH = halfH * (0.2 + 0.95 * gape);
    const depth = halfLen * (0.26 + 0.22 * gape);

    // 口腔：从吻端向后收口的深红楔形
    ctx.beginPath();
    ctx.moveTo(tipX, -gapeH);
    ctx.quadraticCurveTo(tipX - depth * 1.15, 0, tipX, gapeH);
    ctx.quadraticCurveTo(tipX - depth * 0.5, 0, tipX, -gapeH);
    ctx.closePath();
    const mg = ctx.createLinearGradient(tipX - depth, 0, tipX, 0);
    mg.addColorStop(0, '#3b0c16');
    mg.addColorStop(1, '#7a1a26');
    ctx.fillStyle = mg;
    ctx.fill();

    // 唇缘
    ctx.beginPath();
    ctx.moveTo(tipX, -gapeH);
    ctx.quadraticCurveTo(tipX - depth * 1.15, 0, tipX, gapeH);
    ctx.strokeStyle = 'rgba(20,28,42,0.55)';
    ctx.lineWidth = Math.max(1, r * 0.1);
    ctx.stroke();

    // 牙：上下各 3 颗小三角，朝口腔内侧
    if (teeth) {
      const n = 3;
      ctx.fillStyle = '#f4f9ff';
      for (let i = 0; i < n; i++) {
        const t = 0.24 + (i / (n - 1)) * 0.46;
        const bx = tipX - depth * (1.02 - t * 0.5);
        const up = -gapeH * (1 - t * 0.5);
        const tw = Math.max(1.6, r * 0.1);
        const th = Math.max(2.4, r * 0.16);
        ctx.beginPath();
        ctx.moveTo(bx - tw, up);
        ctx.lineTo(bx, up + th);
        ctx.lineTo(bx + tw, up);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(bx - tw, -up);
        ctx.lineTo(bx, -up - th);
        ctx.lineTo(bx + tw, -up);
        ctx.closePath();
        ctx.fill();
      }
    }

    // 咬合瞬间的白弧（张嘴越大越亮，合上前最明显）
    if (gape > 0.55) {
      const a = (gape - 0.55) / 0.45;
      ctx.beginPath();
      ctx.arc(tipX - depth * 0.35, 0, gapeH * 1.25, -0.9, 0.9);
      ctx.strokeStyle = `rgba(255,255,255,${0.45 * a})`;
      ctx.lineWidth = Math.max(1.2, r * 0.12);
      ctx.stroke();
    }
  }

  private drawParticles() {
    const ctx = this.ctx;
    for (const p of this.particles) {
      const a = Math.max(0, p.life / p.ttl);
      if (p.kind === 'text') {
        ctx.save();
        ctx.globalAlpha = a;
        ctx.font = `700 ${p.size}px ui-sans-serif, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillStyle = p.color;
        ctx.shadowColor = 'rgba(0,0,0,0.65)';
        ctx.shadowBlur = 4;
        ctx.fillText(p.text ?? '', this.sx(p.x), this.sy(p.y));
        ctx.restore();
      } else if (p.kind === 'ring') {
        ctx.save();
        ctx.globalAlpha = a * 0.9;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(this.sx(p.x), this.sy(p.y), p.size * this.zoom, 0, TAU);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.save();
        ctx.globalAlpha = a * 0.85;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(this.sx(p.x), this.sy(p.y), p.size, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  // ===== HUD =====

  private drawHud() {
    const ctx = this.ctx;
    const p = this.logic.player;
    // 小屏（手机横屏只有 ~390px 高）整体缩小 HUD，否则一块面板吃掉四分之一屏幕。
    // 缩放在「虚拟尺寸」里做：vw/vh 是缩放后的坐标系，所有坐标照旧按 vw/vh 算。
    const k = Math.max(0.72, Math.min(1, Math.min(this.cssW / 1000, this.cssH / 560)));
    const vw = this.cssW / k;
    const vh = this.cssH / k;
    ctx.save();
    ctx.scale(k, k);
    const pad = 16;
    const panelW = 292;
    const panelH = 96;
    const barX = pad + 68;
    const barW = 128;

    // 左上：等级 + 血条 + 经验 + 加速能量
    ctx.save();
    ctx.fillStyle = 'rgba(4,14,26,0.78)';
    this.roundRect(pad, pad, panelW, panelH, 12);
    ctx.fill();

    // 等级圆章
    ctx.beginPath();
    ctx.arc(pad + 34, pad + 40, 21, 0, TAU);
    const lg = ctx.createLinearGradient(pad + 14, pad + 18, pad + 54, pad + 62);
    lg.addColorStop(0, '#ffd166');
    lg.addColorStop(1, '#f08a2c');
    ctx.fillStyle = lg;
    ctx.fill();
    ctx.fillStyle = '#3a2000';
    // 100 级的数字是三位，18px 会从圆章里溢出来
    ctx.font = `700 ${p.level >= 100 ? 13 : 18}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(p.level), pad + 34, pad + 41);

    // 血条（白条滞后）
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    this.roundRect(barX, pad + 14, barW, 12, 6);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    this.roundRect(barX, pad + 14, barW * Math.min(1, this.hpLag), 12, 6);
    ctx.fill();
    const hpFrac = Math.max(0, p.hp / p.maxHp);
    const hg = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    hg.addColorStop(0, '#ef4444');
    hg.addColorStop(1, '#fb923c');
    ctx.fillStyle = hg;
    this.roundRect(barX, pad + 14, Math.max(4, barW * hpFrac), 12, 6);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    // 血量可能是小数（回血按帧累加），显示一律走 `fmtNum` 取整 —— `GM-fish-12` 的
    // 「数字别带一串小数」不只管飘字，HUD 也一样。
    ctx.fillText(`${fmtNum(p.hp)}/${fmtNum(p.maxHp)}`, barX + barW + 8, pad + 20);

    // 经验条（100 级后需求上万，条还是按比例，文字走万/亿缩写）
    const need = xpToNext(p.level);
    const xpFrac = need > 0 ? Math.max(0, Math.min(1, p.xp / need)) : 1;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    this.roundRect(barX, pad + 34, barW, 7, 3.5);
    ctx.fill();
    ctx.fillStyle = p.level >= MAX_LEVEL ? 'rgba(253,224,71,0.9)' : '#38e0d0';
    this.roundRect(barX, pad + 34, Math.max(2, barW * xpFrac), 7, 3.5);
    ctx.fill();

    // 加速能量条：能点火是青色，冷却中/见底变灰（和 XP 条区分开）
    const ready = p.boostCd <= 0 && (p.boost >= BOOST.minStart || p.boosting);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    this.roundRect(barX, pad + 48, barW, 7, 3.5);
    ctx.fill();
    const bg = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    if (ready) {
      bg.addColorStop(0, '#60a5fa');
      bg.addColorStop(1, '#93e7ff');
    } else {
      bg.addColorStop(0, '#475569');
      bg.addColorStop(1, '#64748b');
    }
    ctx.fillStyle = bg;
    this.roundRect(barX, pad + 48, Math.max(2, barW * p.boost), 7, 3.5);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = 'rgba(190,235,255,0.72)';
    ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText(
      p.level >= MAX_LEVEL ? '已满级' : `经验 ${fmtNum(p.xp)} / ${fmtNum(need)}`,
      barX, pad + 74,
    );
    if (!this.coarse) {
      ctx.textAlign = 'right';
      ctx.fillStyle = ready ? 'rgba(147,231,255,0.85)' : 'rgba(148,163,184,0.8)';
      ctx.fillText(p.boostCd > 0 ? '冲刺冷却' : '冲刺 SHIFT', barX + barW + 34, pad + 74);
    }

    // 导弹存量（`GM-fish-11`）：捡到才显示 —— 一发都没有时画个「×0」只会占地方
    if (p.missiles > 0) {
      const by = pad + panelH + 12;
      const bw = 118;
      ctx.fillStyle = 'rgba(4,14,26,0.74)';
      this.roundRect(pad, by, bw, 30, 10);
      ctx.fill();
      ctx.strokeStyle = 'rgba(253,224,71,0.35)';
      ctx.lineWidth = 1;
      this.roundRect(pad, by, bw, 30, 10);
      ctx.stroke();
      ctx.save();
      ctx.translate(pad + 19, by + 15);
      ctx.rotate(-Math.PI / 4);
      this.torpedoBody(16);
      ctx.restore();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffe08a';
      ctx.font = '700 13px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(`×${p.missiles}`, pad + 34, by + 16);
      if (!this.coarse) {
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(253,224,71,0.62)';
        ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText('Q 发射', pad + bw - 8, by + 16);
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }

    // 右上：分数 / 击杀 / 时间
    const rightX = vw - pad;
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = '700 24px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText(fmtNum(this.logic.score()), rightX, pad + 14);
    ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(180,215,240,0.8)';
    ctx.fillText(`击杀 ${fmtNum(this.logic.state.kills)} · 吃肉 ${fmtNum(this.logic.state.eaten)}`, rightX, pad + 34);
    ctx.fillText(formatTime(this.logic.state.time), rightX, pad + 52);

    // 首次操作提示
    if (this.hintT > 0 && !this.logic.state.over) {
      const a = Math.min(1, this.hintT / 1.2);
      ctx.globalAlpha = a * 0.85;
      ctx.textAlign = 'center';
      ctx.font = '600 13px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = '#cfe8ff';
      // 提示里点名「咬开肉」：v1.2 起不咬就吃不到，只写「右键咬」玩家会以为是攻击专用
      const hint = this.coarse
        ? '左摇杆转向 · 右下「咬」咬鱼也咬肉 · 大块肉要贴着多嚼几口 · 左右可以一直游'
        : '左键按住游动 · 右键咬鱼/咬肉 · 大块肉要多嚼几口 · Shift 冲刺 · Q 导弹';
      ctx.fillText(hint, vw / 2, vh - 26);
      ctx.globalAlpha = 1;
    }
    ctx.restore(); // 内层（面板）
    ctx.restore(); // 外层（HUD 缩放）
  }

  /** 摇杆：按下时画实体，没按过时画一个幽灵基座（告诉玩家「手放这儿」） */
  private drawStick() {
    const ctx = this.ctx;
    const R = this.stickR;
    const active = this.stick.on;
    if (!active && (this.stickSeen || this.mouse.down || !this.coarse)) return;

    const cx = active ? this.stick.cx : this.cssW * 0.16;
    const cy = active ? this.stick.cy : this.cssH - R - 34;
    const dx = active ? this.stick.dx : 0;
    const dy = active ? this.stick.dy : 0;
    const alpha = active ? 0.5 : 0.16;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fillStyle = 'rgba(10,30,48,0.35)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(160,215,255,0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 内圈刻度
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.55, 0, TAU);
    ctx.strokeStyle = 'rgba(160,215,255,0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 摇杆头
    const kx = cx + dx * R * 0.78;
    const ky = cy + dy * R * 0.78;
    ctx.beginPath();
    ctx.arc(kx, ky, R * 0.34, 0, TAU);
    const kg = ctx.createRadialGradient(kx - R * 0.1, ky - R * 0.12, R * 0.05, kx, ky, R * 0.36);
    kg.addColorStop(0, 'rgba(210,240,255,0.95)');
    kg.addColorStop(1, 'rgba(90,170,225,0.85)');
    ctx.fillStyle = kg;
    ctx.fill();
    ctx.restore();
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number) {
    const ctx = this.ctx;
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
}

/** HUD 用：上万的经验/血量缩成「万 / 亿」，否则 10px 的字会挤出面板 */
function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (n < 10000) return String(Math.round(n));
  if (n < 1e8) return `${(n / 1e4).toFixed(n < 1e5 ? 2 : 1)}万`;
  return `${(n / 1e8).toFixed(1)}亿`;
}

function formatTime(sec: number): string {
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export default FishScene;

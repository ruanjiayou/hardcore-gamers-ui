/**
 * 鱼吃鱼：视差海景（`GM-fish-09` / `GM-fish-11` / `GM-fish-12`）。
 *
 * 第一版背景是「屏幕空间渐变 + 几个固定光斑」，镜头怎么动画面都不动 ——
 * 玩家反馈「看不出在移动」。这里改成**世界坐标 + 分层视差**：
 *
 * | 层 | 因子 | 内容 |
 * |----|------|------|
 * | 海沟剪影 | 0.10 | 远处巨大的暗色山脊 |
 * | 远礁 | 0.28 | 模糊的岩丘 |
 * | 礁丛 | 0.55 | 珊瑚、海草、水母 |
 * | 世界层 | 1.00 | 碎石、小海草丛、浮游颗粒（和鱼同速，最容易看出位移）|
 * | 前景 | 1.36 | 大团水草/水母影子，飞快掠过（最强的速度感）|
 *
 * 投影公式：`屏幕 = (世界 - 镜头) × zoom × 因子 + 半屏`。
 * 因子 < 1 的东西又小又慢，因子 > 1 的又大又快 —— 这样「远近一起动」。
 *
 * `GM-fish-11` 起世界**顶上是天空**：`SURFACE_Y` 以上画天空（太阳、云、地平线），
 * 以下画海水，两层之间是起伏的水面线。水面以上的装饰物一律裁掉 —— 珊瑚不能长在天上。
 *
 * `GM-fish-12` 起横向**无限**：每层按自己的周期平铺（`TILE` × `ARENA.w`），
 * 镜头往一个方向走多久都有新东西路过。远层周期更大 —— 既省绘制次数，
 * 也符合「远处的东西变化慢」。
 */
import { ARENA, SURFACE_Y } from './config';

const TAU = Math.PI * 2;

/** 超出世界范围的余量（y 方向的世界外延） */
const PAD = 1100;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Kind = 'ridge' | 'mound' | 'coral' | 'kelp' | 'jelly' | 'rock' | 'weed' | 'drift';

/** 每类物件的视差因子 */
const FACTOR: Record<Kind, number> = {
  ridge: 0.1,
  mound: 0.28,
  coral: 0.55,
  kelp: 0.55,
  jelly: 0.72,
  rock: 1,
  weed: 1,
  drift: 1.36,
};

/**
 * 每类物件的平铺周期（× `ARENA.w`，`GM-fish-12`）。
 *
 * 远层（0.1 / 0.28）在屏幕上被压得很扁，如果和近层一样是 4800 一个周期，
 * 每屏要画十来个副本 —— 又费又密。周期放大到 2~3 倍，视觉上仍然是「无限远的海沟」，
 * 绘制量却只有一两个副本。
 */
const TILE: Record<Kind, number> = {
  ridge: 3,
  mound: 2,
  coral: 1,
  kelp: 1,
  jelly: 2,
  rock: 1,
  weed: 1,
  drift: 1,
};

interface Deco {
  kind: Kind;
  x: number;
  y: number;
  /** 世界单位尺寸 */
  s: number;
  /** 相位：摆动/闪烁错开 */
  ph: number;
  rot: number;
  /** 0~1 色相微扰 */
  tone: number;
}

interface Mote {
  x: number;
  y: number;
  r: number;
  ph: number;
  sp: number;
}

interface Cloud {
  /** 世界 x（只吃 0.05 的视差，基本上「挂在天上不动」） */
  x: number;
  /** 离水面的高度（屏幕像素 @zoom 1） */
  up: number;
  /** 云团宽度 */
  s: number;
  sp: number;
  tone: number;
}

export interface BackdropView {
  camX: number;
  camY: number;
  zoom: number;
  w: number;
  h: number;
  time: number;
  /** 玩家的速度比例（1 = 巡航），用来给浮游颗粒加拖尾 */
  rush: number;
}

export class Backdrop {
  private decos: Deco[] = [];
  private motes: Mote[] = [];
  private clouds: Cloud[] = [];
  /** 按因子分组，绘制时从远到近 */
  private groups: { f: number; list: Deco[] }[] = [];

  constructor(seed = 0x51a7c3) {
    const rnd = mulberry32(seed);
    const put = (kind: Kind, n: number, sMin: number, sMax: number, yMin: number, yMax: number) => {
      // 横向平铺（`GM-fish-12`）：对象均匀撒在**一个周期**内，个数按周期倍数放大，
      // 这样每层的「每屏密度」和旧版一致，而周期本身可以远大于一屏。
      const period = ARENA.w * TILE[kind];
      for (let i = 0; i < n * TILE[kind]; i++) {
        this.decos.push({
          kind,
          x: rnd() * period,
          y: yMin + rnd() * (yMax - yMin),
          s: sMin + rnd() * (sMax - sMin),
          ph: rnd() * TAU,
          rot: (rnd() - 0.5) * 0.5,
          tone: rnd(),
        });
      }
    };

    // 所有水下装饰都从海面以下开始长（`GM-fish-11` 加了天空，长到天上的水草很出戏）
    put('ridge', 10, 520, 1200, SURFACE_Y + 620, ARENA.h + 300);
    put('mound', 18, 200, 420, SURFACE_Y + 260, ARENA.h + 240);
    put('coral', 30, 46, 110, SURFACE_Y + 130, ARENA.h - 30);
    put('kelp', 26, 120, 280, SURFACE_Y + 170, ARENA.h + 320);
    put('jelly', 13, 18, 34, SURFACE_Y + 120, ARENA.h - 70);
    put('rock', 56, 16, 52, SURFACE_Y + 80, ARENA.h - 20);
    put('weed', 42, 16, 40, SURFACE_Y + 80, ARENA.h - 10);
    put('drift', 16, 60, 150, SURFACE_Y - 60, ARENA.h + 400);

    // 浮游颗粒：只在水里（水面以上不该有浮游生物），横向同样按一个周期平铺
    for (let i = 0; i < 280; i++) {
      this.motes.push({
        x: rnd() * ARENA.w,
        y: SURFACE_Y + rnd() * (ARENA.h - SURFACE_Y + PAD),
        r: 0.5 + rnd() * 1.6,
        ph: rnd() * TAU,
        sp: 5 + rnd() * 16,
      });
    }

    for (let i = 0; i < 9; i++) {
      this.clouds.push({
        x: rnd() * (ARENA.w + 900) - 300,
        up: 90 + rnd() * 320,
        s: 90 + rnd() * 170,
        sp: 3 + rnd() * 7,
        tone: rnd(),
      });
    }

    const fs = Array.from(new Set(this.decos.map(d => FACTOR[d.kind]))).sort((a, b) => a - b);
    this.groups = fs.map(f => ({ f, list: this.decos.filter(d => FACTOR[d.kind] === f) }));
  }

  // ===== 对外 =====

  /** 海面在屏幕上的 y（和水面线/裁剪都用同一个值，避免差一像素的缝） */
  surfaceY(v: BackdropView): number {
    return (SURFACE_Y - v.camY) * v.zoom + v.h / 2;
  }

  /** 鱼之前的部分：天空 → 海水 → 水面 → 远景剪影 → 光柱 → 中近景 → 浮游颗粒 */
  drawBack(ctx: CanvasRenderingContext2D, v: BackdropView) {
    const surfY = this.surfaceY(v);
    this.paintSky(ctx, v, surfY);
    this.paintSea(ctx, v, surfY);
    this.paintSurface(ctx, v, surfY);

    ctx.save();
    // 水下的一切都裁在水面以下：珊瑚、水草、光柱不许长到天上
    if (surfY > 0) {
      ctx.beginPath();
      ctx.rect(0, surfY, v.w, v.h - surfY);
      ctx.clip();
    }
    // 海沟/岩丘先铺底，光柱打在它们上面 —— 顺序反了光柱会被整片剪影盖掉
    for (const g of this.groups) {
      if (g.f > 0.3) continue;
      for (const d of g.list) this.paint(ctx, d, v);
    }
    this.paintRays(ctx, v);
    for (const g of this.groups) {
      if (g.f <= 0.3 || g.f > 1.05) continue;
      for (const d of g.list) this.paint(ctx, d, v);
    }
    this.paintMotes(ctx, v);
    ctx.restore();
  }

  /** 鱼之后的部分：前景（压在角色上面一点点，越近越快） */
  drawFront(ctx: CanvasRenderingContext2D, v: BackdropView) {
    for (const g of this.groups) {
      if (g.f <= 1.05) continue;
      for (const d of g.list) this.paint(ctx, d, v);
    }
  }

  // ===== 天空 =====

  private paintSky(ctx: CanvasRenderingContext2D, v: BackdropView, surfY: number) {
    if (surfY <= 0) return;
    const g = ctx.createLinearGradient(0, Math.min(0, surfY - 560), 0, surfY);
    g.addColorStop(0, '#0a3a60');
    g.addColorStop(0.42, '#2f86b4');
    g.addColorStop(0.78, '#8ed0e4');
    g.addColorStop(1, '#e2f3f6');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, v.w, surfY);

    // 太阳：天空是「极远」的一层，横向基本不动（`GM-fish-12`）。
    // 早先按 5% 视差跟镜头走，横向变成无限之后一路往右游太阳就永远出画了 ——
    // 现在固定在屏幕右上，靠云的缓慢漂移表现「天在动」。
    const sunX = v.w * 0.72;
    const sunY = surfY - 200 * Math.min(1.4, v.zoom);
    if (sunX > -260 && sunX < v.w + 260) {
      const halo = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 260);
      halo.addColorStop(0, 'rgba(255,246,214,0.85)');
      halo.addColorStop(0.18, 'rgba(255,238,180,0.35)');
      halo.addColorStop(1, 'rgba(255,235,170,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = halo;
      ctx.fillRect(sunX - 260, sunY - 260, 520, 520);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(sunX, sunY, 26 * Math.min(1.3, v.zoom), 0, TAU);
      ctx.fillStyle = 'rgba(255,252,235,0.95)';
      ctx.fill();
    }

    // 云：三团径向渐变叠出来。早先用纯色椭圆，边缘是一圈硬边，像贴纸。
    ctx.save();
    for (const c of this.clouds) {
      const span = v.w + 900;
      const raw = c.x - v.camX * 0.05 + v.time * c.sp;
      const px = (((raw + 300) % span) + span) % span - 300;
      const py = surfY - c.up * v.zoom;
      if (py < -160 || px < -300 || px > v.w + 300) continue;
      const s = c.s * v.zoom;
      const alpha = 0.2 + c.tone * 0.14;
      for (const [ox, oy, k] of [[-0.55, 0.1, 0.62], [0, -0.12, 0.9], [0.58, 0.14, 0.56]] as const) {
        const cxp = px + ox * s;
        const cyp = py + oy * s * 0.3;
        const rr = s * k;
        const g = ctx.createRadialGradient(cxp, cyp, rr * 0.05, cxp, cyp, rr);
        g.addColorStop(0, `rgba(255,255,255,${alpha})`);
        g.addColorStop(0.62, `rgba(255,255,255,${alpha * 0.55})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(cxp, cyp, rr, rr * 0.58, 0, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // ===== 海水 =====

  private paintSea(ctx: CanvasRenderingContext2D, v: BackdropView, surfY: number) {
    if (surfY >= v.h) return;
    const top = Math.max(0, surfY);
    const g = ctx.createLinearGradient(0, surfY, 0, v.h);
    g.addColorStop(0, '#2f93b6');
    g.addColorStop(0.14, '#16658c');
    g.addColorStop(0.5, '#0a3851');
    g.addColorStop(1, '#04141d');
    ctx.fillStyle = g;
    ctx.fillRect(0, top, v.w, v.h - top);

    // 越往下越暗：让「往下游」也有画面变化
    const depth = Math.max(0, Math.min(1, (v.camY - SURFACE_Y) / (ARENA.h - SURFACE_Y)));
    if (depth > 0.02) {
      ctx.fillStyle = `rgba(2,9,16,${0.34 * depth})`;
      ctx.fillRect(0, top, v.w, v.h - top);
    }
  }

  /**
   * 水面：亮带 + 三层波纹 + 一条高光线。
   *
   * 早先水面只是一条渐变，「有种浮在水族馆里的感觉」；加了三层错开的正弦波之后，
   * 贴着水面游能明显看出「自己在水下一米」。
   */
  private paintSurface(ctx: CanvasRenderingContext2D, v: BackdropView, surfY: number) {
    if (surfY < -240 || surfY > v.h + 240) return;

    // 水面下的散射亮带
    const band = ctx.createLinearGradient(0, surfY, 0, surfY + 200);
    band.addColorStop(0, 'rgba(196,241,255,0.30)');
    band.addColorStop(1, 'rgba(196,241,255,0)');
    ctx.fillStyle = band;
    ctx.fillRect(0, surfY, v.w, 200);

    const step = 16;
    for (let layer = 2; layer >= 0; layer--) {
      const amp = 3.5 + layer * 2.6;
      const freq = 0.009 + layer * 0.004;
      const speed = 0.7 + layer * 0.55;
      ctx.beginPath();
      for (let x = -step; x <= v.w + step; x += step) {
        const y = surfY + layer * 2.5
          + Math.sin(x * freq + v.time * speed + layer * 2.1) * amp
          + Math.sin(x * freq * 2.7 - v.time * speed * 0.7) * amp * 0.35;
        if (x <= -step) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = layer === 0
        ? 'rgba(235,252,255,0.55)'
        : `rgba(210,245,255,${0.24 - layer * 0.06})`;
      ctx.lineWidth = layer === 0 ? 2.2 : 1.4;
      ctx.stroke();
    }
  }

  /**
   * 光柱：屏幕空间，但横向跟着镜头挪，看起来是「钉在水里」的。
   *
   * 用斜切（shear）把矩形变成平行四边形，再用**横向渐变**让两侧透明 ——
   * 早先是实心四边形，边缘是一条硬直线，像玻璃碎片，特别扎眼。
   */
  private paintRays(ctx: CanvasRenderingContext2D, v: BackdropView) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const span = v.w + 900;
    const shift = ((v.camX * 0.22) % span + span) % span;
    for (let i = 0; i < 4; i++) {
      const baseX = ((((i * 430 - shift) % span) + span) % span) - 430;
      const half = 78 + i * 30;
      const swing = Math.sin(v.time * 0.18 + i * 1.4) * 42;
      const a = 0.05 + 0.018 * Math.sin(v.time * 0.42 + i * 2.1);
      ctx.save();
      ctx.transform(1, 0, 0.48, 1, baseX + swing, 0);
      const g = ctx.createLinearGradient(-half, 0, half, 0);
      g.addColorStop(0, 'rgba(170,235,255,0)');
      g.addColorStop(0.5, `rgba(176,238,255,${a})`);
      g.addColorStop(1, 'rgba(170,235,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-half, -20, half * 2, v.h + 40);
      ctx.restore();
    }
    ctx.restore();
  }

  private paintMotes(ctx: CanvasRenderingContext2D, v: BackdropView) {
    const t = v.time;
    const drag = 6 + v.rush * 26;
    const surfY = this.surfaceY(v);
    const spanPx = ARENA.w * v.zoom;
    ctx.save();
    for (const m of this.motes) {
      // 浮游生物自己随海流缓慢上浮，再加视差位移
      const mx = m.x + Math.sin(t * 0.6 + m.ph) * 12;
      const my = m.y - ((t * m.sp) % (ARENA.h - SURFACE_Y + PAD));
      const py = (my - v.camY) * v.zoom + v.h / 2;
      if (py < surfY || py > v.h + 8) continue;
      // 横向平铺（`GM-fish-12`）：一个周期画一遍，屏幕里出现几遍画几遍
      let px = ((mx - v.camX) * v.zoom + v.w / 2) % spanPx;
      if (px < 0) px += spanPx;
      const tw = 0.4 + 0.5 * Math.abs(Math.sin(t * 1.6 + m.ph));
      const r = Math.max(0.9, m.r * v.zoom);
      for (let x = px - spanPx; x < v.w + 8; x += spanPx) {
        if (x < -8) continue;
        // 高速时拉成一小条拖尾
        if (v.rush > 0.35) {
          ctx.strokeStyle = `rgba(200,240,255,${tw * 0.6})`;
          ctx.lineWidth = r;
          ctx.beginPath();
          ctx.moveTo(x, py);
          ctx.lineTo(x, py + drag * v.zoom * 0.5);
          ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(205,242,255,${tw * 0.8})`;
          ctx.beginPath();
          ctx.arc(x, py, r, 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  // ===== 分层物件 =====

  private paint(ctx: CanvasRenderingContext2D, d: Deco, v: BackdropView) {
    const f = FACTOR[d.kind];
    // 远的东西画得略小一点（视觉上的「远」），但不要小到看不见
    const k = v.zoom * (0.42 + 0.58 * f);
    const py = (d.y - v.camY) * v.zoom * f + v.h / 2;
    const s = d.s * k;
    const margin = s * 3 + 60;
    if (py < -margin || py > v.h + margin) return;

    // 横向平铺（`GM-fish-12`）：一个周期在屏幕上的宽度，屏幕里出现几个就画几个副本。
    // 周期放大过的远层（`TILE` 2~3）通常只有 1~2 个副本，绘制量没有涨。
    const spanPx = ARENA.w * TILE[d.kind] * v.zoom * f;
    if (!(spanPx > 1)) return;
    let px = ((d.x - v.camX) * v.zoom * f + v.w / 2) % spanPx;
    if (px < 0) px += spanPx;
    for (let x = px - spanPx; x < v.w + margin; x += spanPx) {
      if (x < -margin) continue;
      this.paintOne(ctx, d, v, x, py, s);
    }
  }

  private paintOne(
    ctx: CanvasRenderingContext2D, d: Deco, v: BackdropView, px: number, py: number, s: number,
  ) {
    switch (d.kind) {
      case 'ridge': this.paintRidge(ctx, px, py, s, d); break;
      case 'mound': this.paintMound(ctx, px, py, s, d); break;
      case 'coral': this.paintCoral(ctx, px, py, s, d, v); break;
      case 'kelp': this.paintKelp(ctx, px, py, s, d, v, 0.5); break;
      case 'jelly': this.paintJelly(ctx, px, py, s, d, v); break;
      case 'rock': this.paintRock(ctx, px, py, s, d); break;
      case 'weed': this.paintKelp(ctx, px, py, s * 0.6, d, v, 0.8); break;
      case 'drift': this.paintKelp(ctx, px, py, s, d, v, 0.16); break;
      default: break;
    }
  }

  private paintRidge(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, d: Deco) {
    const h = s * 0.6;
    const w = s * 1.5;
    ctx.beginPath();
    ctx.moveTo(x - w, y + h);
    ctx.quadraticCurveTo(x - w * 0.6, y - h * 0.7, x - w * 0.16, y - h * 0.18);
    ctx.quadraticCurveTo(x + w * 0.1, y - h * 1.05, x + w * 0.42, y - h * 0.3);
    ctx.quadraticCurveTo(x + w * 0.7, y - h * 0.62, x + w, y + h);
    ctx.closePath();
    ctx.fillStyle = `rgba(7,30,48,${0.45 + d.tone * 0.14})`;
    ctx.fill();
  }

  private paintMound(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, d: Deco) {
    // 大岩丘：径向渐变做出「上亮下暗」的圆顶感。
    // 早先用「顶部描一道高光弧」，结果一圈圈细弧横贯全屏，像铁丝网 —— 不要描边。
    const ry = s * 0.62;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(d.rot * 0.4);
    const rg = ctx.createRadialGradient(0, -ry * 0.55, s * 0.08, 0, 0, s * 1.05);
    rg.addColorStop(0, `rgba(38,102,136,${0.34 + d.tone * 0.1})`);
    rg.addColorStop(0.62, `rgba(14,48,72,${0.3 + d.tone * 0.08})`);
    rg.addColorStop(1, 'rgba(6,26,42,0.16)');
    ctx.beginPath();
    ctx.ellipse(0, 0, s, ry, 0, 0, TAU);
    ctx.fillStyle = rg;
    ctx.fill();
    ctx.restore();
  }

  private paintCoral(
    ctx: CanvasRenderingContext2D, x: number, y: number, s: number, d: Deco, v: BackdropView,
  ) {
    const sway = Math.sin(v.time * 0.7 + d.ph) * 0.1;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(d.rot * 0.5 + sway);
    const hue = d.tone < 0.34 ? 'rgba(56,116,132,0.5)' : d.tone < 0.67 ? 'rgba(96,84,136,0.45)' : 'rgba(40,96,112,0.55)';
    ctx.strokeStyle = hue;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const a = -Math.PI / 2 + (i - 1) * 0.5;
      const len = s * (0.85 + 0.3 * Math.sin(d.ph + i));
      ctx.lineWidth = Math.max(2, s * 0.14);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(
        Math.cos(a) * len * 0.5, Math.sin(a) * len * 0.6,
        Math.cos(a + sway) * len, Math.sin(a + sway) * len,
      );
      ctx.stroke();
      // 顶端小圆球，像珊瑚虫
      ctx.beginPath();
      ctx.arc(Math.cos(a + sway) * len, Math.sin(a + sway) * len, Math.max(1.5, s * 0.1), 0, TAU);
      ctx.fillStyle = hue;
      ctx.fill();
    }
    ctx.restore();
  }

  private paintKelp(
    ctx: CanvasRenderingContext2D, x: number, y: number, s: number, d: Deco, v: BackdropView, alpha: number,
  ) {
    const strands = d.tone < 0.5 ? 3 : 4;
    ctx.save();
    ctx.translate(x, y);
    ctx.lineCap = 'round';
    for (let i = 0; i < strands; i++) {
      const ox = (i - (strands - 1) / 2) * s * 0.22;
      const len = s * (0.9 + 0.35 * Math.sin(d.ph * 2 + i));
      const sway = Math.sin(v.time * 0.9 + d.ph + i * 0.7) * s * 0.28;
      ctx.beginPath();
      ctx.moveTo(ox, s * 0.2);
      ctx.bezierCurveTo(ox + sway * 0.4, -len * 0.35, ox - sway * 0.5, -len * 0.7, ox + sway, -len);
      ctx.strokeStyle = `rgba(30,96,80,${alpha * (0.55 + 0.45 * (i % 2))})`;
      ctx.lineWidth = Math.max(2, s * 0.075);
      ctx.stroke();
    }
    ctx.restore();
  }

  private paintJelly(
    ctx: CanvasRenderingContext2D, x: number, y: number, s: number, d: Deco, v: BackdropView,
  ) {
    const bob = Math.sin(v.time * 0.8 + d.ph) * s * 0.25;
    ctx.save();
    ctx.translate(x, y + bob);
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, s, s * 0.75, 0, Math.PI, TAU);
    ctx.fillStyle = 'rgba(150,190,255,0.28)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(190,225,255,0.35)';
    ctx.lineWidth = Math.max(1, s * 0.07);
    ctx.stroke();
    // 触须
    ctx.lineWidth = Math.max(1, s * 0.05);
    ctx.strokeStyle = 'rgba(180,215,255,0.3)';
    for (let i = 0; i < 4; i++) {
      const ox = (i - 1.5) * s * 0.45;
      ctx.beginPath();
      ctx.moveTo(ox, s * 0.2);
      ctx.quadraticCurveTo(ox + Math.sin(v.time + i) * s * 0.3, s * 0.9, ox, s * 1.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  private paintRock(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, d: Deco) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(d.rot);
    ctx.beginPath();
    const n = 7;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const rr = s * (0.82 + 0.2 * Math.sin(d.ph + i * 1.7));
      const px = Math.cos(a) * rr;
      const py = Math.sin(a) * rr * 0.78;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(32,68,90,0.7)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(110,170,200,0.34)';
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.stroke();
    ctx.restore();
  }
}

export default Backdrop;

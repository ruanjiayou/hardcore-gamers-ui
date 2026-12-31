import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUFF_ICONS, DomWriter } from '../src/games/snake/sceneHud';

const ROOT = join(import.meta.dir, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/**
 * GM-snake-52（拆分收尾）：HUD 层从 `Scene2D.ts` 拆到 `sceneHud.ts` 之后，
 * 把「DOM 写入去重」这块**唯一有行为的地方**单独钉住 ——
 * 它原来靠源码断言护着，一旦搬家就失去保护。
 */

/** 记录写入次数的假元素：DomWriter 只用到 `style[prop]` 与 `classList.toggle` */
function fakeEl() {
  let styleWrites = 0;
  const style = new Proxy({} as Record<string, string>, {
    set(target, key, value: string) {
      styleWrites++;
      target[String(key)] = value;
      return true;
    },
  });
  const classes = new Set<string>();
  let classToggles = 0;
  const el = {
    style,
    classList: {
      toggle(name: string, on: boolean) {
        classToggles++;
        if (on) classes.add(name); else classes.delete(name);
      },
    },
  };
  return {
    el: el as unknown as HTMLElement,
    styleWrites: () => styleWrites,
    classToggles: () => classToggles,
    hasClass: (c: string) => classes.has(c),
  };
}

describe('GM-52 DomWriter：值没变就不写 DOM', () => {
  test('同一个值连写三次，只落一次样式', () => {
    const f = fakeEl();
    const dom = new DomWriter();
    dom.style(f.el, 'display', 'none');
    dom.style(f.el, 'display', 'none');
    dom.style(f.el, 'display', 'none');
    expect(f.styleWrites()).toBe(1);
  });

  test('值变了（包括改回原值）每次都写', () => {
    const f = fakeEl();
    const dom = new DomWriter();
    dom.style(f.el, 'opacity', '1.00');
    dom.style(f.el, 'opacity', '0.95');
    dom.style(f.el, 'opacity', '1.00');
    expect(f.styleWrites()).toBe(3);
  });

  test('不同属性各自去重，互不影响', () => {
    const f = fakeEl();
    const dom = new DomWriter();
    dom.style(f.el, 'display', 'none');
    dom.style(f.el, 'transform', 'translate(1px, 2px)');
    dom.style(f.el, 'display', 'none');
    dom.style(f.el, 'transform', 'translate(1px, 2px)');
    expect(f.styleWrites()).toBe(2);
  });

  test('class 同为开关语义：状态没变就不 toggle', () => {
    const f = fakeEl();
    const dom = new DomWriter();
    dom.cls(f.el, 'held', true);
    dom.cls(f.el, 'held', true);
    expect(f.classToggles()).toBe(1);
    expect(f.hasClass('held')).toBe(true);
    dom.cls(f.el, 'held', false);
    dom.cls(f.el, 'held', false);
    expect(f.classToggles()).toBe(2);
    expect(f.hasClass('held')).toBe(false);
  });

  test('去重状态按元素隔离：两个元素各写各的', () => {
    const a = fakeEl();
    const b = fakeEl();
    const dom = new DomWriter();
    dom.style(a.el, 'display', 'none');
    dom.style(b.el, 'display', 'none');
    expect(a.styleWrites()).toBe(1);
    expect(b.styleWrites()).toBe(1);
  });
});

describe('GM-52 buff 图标：三个都带 snake-buff-icon', () => {
  test('三个回退图标统一类名（否则 `.snake-buff svg` 会把倒计时环也改小）', () => {
    expect(Object.keys(BUFF_ICONS).sort()).toEqual(['boost', 'magnet', 'star']);
    for (const svg of Object.values(BUFF_ICONS)) {
      expect(svg).toContain('class="snake-buff-icon"');
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg.endsWith('</svg>')).toBe(true);
    }
  });
});

describe('GM-52 拆分边界：HUD 不再占着 Scene2D', () => {
  test('sceneHud 只碰 DOM，不碰 Canvas', () => {
    const hud = read('src/games/snake/sceneHud.ts');
    expect(hud).not.toContain('getContext');
    expect(hud).not.toContain('CanvasRenderingContext2D');
    // 精灵生成是唯一例外（徽标复用地图道具的画法），它自己开离屏 canvas
    expect(hud).not.toContain('requestAnimationFrame');
  });

  test('Scene2D 通过 hud.sync 委派，HUD 签名状态已搬走', () => {
    const ts = read('src/games/snake/Scene2D.ts');
    expect(ts).toContain('private hud = new SnakeHud()');
    expect(ts).toContain('this.hud.sync({');
    // 这些字段/方法留在 Scene2D 就说明拆分只做了一半
    for (const gone of ['private hudSig', 'private buffBars', 'private buffPeak', 'private overlaySig']) {
      expect(ts).not.toContain(gone);
    }
    expect(ts).not.toContain('private renderBuffs(');
  });

  test('Scene2D 仍然只有一个类，行数受控（拆分不回涨）', () => {
    const lines = read('src/games/snake/Scene2D.ts').split('\n').length;
    // 拆前 2079 行；留 1400 行余量，超过说明又往里堆了
    expect(lines).toBeLessThan(1400);
  });
});

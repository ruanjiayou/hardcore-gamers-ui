/**
 * 鱼吃鱼入口模块：把逻辑与渲染捏成一个「游戏对象」，页面只跟它打交道。
 */
import { FishLogic, type FishOptions } from './logic';
import { FishScene } from './render';
import { skinByKey, type Skin } from './skins';

export class FishGame {
  readonly logic: FishLogic;
  readonly scene: FishScene;

  constructor(canvas: HTMLCanvasElement, opts: FishOptions & { skin?: string } = {}) {
    this.logic = new FishLogic(opts);
    this.scene = new FishScene(canvas, this.logic, opts.skin);
  }

  set onOver(cb: (() => void) | null) {
    this.scene.onOver = cb;
  }

  start(): void {
    this.scene.start();
  }

  /**
   * 准备态（`GM-fish-11`）：画面里鱼照游，但不打玩家、不计时。
   * 开始页用它当动态封面 —— 「刚进游戏不要直接对战，要点开始游戏」。
   */
  ready(on = true): void {
    this.scene.ready = on;
  }

  /** 从准备态真正开局 */
  begin(): void {
    this.scene.ready = false;
    this.scene.resume();
  }

  pause(): void {
    this.scene.pause();
  }

  resume(): void {
    this.scene.resume();
  }

  bite(): void {
    this.scene.bite();
  }

  /** 发射导弹（没有存量时逻辑层自己会拒绝） */
  fire(): void {
    this.scene.fire();
  }

  /** 换皮肤（开始页选中即换） */
  setSkin(key: string): void {
    this.scene.setSkin(key);
  }

  /** 按住 / 松开冲刺（移动端加速按钮用） */
  boost(on: boolean): void {
    this.scene.boost(on);
  }

  /** 冲刺能量 0~1（按钮做进度环） */
  get boostLevel(): number {
    return this.scene.boostLevel;
  }

  /** 现在按下去能不能点火 */
  get boostReady(): boolean {
    return this.scene.boostReady;
  }

  /** 携带的导弹数（移动端按钮显示） */
  get missiles(): number {
    return this.scene.missiles;
  }

  get over(): boolean {
    return this.logic.state.over;
  }

  destroy(): void {
    this.scene.dispose();
  }
}

export { FishLogic };
export type { FishOptions };
export type { Skin };
export { skinByKey };
export default FishGame;

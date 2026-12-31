import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FishGame } from '../../../games/fish';
import { mergeRun, readCareer, writeCareer, type Career } from '../../../games/fish/career';
import { SKINS, skinByKey, skinState, unlockProgress, unlockText, type Skin } from '../../../games/fish/skins';
import { lobbyUrl } from '../../../navigation';
import { getSocket, socketEvents } from '../../../services/socket';
import store from '../../../stores';
import './styles/fish.css';

/**
 * 三个阶段之外多一个 `ready`（`GM-fish-11`）：
 * 进页面先看到一片「活的海」当封面，点了「开始游戏」才真正开局。
 */
type Phase = 'ready' | 'playing' | 'paused' | 'over';

interface Result {
  level: number;
  kills: number;
  eaten: number;
  time: number;
  score: number;
  fired: number;
}

function fmtTime(sec: number): string {
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 鱼吃鱼页面：准备 / 对局 / 暂停 / 结算 + 皮肤 + 竖屏遮罩 */
export default function FishApp() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameRef = useRef<FishGame | null>(null);
  const boostBtnRef = useRef<HTMLButtonElement | null>(null);
  const missileBtnRef = useRef<HTMLButtonElement | null>(null);

  const [phase, setPhase] = useState<Phase>('ready');
  const [result, setResult] = useState<Result | null>(null);
  const [career, setCareer] = useState<Career>(() => readCareer());
  const [portrait, setPortrait] = useState(false);
  const [touch, setTouch] = useState(false);
  const [shakeSkin, setShakeSkin] = useState<string | null>(null);

  const phaseRef = useRef<Phase>('ready');
  phaseRef.current = phase;
  // 建游戏时要读「当前皮肤」，但不想为了皮肤变化重建整局
  const careerRef = useRef<Career>(career);
  careerRef.current = career;
  /**
   * UI-115 / SB-070：本局对应的服务端临时局（`lobby:quick-start`）。
   * 游客、socket 未连接或快开失败时为 null —— 本地照玩，只是不进排行榜。
   */
  const runRef = useRef<{ room_id: string; match_id: string; player_id: string } | null>(null);

  const beginRun = useCallback(() => {
    runRef.current = null;
    if (!store.auth.isLoggedIn || !getSocket()) return;
    socketEvents.quickStart('fish', undefined, (ok, data: any) => {
      if (ok && data?.match_id && data?.player_id) {
        runRef.current = { room_id: data.room_id, match_id: data.match_id, player_id: data.player_id };
      }
    });
  }, []);

  /** 上报本局分数：`done` 之后由服务端按最高分记榜（$max），并退掉临时房 */
  const reportScore = useCallback((score: number, done: boolean) => {
    const run = runRef.current;
    if (!run) return;
    if (done) runRef.current = null;
    const socket = getSocket();
    if (!socket) return;
    socket.emit('room:player-action', run.match_id, {
      player_id: run.player_id,
      score,
      done,
    }, () => {
      // 结算完成后再退房：临时房离开即销毁，同时清掉 players.room_id，
      // 否则下次连接会被「自动回房」（SB-067）带回一个已经结束的房间。
      if (!done) return;
      socket.emit('room:leave', { room_id: run.room_id, player_id: run.player_id }, () => { });
    });
  }, []);

  // 竖屏检测：横屏是本作的硬要求（视野、按钮布局都是按横向设计的）
  useEffect(() => {
    const check = () => setPortrait(window.innerHeight > window.innerWidth * 1.05);
    check();
    window.addEventListener('resize', check);
    window.addEventListener('orientationchange', check);
    return () => {
      window.removeEventListener('resize', check);
      window.removeEventListener('orientationchange', check);
    };
  }, []);

  useEffect(() => {
    setTouch(typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches);
  }, []);

  /** 建一局。`autoStart=false` 时进「准备态」：鱼照游，但不算开局 */
  const build = useCallback((autoStart: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    gameRef.current?.destroy();
    // 正式开局才建服务端临时局；准备态（封面）不占房间
    if (autoStart) beginRun();

    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const game = new FishGame(canvas, { seed, skin: careerRef.current.skin });
    game.onOver = () => {
      const r: Result = {
        level: game.logic.player.level,
        kills: game.logic.state.kills,
        eaten: game.logic.state.eaten,
        time: game.logic.state.time,
        // 取整：分数公式里含时间项，直接印可能出现小数尾巴（`GM-fish-12` 的显示问题）
        score: Math.round(game.logic.score()),
        fired: game.logic.state.fired,
      };
      setResult(r);
      // UI-115：本局分数交给服务端记榜（游客 / 未连接时自动跳过）
      reportScore(r.score, true);
      // 生涯战绩：击杀累加、等级/分数取纪录（皮肤解锁就看这三项）
      setCareer(prev => {
        const next = mergeRun(prev, r);
        writeCareer(next);
        return next;
      });
      setPhase('over');
    };
    game.ready(!autoStart);
    game.start();
    gameRef.current = game;
    // 仅开发环境：暴露给控制台/自动化做「造鱼、咬一口、看升级特效」的快速验证
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__fish = game;
    setResult(null);
    setPhase(autoStart ? 'playing' : 'ready');
  }, [beginRun, reportScore]);

  // 进页面就先把「活的海」铺上（准备态），这时候还没有对局
  useEffect(() => {
    build(false);
    return () => {
      gameRef.current?.destroy();
      gameRef.current = null;
    };
  }, [build]);

  /** 开始游戏：把准备态直接切成正式对局（世界是现成的，不用重建） */
  const pressStart = useCallback(() => {
    const g = gameRef.current;
    if (!g) return;
    // 封面是「准备态」，不占服务端房间；真正开局时才快开建临时局
    beginRun();
    g.begin();
    setPhase('playing');
  }, [beginRun]);

  // 转到竖屏时自动暂停（横屏遮罩会盖住画面，不暂停等于让玩家白死一次），
  // 转回横屏再自动继续 —— 只有「被旋转暂停」的才自动恢复，手动暂停的仍然停着
  const autoPausedRef = useRef(false);
  useEffect(() => {
    if (portrait && phaseRef.current === 'playing') {
      gameRef.current?.pause();
      autoPausedRef.current = true;
      setPhase('paused');
    } else if (!portrait && autoPausedRef.current && phaseRef.current === 'paused') {
      gameRef.current?.resume();
      autoPausedRef.current = false;
      setPhase('playing');
    }
  }, [portrait]);

  const togglePause = useCallback(() => {
    const g = gameRef.current;
    if (!g) return;
    if (phaseRef.current === 'playing') {
      g.pause();
      autoPausedRef.current = false;
      setPhase('paused');
    } else if (phaseRef.current === 'paused') {
      g.resume();
      setPhase('playing');
    }
  }, []);

  // 键盘：Esc/P 暂停，R 重开（仅结算页）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        togglePause();
      } else if (e.code === 'KeyR' && phaseRef.current === 'over') {
        build(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePause, build]);

  // 切后台自动暂停（回来不会发现自己已经死了）
  useEffect(() => {
    const onHide = () => {
      if (document.hidden && phaseRef.current === 'playing') togglePause();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [togglePause]);

  // 加速/导弹按钮的实时状态：60ms 轮询一次写 CSS 变量与 data 属性，没必要为此再开一条 rAF
  useEffect(() => {
    if (phase !== 'playing') return;
    const id = window.setInterval(() => {
      const g = gameRef.current;
      const el = boostBtnRef.current;
      if (g && el) {
        el.style.setProperty('--energy', `${Math.round(g.boostLevel * 100)}%`);
        el.classList.toggle('empty', !g.boostReady);
      }
      const mb = missileBtnRef.current;
      if (g && mb) {
        const n = g.missiles;
        // 没弹药就把按钮收起来：右下角少一个常驻的灰圈
        mb.style.display = n > 0 ? '' : 'none';
        mb.dataset.count = String(n);
      }
    }, 60);
    return () => window.clearInterval(id);
  }, [phase]);

  // 松手兜底：手指从按钮上滑走时 pointerup 可能不落在按钮上
  useEffect(() => {
    const release = () => gameRef.current?.boost(false);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

  // 调试/自动截图用：`?auto=1` 跳过开始页直接开局（也方便真机快速复现问题）
  useEffect(() => {
    const auto = typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('auto')
      : null;
    if (auto === '1') build(true);
  }, [build]);

  const backToLobby = () => {
    // 中途退出也把当前分数交出去（$max 只升不降，重复上报幂等）
    const g = gameRef.current;
    if (g && phaseRef.current === 'playing') reportScore(Math.round(g.logic.score()), true);
    gameRef.current?.destroy();
    gameRef.current = null;
    window.location.href = lobbyUrl();
  };

  const stats = useMemo(
    () => ({ kills: career.kills, bestLevel: career.bestLevel, bestScore: career.bestScore }),
    [career.kills, career.bestLevel, career.bestScore],
  );

  /** 点皮肤卡：已拥有就换上；条件够了就「领取并换上」；没够就抖一下 */
  const pickSkin = (s: Skin) => {
    const st = skinState(s, stats, career.claimed);
    if (st === 'locked') {
      setShakeSkin(s.key);
      window.setTimeout(() => setShakeSkin(null), 420);
      return;
    }
    const next: Career = st === 'ready'
      ? { ...career, claimed: [...career.claimed, s.key], skin: s.key }
      : { ...career, skin: s.key };
    setCareer(next);
    writeCareer(next);
    gameRef.current?.setSkin(s.key);
  };

  return (
    <div className="fish-root">
      <canvas ref={canvasRef} className="fish-canvas" />

      {/* 对局中的暂停按钮（触屏没有 Esc） */}
      {phase === 'playing' && (
        <button className="fish-pause-btn" onClick={togglePause} aria-label="暂停">
          <span />
          <span />
        </button>
      )}

      {/* 移动端：右下咬 + 加速 + 导弹（触屏才显示，PC 用鼠标左右键 + Q） */}
      {phase === 'playing' && touch && (
        <>
          <button
            className="fish-boost"
            ref={boostBtnRef}
            onPointerDown={e => {
              e.preventDefault();
              e.currentTarget.setPointerCapture?.(e.pointerId);
              gameRef.current?.boost(true);
            }}
            onPointerUp={() => gameRef.current?.boost(false)}
            onPointerCancel={() => gameRef.current?.boost(false)}
            aria-label="加速"
          >
            <span className="fish-boost-ring" />
            <strong>加速</strong>
          </button>
          <button
            className="fish-missile"
            ref={missileBtnRef}
            style={{ display: 'none' }}
            onPointerDown={e => {
              e.preventDefault();
              gameRef.current?.fire();
            }}
            aria-label="发射导弹"
          >
            <span className="fish-missile-icon">🚀</span>
          </button>
          <button
            className="fish-bite"
            onPointerDown={e => {
              e.preventDefault();
              gameRef.current?.bite();
            }}
            aria-label="咬"
          >
            <strong>咬</strong>
          </button>
        </>
      )}

      {phase === 'ready' && (
        <div className="fish-overlay fish-overlay-ready">
          <div className="fish-panel fish-menu">
            {/* 两列只在「矮屏横屏」时生效：左边玩法、右边皮肤和开始按钮，
                否则手机上「开始游戏」会被挤到折叠线以下 */}
            <div className="fish-col-main">
              <div className="fish-title">
                <span className="fish-title-icon">🐟</span>
                <div>
                  <h1>鱼吃鱼</h1>
                  <p className="fish-sub">从小鱼开始，咬穿这片海</p>
                </div>
              </div>

              {/* 皮肤：免费的可以直接领，有条件没达成会灰掉并写上缺什么 */}
              <div className="fish-skins">
                <div className="fish-skins-head">
                  <span>皮肤</span>
                  <em>{career.claimed.length}/{SKINS.length} 已解锁</em>
                </div>
                <div className="fish-skin-grid">
                  {SKINS.map(s => {
                    const st = skinState(s, stats, career.claimed);
                    const on = career.skin === s.key;
                    return (
                      <button
                        key={s.key}
                        className={`fish-skin ${st}${on ? ' on' : ''}${shakeSkin === s.key ? ' shake' : ''}`}
                        onClick={() => pickSkin(s)}
                        title={s.desc}
                      >
                        <span className="fish-skin-dot" style={{ background: s.swatch }} />
                        <b>{s.name}</b>
                        <em>
                          {st === 'owned'
                            ? (on ? '使用中' : '已拥有')
                            : st === 'ready'
                              ? (s.unlock.kind === 'free' ? '免费领取' : '可领取')
                              : unlockText(s)}
                        </em>
                        {st === 'locked' && (
                          <span
                            className="fish-skin-bar"
                            style={{ width: `${Math.round(unlockProgress(s, stats) * 100)}%` }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <ul className="fish-rules">
                <li><b>咬</b>同级或更小的鱼，咬死掉一块<b>大肉</b>，游回去<b>咬</b>开吃</li>
                <li>肉要<b>嚼</b>：小口一口吞，<b>大块肉得贴住啃好几口</b>，每口都要时间</li>
                <li>吃肉<b>先补血</b>：血满了才转经验升级，每十几级换一次外形</li>
                <li>左右<b>没有边界</b>：一路往一个方向游，身后的海会慢慢消失，前面不断冒出新鱼</li>
                <li>撞上 <b>🚀 导弹</b>就能捡，<b>Q / 按钮</b>发射，专打<b>比你大的鱼</b>，命中即死</li>
                <li><b>只有你能加速</b>：按住冲刺 2.25×，冲完 1.3 秒冷却，追兵追不上</li>
                <li>顶上是<b>海面</b>游不出去；海里的<b>珊瑚礁</b>会挡路，遇到就绕</li>
                <li>海里 <b>40 种鱼</b>、满级 <b>100</b> 级；血空了就结束</li>
              </ul>

              <div className="fish-keys">
                {touch ? (
                  <>
                    <span>左摇杆转向</span>
                    <span>「咬」攻击</span>
                    <span>「加速」冲刺</span>
                    <span>「🚀」导弹</span>
                  </>
                ) : (
                  <>
                    <span>按住左键游动</span>
                    <span>右键咬</span>
                    <span>Shift 冲刺</span>
                    <span>Q 导弹</span>
                    <span>Esc 暂停</span>
                  </>
                )}
              </div>
            </div>

            <div className="fish-col-side">
              <button className="fish-primary" onClick={pressStart}>开始游戏</button>
              <div className="fish-best">
                最高分 {career.bestScore} · 生涯击杀 {career.kills} · 最高 Lv.{career.bestLevel}
              </div>
              <button className="fish-link" onClick={backToLobby}>返回大厅</button>
            </div>
          </div>
        </div>
      )}

      {phase === 'paused' && (
        <div className="fish-overlay">
          <div className="fish-panel">
            <h2>已暂停</h2>
            <p className="fish-sub">按 Esc / P 继续</p>
            <button className="fish-primary" onClick={togglePause}>继续</button>
            <button className="fish-ghost" onClick={() => build(true)}>重新开始</button>
            <button className="fish-link" onClick={backToLobby}>返回大厅</button>
          </div>
        </div>
      )}

      {phase === 'over' && result && (
        <div className="fish-overlay">
          <div className="fish-panel fish-result">
            <h2>本局结束</h2>
            <div className="fish-score">{result.score}<small>分</small></div>
            <div className="fish-stats">
              <div><span>等级</span><b>Lv.{result.level}</b></div>
              <div><span>击杀</span><b>{result.kills}</b></div>
              <div><span>吃肉</span><b>{result.eaten}</b></div>
              <div><span>存活</span><b>{fmtTime(result.time)}</b></div>
            </div>
            {/* 两个按钮并排：死了之后最常见的就是「再来」或「走」，别让人多找一层 */}
            <div className="fish-actions">
              <button className="fish-primary" onClick={() => build(true)}>再来一局</button>
              <button className="fish-ghost" onClick={backToLobby}>返回大厅</button>
            </div>
          </div>
        </div>
      )}

      {portrait && (
        <div className="fish-rotate">
          <div className="fish-rotate-icon">📱</div>
          <p>请横屏游玩</p>
          <span>把手机转过来，海洋会宽一些</span>
        </div>
      )}
    </div>
  );
}

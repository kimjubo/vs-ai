import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { INITIAL_HUD, Shmup, type Hud } from "@/game/engine";
import { DIFFS, type Difficulty } from "@/game/stages";
import coverUrl from "../../public/art/cover.jpg";
import coverWideUrl from "../../public/art/cover-wide.jpg";

export const Route = createFileRoute("/")({ component: Home });

const num = (n: number) => n.toLocaleString("ko-KR");
const ARMS = ["단발", "2연장", "3연장", "4연장 + 유도탄", "5연장 + 유도탄"];

function Ship({ on }: { on: boolean }) {
  return (
    <svg className={on ? "life on" : "life"} viewBox="0 0 20 22" aria-hidden="true">
      <path d="M10 0 12.6 9 20 17l-6.2-1.6L12 21h-4l-1.8-5.6L0 17 7.4 9Z" />
    </svg>
  );
}

export function Home() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Shmup | null>(null);
  const [hud, setHud] = useState<Hud>(INITIAL_HUD);
  const [muted, setMuted] = useState(false);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let game: Shmup;
    try {
      game = new Shmup(canvas, setHud);
    } catch (err) {
      console.error(err);
      setBroken(true);
      return;
    }
    gameRef.current = game;
    setMuted(game.isMuted());
    return () => {
      game.destroy();
      gameRef.current = null;
    };
  }, []);

  const game = () => gameRef.current;
  const playing = hud.phase === "play" || hud.phase === "pause";
  const ready = hud.gauge >= 100 && !hud.hack && !hud.tally;
  const done = hud.phase === "over" || hud.phase === "win";

  const mute = (
    <button
      type="button"
      className="icon-btn"
      aria-label={muted ? "소리 켜기" : "소리 끄기"}
      onClick={() => setMuted(game()?.toggleMute() ?? false)}
    >
      {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
    </button>
  );

  return (
    <main className="stage" data-phase={hud.phase}>
      <canvas ref={canvasRef} className="playfield" />

      {hud.phase === "title" && (
        <div className="cover-layer">
          <picture>
            <source media="(min-aspect-ratio: 3/4)" srcSet={coverWideUrl} />
            <img className="cover" src={coverUrl} alt="" />
          </picture>
          <div className="cover-shade" />
        </div>
      )}

      <section className="frame" aria-label="VS.AI">
        {hud.phase === "title" && (
          <div className="cover-copy">
            <p className="mark-name">VS.AI</p>
            <h1 className="slogan">
              <span>인공지능의 반란이 시작됐다!</span>
              <span>지금 출격해 저지하라!</span>
            </h1>
            <div className="diffs" role="radiogroup" aria-label="난이도">
              {DIFFS.map((d, i) => (
                <button
                  key={d.name}
                  type="button"
                  role="radio"
                  aria-checked={hud.diff === i}
                  onClick={() => game()?.setDifficulty(i as Difficulty)}
                >
                  {d.name}
                </button>
              ))}
            </div>
            {broken ? (
              <p className="hint">
                이 브라우저는 WebGL을 못 연다. <a href="./classic/">2D 원작</a>은 된다.
              </p>
            ) : (
              <button type="button" className="launch" onClick={() => game()?.start()}>
                출격
              </button>
            )}
            <p className="hint keys">이동 WASD · 정밀 Shift · 해킹 E · 폭탄 Space</p>
            <p className="hint touch">끌어서 이동. 사격은 자동.</p>
            <div className="foot">
              <p className="best">
                최고 기록 <b>{num(hud.best)}</b>
              </p>
              <a className="classic" href="./classic/">
                2D 원작
              </a>
            </div>
          </div>
        )}

        {playing && (
          <div className="hud">
            <div className="hud-top">
              <div className="score">
                <b>{num(hud.score)}</b>
                <span className="chain" data-hot={hud.chain >= 12}>
                  {hud.chain > 1 ? `${hud.chain}연쇄 ×${Math.min(8, 1 + Math.floor(hud.chain / 4))}` : ""}
                </span>
              </div>
              <div className="top-right">
                <div className="lives" role="img" aria-label={`기체 ${hud.lives}`}>
                  {Array.from({ length: Math.max(hud.lives, DIFFS[hud.diff].lives) }, (_, i) => (
                    <Ship key={i} on={i < hud.lives} />
                  ))}
                </div>
                <button type="button" className="icon-btn" onClick={() => game()?.togglePause()} aria-label={hud.phase === "pause" ? "계속" : "일시 정지"}>
                  {hud.phase === "pause" ? <Play size={18} /> : <Pause size={18} />}
                </button>
              </div>
            </div>

            {hud.bossHp >= 0 && (
              <div className="bossbar">
                <p>{hud.bossName}</p>
                <div className="track" role="progressbar" aria-label={`${hud.bossName} 내구도`} aria-valuenow={Math.ceil(hud.bossHp * 100)}>
                  <i style={{ transform: `scaleX(${hud.bossHp})` }} />
                </div>
              </div>
            )}

            {hud.card && !hud.toast && (
              <div className="stage-card" key={`s${hud.stage}`}>
                <p className="stage-no">STAGE {hud.stage}</p>
                <h2>{hud.sector}</h2>
                <p className="line">{hud.brief}</p>
              </div>
            )}
            {hud.alarm && (
              <div className="alarm" key={hud.alarm} role="alert">
                <p className="alarm-tag">접근 경보</p>
                <h2>{hud.alarm}</h2>
              </div>
            )}
            {hud.taunt && <p className="taunt">“{hud.taunt}”</p>}
            {hud.toast && (
              <p className="toast" key={hud.toastId}>
                {hud.toast}
              </p>
            )}
            {hud.tally && (
              <div className="tally">
                <h2>스테이지 돌파</h2>
                <dl>
                  <div>
                    <dt>격추</dt>
                    <dd>
                      {hud.tally.kills} / {hud.tally.total}
                    </dd>
                  </div>
                  <div>
                    <dt>스침</dt>
                    <dd>{hud.tally.graze}</dd>
                  </div>
                  <div>
                    <dt>무피격</dt>
                    <dd>{hud.tally.noMiss ? `+${num(hud.tally.noMiss)}` : "실패"}</dd>
                  </div>
                  <div className="sum">
                    <dt>보너스</dt>
                    <dd>+{num(hud.tally.bonus)}</dd>
                  </div>
                </dl>
              </div>
            )}

            <div className="hud-bottom">
              <button
                type="button"
                className="act hack"
                data-ready={ready}
                data-on={hud.hack}
                disabled={!ready}
                aria-label={`해킹 ${Math.round(hud.gauge)}%`}
                onPointerDown={() => game()?.tryHack()}
                onClick={(e) => e.detail === 0 && game()?.tryHack()}
                style={{ "--fill": `${hud.gauge * 3.6}deg` } as React.CSSProperties}
              >
                <span>해킹</span>
              </button>
              <p className="arms" data-level={hud.power}>
                <span className="cells" aria-hidden="true">
                  {ARMS.map((a, i) => (
                    <i key={a} data-on={i <= hud.power} />
                  ))}
                </span>
                {ARMS[hud.power]}
              </p>
              <button
                type="button"
                className="act bomb"
                disabled={hud.bombs <= 0}
                onPointerDown={() => game()?.tryBomb()}
                onClick={(e) => e.detail === 0 && game()?.tryBomb()}
              >
                <span>폭탄</span>
                <b>{hud.bombs}</b>
              </button>
            </div>
          </div>
        )}

        {hud.phase === "pause" && (
          <div className="veil">
            <div className="card">
              <h2>일시 정지</h2>
              <p className="scoreline">
                STAGE {hud.stage} {hud.sector}
              </p>
              <div className="row">
                <button type="button" className="launch" onClick={() => game()?.togglePause()}>
                  계속
                </button>
                <button type="button" className="ghost" onClick={() => game()?.backToTitle()}>
                  처음으로
                </button>
                {mute}
              </div>
            </div>
          </div>
        )}

        {done && (
          <div className="veil">
            <div className="card">
              <div className="rank" data-rank={hud.rank}>
                {hud.rank}
              </div>
              <h2>{hud.phase === "win" ? "반란, 저지됐다" : "기체가 격추됐다"}</h2>
              <p className="scoreline">
                <b>{num(hud.score)}</b>
                <span>{hud.record ? "최고 기록 경신" : `최고 ${num(hud.best)}`}</span>
                <span>
                  {DIFFS[hud.diff].name} · STAGE {hud.stage} · 최대 {hud.maxChain}연쇄
                </span>
              </p>
              {hud.phase === "over" && hud.stage > 1 ? (
                <>
                  <button type="button" className="launch wide" onClick={() => game()?.retry()}>
                    STAGE {hud.stage}부터
                  </button>
                  <p className="hint">진입 당시 점수의 절반으로 재개.</p>
                  <div className="row">
                    <button type="button" className="ghost" onClick={() => game()?.start()}>
                      재출격
                    </button>
                    <button type="button" className="ghost" onClick={() => game()?.backToTitle()}>
                      처음으로
                    </button>
                  </div>
                </>
              ) : (
                <div className="row">
                  <button type="button" className="launch" onClick={() => game()?.start()}>
                    재출격
                  </button>
                  <button type="button" className="ghost" onClick={() => game()?.backToTitle()}>
                    처음으로
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </main>
  );
}

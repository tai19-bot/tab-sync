import { displayChord } from '../model/chord';
import { chordAt, nextChordChange, ticksBetween } from '../model/chordTimeline';
import { ticksPerBeat } from '../model/time';
import { setLoopEnabled, setLoopRange, useLoop } from '../playback/loop';
import { usePlayhead } from '../playback/playhead';
import { playFrom, setTempoPct, stopPlayback, toggleMetronome, usePlayback } from '../playback/player';
import { setTransportSource, toggleLoopOpen, useTransport } from '../playback/transport';
import { moveCursorToMeasure, setPadMode, useEditor } from '../state/editor';
import { YT_STATE } from '../youtube/ytApi';
import { pauseVideo, playVideo, setVideoRate, useVideo } from '../youtube/video';
import { cls } from './common';

const TEMPO_OPTIONS = [50, 60, 70, 75, 80, 85, 90, 95, 100, 105, 110, 120, 130, 150];

function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}

/** 再生バー: 動画／TAB音の切り替え・再生・速さ・A–B・同期（動画）またはメトロノーム（TAB音） */
export function TransportBar({ mini = false, focus = false }: { mini?: boolean; focus?: boolean }) {
  const song = useEditor((s) => s.song)!;
  const cursorMi = useEditor((s) => s.cursor.mi);
  const padMode = useEditor((s) => s.padMode);
  const readOnly = useEditor((s) => s.readOnly);
  const hasVideo = song.youtube !== null;
  const source = useTransport((s) => (hasVideo ? s.source : 'synth'));
  const loopOpen = useTransport((s) => s.loopOpen);
  const loop = useLoop();
  const synthPlaying = usePlayback((s) => s.playing);
  const tempoPct = usePlayback((s) => s.tempoPct);
  const metronome = usePlayback((s) => s.metronome);
  const vState = useVideo((s) => s.state);
  const vReady = useVideo((s) => s.ready);
  const rate = useVideo((s) => s.rate);
  const rates = useVideo((s) => s.rates);
  const videoPlaying = vState === YT_STATE.PLAYING || vState === YT_STATE.BUFFERING;

  const onPlay = () => {
    if (source === 'video') {
      if (videoPlaying) pauseVideo();
      else playVideo();
      return;
    }
    if (synthPlaying) {
      stopPlayback();
      return;
    }
    pauseVideo(); // 動画と同時には鳴らさない
    playFrom(song, cursorMi);
  };

  const playLabel =
    source === 'video'
      ? videoPlaying
        ? mini
          ? '⏸ 停止'
          : '⏸ 一時停止'
        : '▶ 再生'
      : synthPlaying
        ? '■ 停止'
        : mini
          ? `▶ ${cursorMi + 1}〜`
          : `▶ ${cursorMi + 1}小節〜`;

  const srcSwitch = hasVideo && (
    <div className={cls('src-switch', mini && 'small')} role="group" aria-label="鳴らすもの">
      <button
        className={cls(source === 'video' && 'is-on')}
        onClick={() => {
          stopPlayback();
          setTransportSource('video');
        }}
      >
        動画
      </button>
      <button
        className={cls(source === 'synth' && 'is-on')}
        onClick={() => {
          pauseVideo();
          setTransportSource('synth');
        }}
      >
        {mini ? 'TAB' : 'TAB音'}
      </button>
    </div>
  );

  const playButton = (
    <button
      className={cls('play-btn', (source === 'video' ? videoPlaying : synthPlaying) && 'is-playing')}
      onClick={onPlay}
      disabled={source === 'video' && !vReady}
    >
      {playLabel}
    </button>
  );

  const speedSelect =
    source === 'video' ? (
      <select className="speed-select" value={rate} onChange={(e) => setVideoRate(Number(e.target.value))} aria-label="再生速度">
        {rates.map((r) => (
          <option key={r} value={r}>
            {r}倍
          </option>
        ))}
      </select>
    ) : (
      <select
        className="speed-select"
        value={tempoPct}
        onChange={(e) => setTempoPct(song, Number(e.target.value))}
        aria-label="TAB音の速さ"
      >
        {TEMPO_OPTIONS.map((p) => (
          <option key={p} value={p}>
            {p}%
          </option>
        ))}
      </select>
    );

  const loopButton = (
    <button className={cls('tool-btn', loop.enabled && 'is-on', loopOpen && 'is-open')} onClick={toggleLoopOpen}>
      {loop.enabled ? `${loop.a + 1}-${loop.b + 1}` : 'A-B'}
    </button>
  );

  const toolButton =
    source === 'video' ? (
      // 共有リンクで見ているときは同期ポイントを変えられないので出さない
      !readOnly && (
      <button
        className={cls('tool-btn', padMode === 'sync' && 'is-open')}
        onClick={() => setPadMode(padMode === 'sync' ? 'fret' : 'sync')}
      >
        同期
      </button>
      )
    ) : (
      <button className={cls('tool-btn', metronome && 'is-on')} onClick={toggleMetronome} aria-label="メトロノーム">
        メトロ
      </button>
    );

  // 再生中のシンプル表示: 一時停止ボタンと、今の位置・コードだけ（A–B 中はその範囲も表示）
  const loopBadge = loop.enabled && (
    <span className="loop-badge" aria-label={`${loop.a + 1}〜${loop.b + 1}小節をリピート中`}>
      ⟲ {loop.a + 1}-{loop.b + 1}
    </span>
  );
  if (focus) {
    return (
      <div className={cls('transport-wrap noselect is-focus', mini && 'mini')}>
        {mini && <PositionBand mini />}
        <div className={mini ? 'mini-row' : 'transport'}>
          {playButton}
          {loopBadge}
        </div>
        {!mini && <PositionBand />}
      </div>
    );
  }

  if (mini) {
    // 再生しながら入力する画面（スマホ縦）: 動画（200×200）の右に縦に並べる
    return (
      <div className="transport-wrap mini noselect">
        <PositionBand mini />
        <div className="mini-row">
          {playButton}
          {speedSelect}
        </div>
        <div className="mini-row">
          {srcSwitch}
          {loopButton}
          {toolButton}
        </div>
      </div>
    );
  }

  return (
    <div className="transport-wrap noselect">
      <div className="transport">
        {srcSwitch}
        {playButton}
        {speedSelect}
        {loopButton}
        {toolButton}
      </div>
      <PositionBand />
    </div>
  );
}

export function LoopBar({ measureCount }: { measureCount: number }) {
  const { enabled, a, b } = useLoop();
  const cursorMi = useEditor((s) => s.cursor.mi);
  const playMi = usePlayhead((s) => s.mi);
  const max = measureCount - 1;
  const stepper = (label: string, value: number, onChange: (v: number) => void) => (
    <div className="loop-stepper">
      <span>{label}</span>
      <button onClick={() => onChange(Math.max(0, value - 1))} aria-label={`${label}を前へ`}>
        −
      </button>
      <b>{value + 1}</b>
      <button onClick={() => onChange(Math.min(max, value + 1))} aria-label={`${label}を後ろへ`}>
        ＋
      </button>
    </div>
  );
  return (
    <div className="loop-bar">
      {stepper('A', a, (v) => setLoopRange(v, Math.max(v, b), enabled))}
      {stepper('B', b, (v) => setLoopRange(Math.min(a, v), v, enabled))}
      <button
        className="tool-btn"
        onClick={() => {
          const from = playMi >= 0 ? playMi : cursorMi;
          setLoopRange(from, Math.min(max, from + 3), true);
        }}
      >
        ここから4小節
      </button>
      <button className={cls('tool-btn', enabled && 'is-on')} onClick={() => setLoopEnabled(!enabled)}>
        {enabled ? 'ON' : 'OFF'}
      </button>
    </div>
  );
}

/** 今の位置（小節・拍）と、今／次のコード。小節の表示をタップするとその小節に入力カーソルを移す */
function PositionBand({ mini = false }: { mini?: boolean }) {
  const song = useEditor((s) => s.song)!;
  const ph = usePlayhead();
  const synthPlaying = usePlayback((s) => s.playing);
  if (!ph.source || (ph.source === 'synth' && !synthPlaying)) return null;

  let posEl;
  if (ph.mi >= 0) {
    posEl = (
      <button
        className="pos-bar"
        onClick={() => {
          moveCursorToMeasure(ph.mi);
          setPadMode('fret');
        }}
        aria-label={`${ph.mi + 1}小節目に入力する`}
      >
        <b>{ph.mi + 1}</b>
        <small>小節 {ph.beat + 1}拍</small>
      </button>
    );
  } else if (ph.before) {
    posEl = (
      <div className="pos-bar is-wait">
        <small>開始前</small>
        <small>{ph.secToNext !== null ? `あと${ph.secToNext.toFixed(1)}秒` : ''}</small>
      </div>
    );
  } else if (ph.gapNext !== null) {
    posEl = (
      <div className="pos-bar is-wait">
        <small>間奏・待機</small>
        <small>
          次 {ph.gapNext + 1}小節{ph.secToNext !== null ? ` ${ph.secToNext.toFixed(1)}秒` : ''}
        </small>
      </div>
    );
  } else {
    posEl = (
      <div className="pos-bar is-wait">
        <small>曲の終わり</small>
      </div>
    );
  }

  const mi = ph.mi >= 0 ? ph.mi : ph.gapNext ?? 0;
  const tick = ph.mi >= 0 ? ph.tick : 0;
  const now = ph.mi >= 0 ? chordAt(song, mi, tick) : null;
  const next = nextChordChange(song, mi, ph.mi >= 0 ? tick : -1);
  const beatsUntil =
    next && ph.mi >= 0
      ? Math.ceil(ticksBetween(song, mi, tick, next.mi, next.tick) / ticksPerBeat(song.timeSig))
      : null;

  return (
    <div className={cls('now-next', mini && 'mini')}>
      {posEl}
      <div className="now">
        <small>今</small>
        <b>{now ? displayChord(now.name) : '—'}</b>
      </div>
      <div className="next">
        <small>次{beatsUntil !== null ? `（あと${beatsUntil}拍）` : ''}</small>
        <b>{next ? displayChord(next.name) : '—'}</b>
      </div>
      {!mini && ph.source === 'video' && <div className="video-time">{formatTime(ph.videoTime)}</div>}
    </div>
  );
}

/**
 * YouTube プレーヤーの管理と、再生位置 → 小節の追従。
 *
 * - 200ms ごとに getCurrentTime / 状態 / 速度を取得して VideoClock に渡す
 * - 再生中は requestAnimationFrame で補間した時刻から小節・拍を計算し、playhead に書く
 * - A–B リピート: B の小節の終わりを過ぎたら A の少し手前へシーク
 */
import { create } from 'zustand';
import { stopPlayback, usePlayback } from '../playback/player';
import { useLoop } from '../playback/loop';
import { clearPlayhead, setPlayhead } from '../playback/playhead';
import { showToast } from '../state/toast';
import { endOfMeasure, positionAt, timeOfPosition, type SyncMap } from '../sync/syncMap';
import { VideoClock } from '../sync/videoClock';
import { YT_STATE, loadYouTubeApi, ytErrorMessage, type YTPlayer } from './ytApi';

export type VideoSize = 'normal' | 'compact' | 'hidden';

interface VideoState {
  videoId: string | null;
  ready: boolean;
  error: string | null;
  /** YT_STATE の値 */
  state: number;
  rate: number;
  rates: number[];
  size: VideoSize;
}

export const useVideo = create<VideoState>(() => ({
  videoId: null,
  ready: false,
  error: null,
  state: YT_STATE.UNSTARTED,
  rate: 1,
  rates: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
  size: 'normal',
}));

const POLL_MS = 200;
/** A–B でループの頭に戻るとき、少し手前から鳴らす */
const LOOP_PREROLL_SEC = 0.2;

let player: YTPlayer | null = null;
let mountToken = 0;
const clock = new VideoClock();
let map: SyncMap | null = null;
let offsetSec = 0;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let raf = 0;
let loopCooldownUntil = 0;
let lastQuarter = -1;

export function setSyncMap(m: SyncMap): void {
  map = m;
  tick();
}

/** 表示のずれ補正（ms）。正の値 = ハイライトを遅らせる */
export function setDisplayOffset(ms: number): void {
  offsetSec = ms / 1000;
  tick();
}

export function setVideoSize(size: VideoSize): void {
  // 再生中は隠せない（YouTube の規約で、再生中のプレーヤーは 200×200px 以上で表示する）
  if (size === 'hidden' && useVideo.getState().state === YT_STATE.PLAYING) size = 'compact';
  useVideo.setState({ size });
}

/**
 * 動画をワンタップで隠す。YouTube の規約で再生中は隠せないので、再生中なら一時停止してから隠す。
 * もう一度再生すると「小」の大きさで表示に戻る（onStateChange で）
 */
export function hideVideo(): void {
  const s = useVideo.getState().state;
  if (s === YT_STATE.PLAYING || s === YT_STATE.BUFFERING) {
    pauseVideo();
    showToast('動画を一時停止して隠しました');
  }
  useVideo.setState({ size: 'hidden' });
}

export function showVideo(): void {
  useVideo.setState({ size: 'normal' });
}

// ---------- プレーヤーの作成・破棄 ----------

export async function mountPlayer(el: HTMLElement, videoId: string): Promise<void> {
  destroyPlayer();
  const token = ++mountToken;
  useVideo.setState({ videoId, ready: false, error: null, state: YT_STATE.UNSTARTED });
  let YT;
  try {
    YT = await loadYouTubeApi();
  } catch (e) {
    if (token === mountToken) useVideo.setState({ error: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (token !== mountToken || !el.isConnected) return;
  const target = document.createElement('div');
  el.replaceChildren(target);
  const p = new YT.Player(target, {
    videoId,
    width: '100%',
    height: '100%',
    playerVars: {
      playsinline: 1, // iOS で全画面にしない
      rel: 0,
      enablejsapi: 1,
      origin: location.origin,
    },
    events: {
      onReady: () => {
        if (token !== mountToken) return;
        let rates = useVideo.getState().rates;
        try {
          const r = p.getAvailablePlaybackRates();
          if (r.length) rates = r;
        } catch {
          /* 取得できない端末もある */
        }
        useVideo.setState({ ready: true, rates, rate: p.getPlaybackRate() || 1 });
        sample();
        tick();
      },
      onStateChange: (e) => {
        if (token !== mountToken) return;
        useVideo.setState({ state: e.data });
        if (e.data === YT_STATE.PLAYING) {
          stopPlayback(); // 合成音と同時には鳴らさない
          if (useVideo.getState().size === 'hidden') useVideo.setState({ size: 'compact' });
          startFrames();
        }
        sample();
        tick();
      },
      onError: (e) => {
        if (token !== mountToken) return;
        useVideo.setState({ error: ytErrorMessage(e.data) });
      },
      onPlaybackRateChange: (e) => {
        if (token === mountToken) useVideo.setState({ rate: e.data });
      },
    },
  });
  player = p;
  pollTimer = setInterval(() => {
    sample();
    if (clock.isRunning) startFrames(); // 広告・読み込み待ちから戻ったときも追従を再開
    // 画面の描画が間引かれる状況（省電力など）でも、0.2秒ごとには位置の表示を更新する
    tick();
  }, POLL_MS);
}

export function destroyPlayer(): void {
  mountToken++;
  clearInterval(pollTimer);
  pollTimer = undefined;
  cancelAnimationFrame(raf);
  raf = 0;
  try {
    player?.destroy();
  } catch {
    /* すでに破棄済み */
  }
  player = null;
  clearPlayhead('video');
  useVideo.setState({ videoId: null, ready: false, state: YT_STATE.UNSTARTED, error: null });
}

// ---------- 時刻の取得と追従 ----------

/** シーク直後は、プレーヤーがまだ古い時刻を返すことがあるので、移動先から大きく離れた値は少しの間使わない */
let seekTarget = 0;
let seekGraceUntil = 0;
const SEEK_GRACE_MS = 1200;

function sample(): void {
  if (!player) return;
  try {
    const now = performance.now();
    const raw = player.getCurrentTime() || 0;
    if (now < seekGraceUntil && Math.abs(raw - seekTarget) > 0.5) return;
    seekGraceUntil = 0;
    const state = player.getPlayerState();
    clock.sample(raw, state === YT_STATE.PLAYING, player.getPlaybackRate() || 1, now);
  } catch {
    /* プレーヤーの準備中 */
  }
}

function startFrames(): void {
  if (raf) return;
  const frame = () => {
    tick();
    raf = clock.isRunning ? requestAnimationFrame(frame) : 0;
  };
  raf = requestAnimationFrame(frame);
}

function tick(): void {
  if (!player || !map) return;
  // TAB音の再生中は、そちらの位置を表示する（止まっている動画の位置で上書きしない）
  if (usePlayback.getState().playing) return;
  const now = performance.now();
  const videoTime = clock.now(now);
  const t = videoTime - offsetSec;
  const moving = clock.isRunning;

  // A–B リピート
  const loop = useLoop.getState();
  if (moving && loop.enabled && now > loopCooldownUntil && map.measureCount > 0) {
    const end = endOfMeasure(map, loop.b);
    const start = timeOfPosition(map, loop.a);
    if (t >= end || t < start - 1) {
      seekVideo(start - LOOP_PREROLL_SEC + offsetSec);
      return;
    }
  }

  // 動画の時刻の表示は 0.25 秒ごとに更新（毎フレーム再描画しない）
  const q = Math.floor(videoTime * 4);
  const vt = q !== lastQuarter ? { videoTime } : {};
  lastQuarter = q;
  const pos = positionAt(map, t);
  switch (pos.kind) {
    case 'bar':
      setPlayhead({ source: 'video', moving, ...vt, mi: pos.mi, beat: pos.beat, tick: pos.beat * map.ticksPerBeat, gapNext: null, secToNext: null, before: false });
      break;
    case 'gap':
      setPlayhead({ source: 'video', moving, ...vt, mi: -1, beat: -1, gapNext: pos.nextMi, secToNext: Math.ceil(pos.secToNext * 10) / 10, before: false });
      break;
    case 'before':
      setPlayhead({ source: 'video', moving, ...vt, mi: -1, beat: -1, gapNext: 0, secToNext: Math.ceil(pos.secToNext * 10) / 10, before: true });
      break;
    case 'after':
      setPlayhead({ source: 'video', moving, ...vt, mi: -1, beat: -1, gapNext: null, secToNext: null, before: false });
      break;
  }
}

// ---------- 操作 ----------

/** 必ずタップの処理の中から呼ぶ（iOS の自動再生の制限） */
export function playVideo(): void {
  if (!player) return;
  stopPlayback();
  player.playVideo();
  // iOS では最初の1回だけ、動画そのものをタップしないと再生できないことがある
  setTimeout(() => {
    const s = useVideo.getState().state;
    if (player && s !== YT_STATE.PLAYING && s !== YT_STATE.BUFFERING) {
      showToast('再生が始まらないときは、最初の1回だけ動画の ▶ を直接タップしてください', 5000);
    }
  }, 1800);
}

export function pauseVideo(): void {
  try {
    player?.pauseVideo();
  } catch {
    /* 準備中 */
  }
}

export function isVideoPlaying(): boolean {
  return useVideo.getState().state === YT_STATE.PLAYING;
}

export function seekVideo(sec: number): void {
  if (!player) return;
  const t = Math.max(0, sec);
  player.seekTo(t, true);
  clock.reset(t, performance.now());
  seekTarget = t;
  seekGraceUntil = performance.now() + SEEK_GRACE_MS;
  loopCooldownUntil = performance.now() + 800;
  tick();
}

/** 小節 mi の頭へシーク（再生中ならそのまま再生が続く） */
export function seekToMeasure(mi: number): void {
  if (!map) return;
  seekVideo(timeOfPosition(map, mi) + offsetSec);
}

export function setVideoRate(rate: number): void {
  try {
    player?.setPlaybackRate(rate);
  } catch {
    /* 準備中 */
  }
}

/** 今の動画の時刻（補間込み）。「今ここを◯小節目の頭にする」で使う */
export function currentVideoTime(): number {
  return clock.now(performance.now());
}

export function hasPlayer(): boolean {
  return player !== null && useVideo.getState().ready;
}

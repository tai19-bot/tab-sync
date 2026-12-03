/**
 * TAB の合成音再生。
 *
 * 音の予約は「先読みスケジューラ」方式: 25ms ごとに、これから 150ms 以内に鳴る音を
 * AudioContext の時刻で予約する（JS のタイマーがぶれても音の時刻はずれない）。
 * 「AudioContext の時刻 → 曲の時刻」の対応（アンカー）を持ち、A–B リピートでは
 * ループの終わりで新しいアンカーを追加して、ループの頭の音をすき間なく予約する。
 * 画面の位置は requestAnimationFrame で計算し、共通の playhead ストアに書く。
 */
import { create } from 'zustand';
import { audioTime, ensureAudio, playClick, playMute, playPluck, stopAllVoices } from '../audio/guitarSynth';
import type { Song } from '../model/types';
import { useLoop } from './loop';
import { clearPlayhead, setPlayhead } from './playhead';
import {
  OPEN_STRING_MIDI,
  buildTimeline,
  firstBeatAtOrAfter,
  firstEventAtOrAfter,
  positionAt,
  timeOfMeasure,
  type Timeline,
} from './timeline';

interface PlaybackState {
  playing: boolean;
  /** 再生の速さ（%） */
  tempoPct: number;
  metronome: boolean;
}

export const usePlayback = create<PlaybackState>(() => ({
  playing: false,
  tempoPct: 100,
  metronome: false,
}));

const LOOKAHEAD_SEC = 0.15;
const TICK_MS = 25;
/** 和音を少しずつずらして鳴らす（ダウンストローク） */
const STRUM_SEC = 0.012;

interface Anchor {
  audioStart: number;
  songStart: number;
}

let timeline: Timeline | null = null;
let anchors: Anchor[] = [];
let nextEvent = 0;
let nextBeat = 0;
/** ここまでの曲の時刻の音は予約済み */
let scheduledUntil = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let raf = 0;
let currentMi = 0;

/** いま鳴っている曲の時刻（ループの切り替わりも考慮） */
function songTimeNow(): number {
  const a = audioTime();
  if (anchors.length === 0) return 0;
  if (a < anchors[0].audioStart) return anchors[0].songStart; // 鳴り始め前
  let anc = anchors[0];
  for (const x of anchors) if (x.audioStart <= a) anc = x;
  return anc.songStart + (a - anc.audioStart);
}

function scheduleRange(tl: Timeline, anc: Anchor, until: number): void {
  while (nextEvent < tl.events.length && tl.events[nextEvent].time < until) {
    const ev = tl.events[nextEvent++];
    const when = anc.audioStart + (ev.time - anc.songStart);
    // 低い弦から順に鳴らす
    const notes = [...ev.notes].sort((a, b) => b.string - a.string);
    notes.forEach((n, k) => {
      const t = when + k * STRUM_SEC;
      if (n.midi === null) playMute(OPEN_STRING_MIDI[n.string], t);
      else
        playPluck(n.midi, t, ev.duration - k * STRUM_SEC, notes.length > 3 ? 0.26 : 0.34, {
          tech: n.tech,
          fromMidi: n.fromMidi,
        });
    });
  }
  const metronome = usePlayback.getState().metronome;
  while (nextBeat < tl.beats.length && tl.beats[nextBeat].time < until) {
    const b = tl.beats[nextBeat++];
    if (metronome) playClick(anc.audioStart + (b.time - anc.songStart), b.accent);
  }
}

function schedule(): void {
  const tl = timeline;
  if (!tl || anchors.length === 0) return;
  const horizonAudio = audioTime() + LOOKAHEAD_SEC;
  for (let guard = 0; guard < 8; guard++) {
    const anc = anchors[anchors.length - 1];
    const horizonSong = anc.songStart + (horizonAudio - anc.audioStart);
    const loop = useLoop.getState();
    const loopEnd = loop.enabled ? timeOfMeasure(tl, loop.b + 1) : Number.POSITIVE_INFINITY;
    const looping = loop.enabled && anc.songStart < loopEnd;
    const until = Math.min(horizonSong, looping ? loopEnd : Number.POSITIVE_INFINITY, tl.totalSec);
    scheduleRange(tl, anc, until);
    scheduledUntil = until;
    if (looping && horizonSong >= loopEnd) {
      // ループの終わり → 頭（A）へ
      const loopStart = timeOfMeasure(tl, loop.a);
      anchors.push({ audioStart: anc.audioStart + (loopEnd - anc.songStart), songStart: loopStart });
      if (anchors.length > 4) anchors = anchors.slice(-4);
      nextEvent = firstEventAtOrAfter(tl, loopStart);
      nextBeat = firstBeatAtOrAfter(tl, loopStart);
      continue;
    }
    break;
  }
  const loopOn = useLoop.getState().enabled;
  if (!loopOn && songTimeNow() > tl.totalSec + 0.2) stopPlayback();
}

function frame(): void {
  const tl = timeline;
  if (!tl) return;
  const pos = positionAt(tl, Math.min(songTimeNow(), tl.totalSec - 1e-6));
  currentMi = pos.mi;
  setPlayhead({
    source: 'synth',
    moving: true,
    mi: pos.mi,
    beat: pos.beat,
    tick: pos.beat * tl.ticksPerBeat,
    gapNext: null,
    secToNext: null,
    before: false,
  });
  raf = requestAnimationFrame(frame);
}

function clearTimers(): void {
  clearInterval(timer);
  timer = undefined;
  cancelAnimationFrame(raf);
}

/** fromMi 小節目の頭から再生する。必ずタップの処理の中から呼ぶ（iOS の音の制限） */
export function playFrom(song: Song, fromMi: number): void {
  ensureAudio();
  clearTimers();
  stopAllVoices();
  const factor = usePlayback.getState().tempoPct / 100;
  const tl = buildTimeline(song, factor);
  timeline = tl;
  let mi = Math.max(0, Math.min(fromMi, song.measures.length - 1));
  const loop = useLoop.getState();
  if (loop.enabled && (mi < loop.a || mi > loop.b)) mi = Math.min(loop.a, song.measures.length - 1);
  const songStart = timeOfMeasure(tl, mi);
  anchors = [{ audioStart: audioTime() + 0.1, songStart }];
  nextEvent = firstEventAtOrAfter(tl, songStart);
  nextBeat = firstBeatAtOrAfter(tl, songStart);
  scheduledUntil = songStart;
  currentMi = mi;
  usePlayback.setState({ playing: true });
  schedule();
  timer = setInterval(schedule, TICK_MS);
  raf = requestAnimationFrame(frame);
}

export function stopPlayback(): void {
  clearTimers();
  stopAllVoices();
  timeline = null;
  anchors = [];
  if (usePlayback.getState().playing) usePlayback.setState({ playing: false });
  clearPlayhead('synth');
}

/** 再生中に曲が編集されたら、今の位置のまま新しい内容で続ける */
export function updatePlayingSong(song: Song): void {
  if (!timeline || !usePlayback.getState().playing) return;
  const factor = usePlayback.getState().tempoPct / 100;
  const tl = buildTimeline(song, factor);
  const old = timeline;
  const sameTiming =
    tl.barStart.length === old.barStart.length && tl.barStart.every((t, i) => Math.abs(t - old.barStart[i]) < 1e-9);
  if (!sameTiming) {
    // テンポや小節数が変わって時刻がずれた → 今の小節の頭から新しいテンポで鳴らし直す
    playFrom(song, Math.max(0, currentMi));
    return;
  }
  timeline = tl;
  nextEvent = firstEventAtOrAfter(tl, scheduledUntil);
  nextBeat = firstBeatAtOrAfter(tl, scheduledUntil);
}

export function setTempoPct(song: Song | null, pct: number): void {
  const tempoPct = Math.max(25, Math.min(200, Math.round(pct)));
  usePlayback.setState({ tempoPct });
  // 速さを変えたら、今の小節の頭からやり直す
  if (usePlayback.getState().playing && song) playFrom(song, Math.max(0, currentMi));
}

export function toggleMetronome(): void {
  usePlayback.setState((s) => ({ metronome: !s.metronome }));
}

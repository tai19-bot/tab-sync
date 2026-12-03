/**
 * ギターの合成音（Web Audio）。音源ファイルは使わず、Karplus-Strong 法で弦をはじいた音を計算で作る。
 *
 * - 音の高さごとに波形を1回だけ計算してキャッシュし、再生時は AudioBufferSourceNode で鳴らす。
 * - 計算上の周期は整数サンプルなので、playbackRate で正確な音程に補正する。
 * - iOS は AudioContext をタップの中で作る／再開する必要がある（ensureAudio をタップ直後に呼ぶ）。
 */

import type { Technique } from '../model/types';

type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };
type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
const pluckCache = new Map<number, { buffer: AudioBuffer; rate: number }>();
let noiseBuffer: AudioBuffer | null = null;

interface Voice {
  src: AudioScheduledSourceNode;
  gain: GainNode;
}
const active = new Set<Voice>();

/** タップの処理の中で呼ぶこと（iOS の自動再生制限のため） */
export function ensureAudio(): AudioContext {
  // マナーモード（消音スイッチ）でも鳴らす（Safari の Audio Session API。未対応環境では何もしない）
  try {
    const nav = navigator as AudioSessionNavigator;
    if (nav.audioSession && nav.audioSession.type !== 'playback') nav.audioSession.type = 'playback';
  } catch {
    /* 未対応 */
  }
  if (!ctx) {
    const AC = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 5500;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(lowpass);
    lowpass.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state !== 'running') void ctx.resume();
  return ctx;
}

export function audioTime(): number {
  return ctx?.currentTime ?? 0;
}

function midiToFreq(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function pluck(c: AudioContext, midi: number): { buffer: AudioBuffer; rate: number } {
  const hit = pluckCache.get(midi);
  if (hit) return hit;
  const sr = c.sampleRate;
  const freq = midiToFreq(midi);
  const n = Math.max(2, Math.floor(sr / freq - 0.5));
  const actualFreq = sr / (n + 0.5); // 平均化フィルタの遅れ 0.5 サンプル分を含めた実際の周波数
  // 低い弦ほど長く響く（残響時間 T60: E2 ≈ 4.5秒、E5 ≈ 1.2秒）
  const t60 = 1.2 + 3.3 * Math.min(1, Math.max(0, (76 - midi) / 36));
  const g = Math.pow(10, -3 / (t60 * actualFreq));
  // 波形の長さは最大 3.2 秒（メモリ節約。1音あたり約 0.6MB）
  const len = Math.floor(sr * Math.min(t60, 3.2));
  const buffer = c.createBuffer(1, len, sr);
  const y = buffer.getChannelData(0);
  // 励起: 少しこもらせたノイズ（直流分を除く）
  let prev = 0;
  let mean = 0;
  for (let i = 0; i < n; i++) {
    prev += 0.55 * (Math.random() * 2 - 1 - prev);
    y[i] = prev;
    mean += prev;
  }
  mean /= n;
  for (let i = 0; i < n; i++) y[i] = (y[i] - mean) * 0.9;
  for (let i = n; i < len; i++) {
    const a = y[i - n];
    const b = i - n - 1 >= 0 ? y[i - n - 1] : 0;
    y[i] = g * 0.5 * (a + b);
  }
  const fade = Math.min(len, Math.floor(sr * 0.05));
  for (let i = 0; i < fade; i++) y[len - 1 - i] *= i / fade;
  const entry = { buffer, rate: freq / actualFreq };
  pluckCache.set(midi, entry);
  return entry;
}

function track(src: AudioScheduledSourceNode, gain: GainNode): void {
  const v = { src, gain };
  active.add(v);
  src.onended = () => {
    active.delete(v);
    gain.disconnect();
  };
}

/** 奏法ごとの鳴らし方 */
export interface PluckOptions {
  tech?: Technique;
  /** 鳴り始めの高さ（スライド・ベンドを戻す）。ここから midi へ音程を動かす */
  fromMidi?: number;
}

/**
 * peak から時定数 tau で減衰させ、end で 0 にする（end の時点の値を計算して置くので、つなぎ目でプチッと鳴らない）
 */
function decayTo0(g: AudioParam, peak: number, from: number, tau: number, end: number): void {
  g.setTargetAtTime(0, from, tau);
  const t = Math.max(from, end - 0.02);
  g.setValueAtTime(peak * Math.exp(-(t - from) / tau), t);
  g.linearRampToValueAtTime(0, end + 0.02);
}

/** 半音 st 個分の playbackRate の倍率 */
const semis = (st: number) => 2 ** (st / 12);

/** 弦をはじく。duration 秒で止める（次の音・休符・小節の終わり）。opts.tech で奏法を再現する */
export function playPluck(midi: number, when: number, duration: number, velocity = 0.32, opts: PluckOptions = {}): void {
  if (!ctx || !master) return;
  const { tech, fromMidi } = opts;
  if (tech === 'harmonic') {
    playHarmonic(midi, when, duration, velocity);
    return;
  }
  const { buffer, rate } = pluck(ctx, midi);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const pr = src.playbackRate;
  const gain = ctx.createGain();
  const natural = buffer.duration / rate;
  let end = when + Math.max(0.03, Math.min(duration, natural));
  let vel = velocity;
  /** はじき直さない音（h/p・スライド・ベンド戻し）は、アタックの「カチッ」を和らげる */
  let soft = false;
  let filterHz: number | null = null;
  /** 音程を動かす時間（ベンド・戻し） */
  const bendSec = Math.min(0.25, Math.max(0.08, duration * 0.3));
  let lfo: OscillatorNode | null = null;

  pr.setValueAtTime(rate, when);
  switch (tech) {
    case 'hammer':
    case 'pull':
      vel *= 0.6;
      soft = true;
      filterHz = 2200;
      break;
    case 'slideUp':
    case 'slideDown': {
      vel *= 0.7;
      soft = true;
      filterHz = 2600;
      const from = fromMidi ?? midi;
      pr.setValueAtTime(rate * semis(from - midi), when);
      pr.exponentialRampToValueAtTime(rate, when + Math.min(0.09, Math.max(0.03, duration * 0.4)));
      break;
    }
    case 'bendHalf':
    case 'bendFull': {
      const up = tech === 'bendHalf' ? 1 : 2;
      const t0 = when + Math.min(0.04, duration * 0.15);
      pr.setValueAtTime(rate, t0);
      pr.exponentialRampToValueAtTime(rate * semis(up), t0 + bendSec);
      break;
    }
    case 'release': {
      vel *= 0.6;
      soft = true;
      filterHz = 2600;
      const from = fromMidi ?? midi + 2;
      const t0 = when + Math.min(0.03, duration * 0.1);
      pr.setValueAtTime(rate * semis(from - midi), when);
      pr.setValueAtTime(rate * semis(from - midi), t0);
      pr.exponentialRampToValueAtTime(rate, t0 + bendSec);
      break;
    }
    case 'vibrato': {
      // 約 5.5Hz で ±1/4 半音ほど揺らす（鳴り始めは揺らさず、少しずつ深く）
      lfo = ctx.createOscillator();
      lfo.frequency.value = 5.5;
      const depth = ctx.createGain();
      const d = rate * (semis(0.3) - 1);
      depth.gain.setValueAtTime(0, when);
      depth.gain.setValueAtTime(0, when + Math.min(0.12, duration * 0.2));
      depth.gain.linearRampToValueAtTime(d, when + Math.min(0.4, Math.max(0.15, duration * 0.5)));
      lfo.connect(depth);
      depth.connect(pr);
      break;
    }
    case 'palmMute':
      // 手のひらで弦を押さえた、詰まった短い音
      vel *= 0.9;
      filterHz = 900;
      end = Math.min(end, when + 0.25);
      break;
    case 'ghost':
      vel *= 0.35;
      filterHz = 1500;
      end = Math.min(end, when + 0.15);
      break;
  }

  if (soft) {
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(vel, when + 0.008);
  } else {
    gain.gain.setValueAtTime(vel, when);
  }
  if (tech === 'palmMute') {
    decayTo0(gain.gain, vel, when + 0.01, 0.06, end);
  } else {
    gain.gain.setValueAtTime(vel, Math.max(when + 0.008, end - 0.03));
    gain.gain.linearRampToValueAtTime(0, end + 0.02);
  }

  let out: AudioNode = src;
  if (filterHz !== null) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = filterHz;
    lp.Q.value = 0.5;
    src.connect(lp);
    out = lp;
  }
  out.connect(gain);
  gain.connect(master);
  src.start(when);
  src.stop(end + 0.05);
  if (lfo) {
    lfo.start(when);
    lfo.stop(end + 0.05);
  }
  track(src, gain);
}

/** ハーモニクス: 倍音だけの澄んだ高い音（正弦波＋かすかな2倍音、ゆっくり減衰） */
function playHarmonic(midi: number, when: number, duration: number, velocity: number): void {
  if (!ctx || !master) return;
  const freq = midiToFreq(midi);
  const end = when + Math.max(0.05, Math.min(duration, 2.5));
  const gain = ctx.createGain();
  const peak = velocity * 0.7;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(peak, when + 0.004);
  decayTo0(gain.gain, peak, when + 0.004, 0.7, end);
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = freq;
  const osc2 = ctx.createOscillator();
  osc2.type = 'sine';
  osc2.frequency.value = freq * 2;
  const g2 = ctx.createGain();
  g2.gain.value = 0.12;
  osc.connect(gain);
  osc2.connect(g2);
  g2.connect(gain);
  gain.connect(master);
  osc.start(when);
  osc2.start(when);
  osc.stop(end + 0.05);
  osc2.stop(end + 0.05);
  track(osc, gain);
  track(osc2, gain);
}

/** ミュート（×）: 短い「チャッ」という音 */
export function playMute(openMidi: number, when: number, velocity = 0.5): void {
  if (!ctx || !master) return;
  if (!noiseBuffer) {
    const len = Math.floor(ctx.sampleRate * 0.06);
    noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = midiToFreq(openMidi) * 4;
  bp.Q.value = 1.2;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(velocity, when);
  gain.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
  src.connect(bp);
  bp.connect(gain);
  gain.connect(master);
  src.start(when);
  src.stop(when + 0.07);
  track(src, gain);
}

/** メトロノームのクリック（小節の頭は高い音） */
export function playClick(when: number, accent: boolean): void {
  if (!ctx || !master) return;
  const osc = ctx.createOscillator();
  osc.frequency.value = accent ? 1760 : 1175;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.3, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain);
  gain.connect(master);
  osc.start(when);
  osc.stop(when + 0.06);
  track(osc, gain);
}

/** 鳴っている音をすべて素早く止める */
export function stopAllVoices(): void {
  if (!ctx) return;
  const now = ctx.currentTime;
  for (const v of active) {
    try {
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setValueAtTime(v.gain.gain.value, now);
      v.gain.gain.linearRampToValueAtTime(0, now + 0.03);
      v.src.stop(now + 0.04);
    } catch {
      /* すでに止まっている */
    }
  }
  active.clear();
}

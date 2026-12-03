import { useMemo, useRef, useState } from 'react';
import { bpmFromSyncPoints, syncPointsWithIndex } from '../model/syncOps';
import { TapTempo } from '../model/tapTempo';
import { tempoChanges } from '../model/tempo';
import { usePlayhead } from '../playback/playhead';
import {
  nudgeSyncPointAt,
  removeSyncPointAt,
  setPadMode,
  setSongBpm,
  setSyncPointAt,
  useEditor,
} from '../state/editor';
import { updateSettings, useSettings } from '../state/settings';
import { showToast } from '../state/toast';
import { buildSyncMap, syncWarnings } from '../sync/syncMap';
import { YT_STATE } from '../youtube/ytApi';
import { currentVideoTime, playVideo, seekVideo, setVideoSize, useVideo, type VideoSize } from '../youtube/video';
import { cls, Segmented } from './common';

function formatTimeMs(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}`;
}

const NUDGES = [-0.1, -0.01, -0.001, 0.001, 0.01, 0.1];

/**
 * 同期の設定（画面下のパネル。動画の上には重ねない）。
 * 1. BPM を合わせる（数値・タップ・2つの同期ポイントから計算）
 * 2. 再生しながら「今ここを◯小節目の頭にする」をタップ
 * 3. ミリ秒単位で微調整。MV の途中にセリフ等があれば、その後の小節にも同期ポイントを置く
 */
export function SyncPanel({ compact = false }: { compact?: boolean }) {
  const song = useEditor((s) => s.song)!;
  const playMi = usePlayhead((s) => s.mi);
  const gapNext = usePlayhead((s) => s.gapNext);
  const offsetMs = useSettings((s) => s.settings.displayOffsetMs);
  const vState = useVideo((s) => s.state);
  const size = useVideo((s) => s.size);
  const points = syncPointsWithIndex(song);
  const warnings = useMemo(() => syncWarnings(buildSyncMap(song)), [song]);

  // 初期値: まだ1小節目しか無ければ1小節目、それ以外は今の小節
  const initialBar = points.length === 1 && points[0].mi === 0 ? 0 : playMi >= 0 ? playMi : (gapNext ?? 0);
  const [bar, setBar] = useState(initialBar);
  const [tapBpm, setTapBpm] = useState<number | null>(null);
  const [tapCount, setTapCount] = useState(0);
  const tapper = useRef(new TapTempo());
  const suggested = bpmFromSyncPoints(song);
  const changes = tempoChanges(song);
  const max = song.measures.length - 1;

  const markHere = () => {
    const t = currentVideoTime();
    setSyncPointAt(bar, t);
    showToast(`${bar + 1}小節目の頭 = ${formatTimeMs(t)} にしました`);
  };

  return (
    <div className={cls('pad sync-panel noselect', compact && 'is-compact')}>
      <div className="sync-head">
        <b>同期の設定</b>
        <button className="tool-btn" onClick={() => setPadMode('fret')}>
          閉じる
        </button>
      </div>

      <div className="sync-scroll">
        <div className="sync-mark">
          <span>今ここを</span>
          <div className="loop-stepper">
            <button onClick={() => setBar(Math.max(0, bar - 1))} aria-label="前の小節">
              −
            </button>
            <b>{bar + 1}</b>
            <button onClick={() => setBar(Math.min(max, bar + 1))} aria-label="次の小節">
              ＋
            </button>
          </div>
          <span>小節目の頭に</span>
          <button className="mark-btn" onClick={markHere}>
            ここ！
          </button>
        </div>
        <p className="field-hint">
          動画を再生して、{bar + 1}小節目が始まる瞬間に「ここ！」を押します。一時停止中に押すと、止めた位置になります。
        </p>

        <div className="sync-row">
          <span className="sync-label">{changes.length ? '最初のBPM' : 'BPM'}</span>
          <button className="tool-btn" onClick={() => setSongBpm(song.bpm - 1)}>
            −
          </button>
          <b className="sync-value">{song.bpm}</b>
          <button className="tool-btn" onClick={() => setSongBpm(song.bpm + 1)}>
            ＋
          </button>
          <button
            className="tool-btn"
            onClick={() => {
              const v = tapper.current.tap(performance.now());
              setTapCount(tapper.current.count);
              setTapBpm(v);
            }}
          >
            タップ{tapCount > 0 ? `(${tapCount})` : ''}
          </button>
          {tapBpm !== null && (
            <button
              className="tool-btn is-on"
              onClick={() => {
                setSongBpm(tapBpm);
                tapper.current.reset();
                setTapCount(0);
                setTapBpm(null);
              }}
            >
              {tapBpm}に
            </button>
          )}
        </div>
        {changes.length > 0 && (
          <p className="field-hint">
            テンポ変更: {changes.map((c) => `${c.mi + 1}小節目〜 ♩=${c.bpm}`).join('、')}
            <br />
            変更・取り消しは、その小節の「⋯」メニューから。
          </p>
        )}
        {changes.length === 0 && suggested !== null && Math.abs(suggested - song.bpm) >= 0.01 && (
          <div className="sync-row">
            <span className="field-hint">最初と最後の同期ポイントから計算すると {suggested}</span>
            <button className="tool-btn is-on" onClick={() => setSongBpm(suggested)}>
              適用
            </button>
          </div>
        )}

        <div className="sync-points">
          {points.map(({ mi, point }) => (
            <div key={point.measureId} className={cls('sync-point', warnings.includes(mi) && 'is-warn')}>
              <div className="sync-point-head">
                <b>{mi + 1}小節目</b>
                <span>= {formatTimeMs(point.timeSec)}</span>
                <button
                  className="tool-btn"
                  onClick={() => {
                    seekVideo(Math.max(0, point.timeSec - 1.5));
                    if (vState !== YT_STATE.PLAYING) playVideo();
                  }}
                >
                  ▶確認
                </button>
                {points.length > 1 && (
                  <button
                    className="tool-btn danger-text"
                    onClick={() => window.confirm(`${mi + 1}小節目の同期ポイントを削除しますか？`) && removeSyncPointAt(mi)}
                  >
                    削除
                  </button>
                )}
              </div>
              <div className="nudges">
                {NUDGES.map((d) => (
                  <button key={d} onClick={() => nudgeSyncPointAt(mi, d)}>
                    {d > 0 ? '+' : '−'}
                    {Math.round(Math.abs(d) * 1000)}
                  </button>
                ))}
              </div>
              {warnings.includes(mi) && <p className="field-error">前の同期ポイントより早い時刻になっています</p>}
            </div>
          ))}
          <p className="field-hint">
            ±の数字はミリ秒です。MVの途中にセリフや効果音が入るときは、その後の小節でも「ここ！」を押して同期ポイントを追加してください。
          </p>
        </div>

        <div className="sync-row">
          <span className="sync-label">表示のずれ</span>
          <button className="tool-btn" onClick={() => updateSettings({ displayOffsetMs: offsetMs - 10 })}>
            −10
          </button>
          <b className="sync-value">{offsetMs}ms</b>
          <button className="tool-btn" onClick={() => updateSettings({ displayOffsetMs: offsetMs + 10 })}>
            ＋10
          </button>
        </div>
        <p className="field-hint">ハイライトが音より早く感じるときは＋（Bluetoothイヤホンなど）。全曲共通です。</p>

        <div className="field">
          <label>動画の大きさ</label>
          <Segmented<VideoSize>
            value={size}
            options={[
              { value: 'normal', label: '標準' },
              { value: 'compact', label: '小' },
              { value: 'hidden', label: '隠す（停止中）' },
            ]}
            onChange={setVideoSize}
          />
        </div>
      </div>
    </div>
  );
}

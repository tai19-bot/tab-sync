import { useEffect, useState } from 'react';
import { songDisplayTitle } from '../model/song';
import { hasTempoChanges } from '../model/tempo';
import { clampLoop, setLoopRange } from '../playback/loop';
import { stopPlayback, updatePlayingSong } from '../playback/player';
import { setTransportSource, useTransport } from '../playback/transport';
import { updateSettings, useSettings } from '../state/settings';
import { showToast } from '../state/toast';
import { buildSyncMap } from '../sync/syncMap';
import { setDisplayOffset, setSyncMap } from '../youtube/video';
import {
  addMeasuresAtEnd,
  clearSelection,
  closeSong,
  copyMeasures,
  deleteMeasureRange,
  duplicateMeasureRange,
  openSong,
  selectionRange,
  setPadMode,
  useEditor,
} from '../state/editor';
import { useLibrary } from '../state/library';
import { ChordPad } from './ChordPad';
import { cls, Sheet } from './common';
import { FretPad } from './FretPad';
import { MeasureMenu } from './MeasureMenu';
import { navigate } from './router';
import { SettingsSheet } from './SettingsSheet';
import { SongInfoSheet } from './SongInfoSheet';
import { exportSongs } from './SongListPage';
import { TabView } from './TabView';
import { SyncPanel } from './SyncPanel';
import { LoopBar, TransportBar } from './TransportBar';
import { useSongLayout } from './useSongLayout';
import { useTabFollow } from './useTabFollow';
import { VideoPanel } from './VideoPanel';

const SAVE_LABEL = { saved: '保存済み', pending: '編集中', saving: '保存中…', error: '保存失敗' } as const;

export function SongPage({ id }: { id: string }) {
  const stored = useLibrary((s) => s.songs[id]);
  const song = useEditor((s) => s.song);
  const padMode = useEditor((s) => s.padMode);
  const selection = useEditor((s) => s.selection);
  const saveState = useEditor((s) => s.saveState);
  const cursor = useEditor((s) => s.cursor);
  const chordTarget = useEditor((s) => s.chordTarget);
  const [menuMi, setMenuMi] = useState<number | null>(null);
  const [songMenu, setSongMenu] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const offsetMs = useSettings((s) => s.settings.displayOffsetMs);
  const loopOpen = useTransport((s) => s.loopOpen);
  const { landscape, horizontal, mini, compactPad, focus, dense } = useSongLayout(!!song?.youtube, padMode, selection);
  const follow = useTabFollow({ cursor, chordTarget, padMode, horizontal });

  // 画面を開いたときだけ読み込む（編集中に保存済みデータで上書きしないよう、id 以外には反応させない）。
  // 保存済みデータとエディタの曲が同一オブジェクトなら、前回の履歴・カーソルのまま再開する。
  useEffect(() => {
    const saved = useLibrary.getState().songs[id];
    if (saved && useEditor.getState().song !== saved) openSong(saved);
  }, [id]);

  // 動画が登録されている曲は、再生バーを「動画」にする（あとから URL を登録したときも）
  const videoId = song?.youtube?.videoId ?? null;
  useEffect(() => {
    setTransportSource(videoId ? 'video' : 'synth');
  }, [videoId]);

  // 同期ポイント・BPM・小節が変わったら、動画の時刻 ⇔ 小節の対応を作り直す
  useEffect(() => {
    if (!song) return;
    setSyncMap(buildSyncMap(song));
    clampLoop(song.measures.length);
  }, [song]);

  useEffect(() => setDisplayOffset(offsetMs), [offsetMs]);

  useEffect(
    () => () => {
      stopPlayback();
      void closeSong();
    },
    [],
  );

  // 再生中に編集したら、その内容ですぐ鳴らす
  useEffect(() => {
    if (song) updatePlayingSong(song);
  }, [song]);

  if (!stored) {
    return (
      <div className="page">
        <header className="app-header">
          <button className="icon-btn" onClick={() => navigate({ name: 'list' })} aria-label="曲一覧へ">
            ←
          </button>
        </header>
        <div className="splash">曲が見つかりません。</div>
      </div>
    );
  }
  if (!song || song.id !== id) return <div className="splash">読み込み中…</div>;

  const [selStart, selEnd] = selection ? selectionRange(selection) : [0, 0];

  const addBar = (
    <div className={cls('add-bar', horizontal && 'is-vertical')}>
      <button className="btn small" onClick={() => addMeasuresAtEnd(1)}>
        ＋1小節
      </button>
      <button className="btn small" onClick={() => addMeasuresAtEnd(4)}>
        ＋4小節
      </button>
      <button className="btn small" onClick={() => addMeasuresAtEnd(8)}>
        ＋8小節
      </button>
    </div>
  );

  return (
    <div
      className={cls(
        'page song-page',
        mini && 'is-mini',
        landscape && 'is-landscape',
        landscape && padMode === 'hidden' && !selection && 'pad-closed',
        focus && 'is-focus',
      )}
    >
      <header className="app-header">
        <button className="icon-btn" onClick={() => navigate({ name: 'list' })} aria-label="曲一覧へ">
          ←
        </button>
        <button className="header-title" onClick={() => setInfoOpen(true)}>
          <span className="header-title-main">{songDisplayTitle(song)}</span>
          <span className="header-title-sub">
            <span className={`save-${saveState}`}>{SAVE_LABEL[saveState]}</span>・{song.timeSig}・BPM {song.bpm}
            {hasTempoChanges(song) ? '〜（変化あり）' : ''}
          </span>
        </button>
        {!focus && (
          <>
            <button
              className="flow-toggle"
              onClick={() => updateSettings({ tabFlow: horizontal ? 'wrap' : 'horizontal' })}
              aria-label={horizontal ? 'TAB譜を折り返して縦にスクロールする' : 'TAB譜を1行にして横に流す'}
            >
              {horizontal ? '⇅ 縦に並べる' : '⇆ 横に流す'}
            </button>
            <button className="icon-btn" onClick={() => setSongMenu(true)} aria-label="曲のメニュー">
              ⋯
            </button>
          </>
        )}
      </header>

      {/* 動画は常に同じ位置（最初の子）に置く。レイアウトを切り替えてもプレーヤーを作り直さないため */}
      <div className={cls('top-block', (mini || landscape) && 'is-mini')}>
        {song.youtube && <VideoPanel videoId={song.youtube.videoId} url={song.youtube.url} />}
        <TransportBar mini={mini || landscape} focus={focus} />
        {landscape && loopOpen && !focus && <LoopBar measureCount={song.measures.length} />}
      </div>
      {!landscape && loopOpen && !focus && <LoopBar measureCount={song.measures.length} />}

      <main
        className={cls('tab-scroll', horizontal && 'is-horizontal')}
        onTouchStart={follow.onTouchStart}
        onWheel={follow.onWheel}
      >
        <TabView
          onMeasureMenu={setMenuMi}
          horizontal={horizontal}
          dense={dense}
          trailing={horizontal && !focus ? addBar : undefined}
        />
        {!horizontal && !focus && addBar}
      </main>

      {selection ? (
        <div className="selection-bar noselect">
          <p>
            <b>
              {selStart + 1}〜{selEnd + 1}小節
            </b>
            を選択中（小節をタップで範囲を変更）
          </p>
          <div className="selection-actions">
            <button className="pad-btn" onClick={() => (copyMeasures(selStart, selEnd), clearSelection())}>
              コピー
            </button>
            <button className="pad-btn" onClick={() => (duplicateMeasureRange(selStart, selEnd), clearSelection())}>
              複製
            </button>
            <button
              className="pad-btn"
              onClick={() => {
                setLoopRange(selStart, selEnd, true);
                clearSelection();
                showToast(`${selStart + 1}〜${selEnd + 1}小節をA–Bリピートにしました`);
              }}
            >
              A–B
            </button>
            <button
              className="pad-btn danger-text"
              onClick={() =>
                window.confirm(`${selStart + 1}〜${selEnd + 1}小節を削除しますか？（元に戻すで取り消せます）`) &&
                deleteMeasureRange(selStart, selEnd)
              }
            >
              削除
            </button>
            <button className="pad-btn primary-btn" onClick={clearSelection}>
              完了
            </button>
          </div>
        </div>
      ) : padMode === 'fret' ? (
        <FretPad compact={compactPad} />
      ) : padMode === 'chord' ? (
        <ChordPad compact={compactPad} />
      ) : padMode === 'sync' && song.youtube ? (
        <SyncPanel compact={compactPad} />
      ) : focus ? null : (
        <div className="pad pad-collapsed">
          <button className="btn block" onClick={() => setPadMode('fret')}>
            入力パッドを開く
          </button>
        </div>
      )}

      <MeasureMenu mi={menuMi} onClose={() => setMenuMi(null)} />
      <SongInfoSheet open={infoOpen} onClose={() => setInfoOpen(false)} song={song} />
      <Sheet open={songMenu} title={songDisplayTitle(song)} onClose={() => setSongMenu(false)}>
        <div className="menu-list">
          <button
            onClick={() => {
              setSongMenu(false);
              setInfoOpen(true);
            }}
          >
            曲の情報（曲名・BPM・拍子・YouTube）
          </button>
          <button onClick={() => void exportSongs([song], false)}>この曲をJSONで書き出す</button>
          <button
            onClick={() => {
              setSongMenu(false);
              setSettingsOpen(true);
            }}
          >
            設定（フレット数・入力の順番）
          </button>
        </div>
      </Sheet>
      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { songDisplayTitle } from '../model/song';
import { hasTempoChanges } from '../model/tempo';
import { clampLoop, setLoopRange } from '../playback/loop';
import { usePlayhead } from '../playback/playhead';
import { stopPlayback, updatePlayingSong } from '../playback/player';
import { setTransportSource, useTransport } from '../playback/transport';
import { usePlayingNow } from '../playback/usePlayingNow';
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
import { LABEL_W } from './layout';
import { MeasureMenu } from './MeasureMenu';
import { navigate } from './router';
import { SettingsSheet } from './SettingsSheet';
import { SongInfoSheet } from './SongInfoSheet';
import { exportSongs } from './SongListPage';
import { TabView } from './TabView';
import { SyncPanel } from './SyncPanel';
import { LoopBar, TransportBar } from './TransportBar';
import { useMediaQuery } from './useMediaQuery';
import { VideoPanel } from './VideoPanel';

const SAVE_LABEL = { saved: '保存済み', pending: '編集中', saving: '保存中…', error: '保存失敗' } as const;

/**
 * 譜面のスクロール枠の中だけを動かして el を見せる（縦・横の両方）。
 * （scrollIntoView は iOS で画面全体まで動かすことがあるため使わない）
 * - nearest: はみ出している分だけ動かす
 * - center: 縦の中央に置く（折り返し表示の再生中）
 * - lead: 横の左から 30% の位置に置く（横に流す表示の再生中。先の小節が見えるように）
 */
function revealInTab(el: Element | null | undefined, mode: 'center' | 'nearest' | 'lead', smooth: boolean): void {
  if (!el) return;
  const sc = el.closest('.tab-scroll');
  if (!(sc instanceof HTMLElement)) return;
  const er = el.getBoundingClientRect();
  const sr = sc.getBoundingClientRect();
  let dy = 0;
  if (mode === 'center') dy = er.top + er.height / 2 - (sr.top + sr.height / 2);
  else if (er.top < sr.top) dy = er.top - sr.top - 8;
  else if (er.bottom > sr.bottom) dy = er.bottom - sr.bottom + 8;
  let dx = 0;
  if (sc.scrollWidth > sc.clientWidth + 1) {
    const leftEdge = sr.left + LABEL_W + 4; // 弦番号の列（左に固定）の分
    if (mode === 'lead') dx = er.left - (sr.left + sr.width * 0.3);
    else if (er.left < leftEdge) dx = er.left - leftEdge - 8;
    else if (er.right > sr.right) dx = Math.min(er.right - sr.right + 8, er.left - leftEdge - 8);
  }
  if (Math.abs(dy) > 2 || Math.abs(dx) > 2) {
    sc.scrollTo({ top: sc.scrollTop + dy, left: sc.scrollLeft + dx, behavior: smooth ? 'smooth' : 'auto' });
  }
}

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
  const moving = usePlayhead((s) => s.moving);
  const playMi = usePlayhead((s) => s.mi);
  const playTick = usePlayhead((s) => s.tick);
  const offsetMs = useSettings((s) => s.settings.displayOffsetMs);
  const loopOpen = useTransport((s) => s.loopOpen);
  const tabFlow = useSettings((s) => s.settings.tabFlow);
  const playingNow = usePlayingNow();
  /** 再生中は再生に要らないボタンを隠す（設定でオフにできる） */
  const focus = useSettings((s) => s.settings.playbackHideControls) && playingNow;
  /** 再生中・入力パッドを閉じているときは、TAB 譜を詰めて多くの小節を見せる（設定でオフにできる） */
  const dense = useSettings((s) => s.settings.playbackDense) && playingNow && padMode === 'hidden' && !selection;
  const narrow = useMediaQuery('(max-width: 599px)');
  /** スマホを横向きにしている（高さが低い横長の画面） */
  const landscape = useMediaQuery('(orientation: landscape) and (max-height: 520px)');
  /** TAB 譜を1行で横に流すか（自動のときは横向きのときだけ） */
  const horizontal = tabFlow === 'horizontal' || (tabFlow === 'auto' && landscape);
  /**
   * 再生しながら入力する画面（スマホ縦・動画あり・入力パッドを開いている）:
   * 動画を 200×200（YouTube の最小サイズ）にして右に操作を並べ、譜面の見える高さを確保する
   */
  const mini = !landscape && narrow && !!song?.youtube && (padMode !== 'hidden' || selection !== null);
  /** 横向き: 左に動画と操作、真ん中に TAB（横に流す）、右に入力パッド */
  const compactPad = mini || landscape;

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

  // カーソル（コード入力中はコード位置）が画面外に出たらスクロールして見せる
  const lastEdit = useRef(0);
  useEffect(() => {
    lastEdit.current = Date.now();
    // 入力中は譜面をアニメーションさせない（動いている最中のタップが別のマスに当たるため）。
    // マス1つではなく、その小節（行）がまるごと見えるように一度で動かす
    const target = document.querySelector(padMode === 'chord' ? '.chord-slot-cursor' : '[data-cursor="1"]');
    revealInTab(target?.closest('.seg') ?? target, 'nearest', false);
  }, [cursor, chordTarget, padMode]);

  // 再生中に編集したら、その内容ですぐ鳴らす
  useEffect(() => {
    if (song) updatePlayingSong(song);
  }, [song]);

  // 再生中は今の小節を画面の中央付近に保つ。
  // 手で譜面を動かした直後（2.5秒）と、入力した直後（4秒）は追いかけない（再生しながら入力できるように）
  const lastUserScroll = useRef(0);
  useEffect(() => {
    if (!moving || playMi < 0) return;
    const now = Date.now();
    if (now - lastUserScroll.current < 2500 || now - lastEdit.current < 4000) return;
    if (horizontal) {
      // 横に流す: 今の拍が左から 30% の位置に来るよう、拍ごとになめらかに送る
      revealInTab(document.querySelector('.play-beat') ?? document.querySelector(`.seg[data-mi="${playMi}"]`), 'lead', true);
      return;
    }
    const segs = [...document.querySelectorAll<HTMLElement>(`.seg[data-mi="${playMi}"]`)];
    const seg = segs.find((s) => Number(s.dataset.from) <= playTick && playTick < Number(s.dataset.to)) ?? segs[0];
    revealInTab(seg, 'center', true);
  }, [moving, playMi, playTick, horizontal]);

  // 再生を始めたら、直前の操作による「追いかけない時間」を解除する（すぐ流れ始めるように）
  useEffect(() => {
    if (moving) {
      lastEdit.current = 0;
      lastUserScroll.current = 0;
    }
  }, [moving]);

  // 表示（折り返し ⇔ 横に流す）を切り替えたら、カーソルか再生位置の小節を見せる
  useEffect(() => {
    const el =
      document.querySelector('.play-beat') ??
      document.querySelector('[data-cursor="1"]')?.closest('.seg') ??
      document.querySelector('.seg');
    revealInTab(el, horizontal ? 'lead' : 'nearest', false);
  }, [horizontal]);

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
        onTouchStart={() => (lastUserScroll.current = Date.now())}
        onWheel={() => (lastUserScroll.current = Date.now())}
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

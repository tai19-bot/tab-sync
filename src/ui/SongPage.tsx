import { useEffect, useState } from 'react';
import { songDisplayTitle } from '../model/song';
import { setLoopRange } from '../playback/loop';
import { showToast } from '../state/toast';
import {
  addMeasuresAtEnd,
  clearSelection,
  copyMeasures,
  deleteMeasureRange,
  duplicateMeasureRange,
  openSong,
  selectionRange,
  setPadMode,
  useEditor,
} from '../state/editor';
import { useLibrary } from '../state/library';
import { canEdit, useLive, useLiveSync, type SyncStatus } from '../share/live';
import { useShares } from '../share/shares';
import { useDeviceSync } from '../sync/deviceSync';
import { DeviceSyncSheet, SongSyncToggle, SyncHistorySheet } from './DeviceSyncSheet';
import { ChordPad } from './ChordPad';
import { cls, Sheet } from './common';
import { FretPad } from './FretPad';
import { MeasureMenu } from './MeasureMenu';
import { navigate } from './router';
import { SongScaffold } from './SongScaffold';
import { SettingsSheet } from './SettingsSheet';
import { SongInfoSheet } from './SongInfoSheet';
import { exportSongs } from './exportSongs';
import { SyncPanel } from './SyncPanel';
import { ShareSheet } from './ShareSheet';
import { useSongLayout } from './useSongLayout';
import { useSongPlayback } from './useSongPlayback';

const SAVE_LABEL = { saved: '保存済み', pending: '編集中', saving: '保存中…', error: '保存失敗' } as const;
/** 連動共有の曲は、保存の代わりに同期の状態を出す */
const LIVE_LABEL: Record<SyncStatus, string> = {
  synced: '同期済み',
  syncing: '同期中…',
  pending: '送信待ち',
  offline: 'オフライン',
  error: '未送信',
};

export function SongPage({ id }: { id: string }) {
  const stored = useLibrary((s) => s.songs[id]);
  const song = useEditor((s) => s.song);
  const padMode = useEditor((s) => s.padMode);
  const selection = useEditor((s) => s.selection);
  const saveState = useEditor((s) => s.saveState);
  const [menuMi, setMenuMi] = useState<number | null>(null);
  const [songMenu, setSongMenu] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const sharing = useShares((st) => !!st.bySong[id]);
  const link = useLive((st) => st.links[id]);
  const liveStatus = useLive((st) => st.status[id] ?? 'synced');
  const readOnly = useEditor((s) => s.readOnly);
  // 自分の端末どうしの同期（同期グループが見つからない間は、ふつうの保存の状態を出す）
  const synced = useDeviceSync((st) => !!st.group && st.conn !== 'gone' && !!st.songs[id]);
  const deviceStatus = useDeviceSync((st) => st.status[id] ?? 'synced');
  /** 端末どうしの同期のシート（song = この曲の「ほかの端末と同期」から開いた → 始めたらこの曲も同期する） */
  const [syncSheet, setSyncSheet] = useState<'song' | 'plain' | null>(null);
  const [syncHistoryOpen, setSyncHistoryOpen] = useState(false);
  const layout = useSongLayout(!!song?.youtube, padMode, selection);
  const { landscape, horizontal, compactPad, focus } = layout;

  // 画面を開いたときだけ読み込む（編集中に保存済みデータで上書きしないよう、id 以外には反応させない）。
  // 保存済みデータとエディタの曲が同一オブジェクトなら、前回の履歴・カーソルのまま再開する。
  useEffect(() => {
    const saved = useLibrary.getState().songs[id];
    if (saved && useEditor.getState().song !== saved) {
      // 閲覧のみの連動共有の曲は、見るだけで開く
      const l = useLive.getState().links[id];
      openSong(saved, { readOnly: !!l && !canEdit(l) });
    }
  }, [id]);

  useSongPlayback(song);
  useLiveSync(id);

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
    <SongScaffold
      song={song}
      layout={layout}
      className={landscape && padMode === 'hidden' && !selection && 'pad-closed'}
      backLabel="曲一覧へ"
      onTitleClick={() => !readOnly && setInfoOpen(true)}
      status={
        <>
          {link && saveState !== 'error' ? (
            <span className={`live-${liveStatus}`}>
              {readOnly ? '閲覧のみ・' : ''}
              {LIVE_LABEL[liveStatus]}
            </span>
          ) : synced && saveState !== 'error' ? (
            <span className={`live-${deviceStatus}`}>{LIVE_LABEL[deviceStatus]}</span>
          ) : (
            <span className={`save-${saveState}`}>{SAVE_LABEL[saveState]}</span>
          )}
          ・
        </>
      }
      headerExtra={
        <button className="icon-btn" onClick={() => setSongMenu(true)} aria-label="曲のメニュー">
          ⋯
        </button>
      }
      onMeasureMenu={readOnly ? undefined : setMenuMi}
      tabFooter={!focus && !readOnly ? addBar : undefined}
    >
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
      ) : focus || (readOnly && landscape) ? null : readOnly ? (
        <div className="shared-bar">
          <p>閲覧のみで共有されている曲です。オーナーが直すと自動で反映されます。</p>
        </div>
      ) : (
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
          {!readOnly && (
            <button
              onClick={() => {
                setSongMenu(false);
                setInfoOpen(true);
              }}
            >
              曲の情報（曲名・BPM・拍子・YouTube）
            </button>
          )}
          <button
            onClick={() => {
              setSongMenu(false);
              setShareOpen(true);
            }}
          >
            {link
              ? link.role === 'owner'
                ? '共有（連動共有中）'
                : '共有（共有された曲）'
              : sharing
                ? '共有（固定リンクあり）'
                : '共有する'}
          </button>
          {!readOnly && (
            <SongSyncToggle
              song={song}
              onNeedSetup={() => {
                setSongMenu(false);
                setSyncSheet('song');
              }}
            />
          )}
          {!readOnly && synced && (
            <button
              onClick={() => {
                setSongMenu(false);
                setSyncHistoryOpen(true);
              }}
            >
              以前の版に戻す（同期）
            </button>
          )}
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
      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onOpenSync={() => {
          setSettingsOpen(false);
          setSyncSheet('plain');
        }}
      />
      <SyncHistorySheet open={syncHistoryOpen} song={song} onClose={() => setSyncHistoryOpen(false)} />
      <DeviceSyncSheet open={syncSheet !== null} song={syncSheet === 'song' ? song : undefined} onClose={() => setSyncSheet(null)} />
      <ShareSheet open={shareOpen} onClose={() => setShareOpen(false)} song={song} />
    </SongScaffold>
  );
}

import { useRef, useState } from 'react';
import { duplicateSong, songDisplayTitle } from '../model/song';
import type { Song } from '../model/types';
import { parseBackupText, reassignSongId } from '../model/validate';
import { addSong, addSongs, removeSong, sortedSongs, useLibrary } from '../state/library';
import { mergePalette, updateSettings, useSettings } from '../state/settings';
import { showToast } from '../state/toast';
import { backupFileName, deliverJson, makeBackup } from '../storage/backup';
import { Sheet, formatDate } from './common';
import { InstallHint } from './InstallGuide';
import { SettingsSheet } from './SettingsSheet';
import { navigate } from './router';
import { SongInfoSheet } from './SongInfoSheet';

const BACKUP_REMIND_DAYS = 7;
const DAY = 86_400_000;

export async function exportSongs(songs: Song[], all: boolean): Promise<void> {
  const palette = all ? useSettings.getState().palette : undefined;
  const result = await deliverJson(backupFileName(songs, all), makeBackup(songs, palette));
  if (result === 'cancelled') return;
  if (all) updateSettings({ lastBackupAt: Date.now() });
  showToast(result === 'shared' ? '書き出しました' : 'ダウンロードしました');
}

export function SongListPage() {
  const songsMap = useLibrary((s) => s.songs);
  const lastBackupAt = useSettings((s) => s.settings.lastBackupAt);
  const songs = sortedSongs(songsMap);
  const [creating, setCreating] = useState(false);
  const [menuSong, setMenuSong] = useState<Song | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const daysSinceBackup = lastBackupAt ? Math.floor((Date.now() - lastBackupAt) / DAY) : null;
  const remind = songs.length > 0 && (daysSinceBackup === null || daysSinceBackup >= BACKUP_REMIND_DAYS);

  const onImportFile = async (file: File) => {
    let parsed;
    try {
      parsed = parseBackupText(await file.text());
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 6000);
      return;
    }
    const existing = useLibrary.getState().songs;
    const dupCount = parsed.songs.filter((s) => existing[s.id]).length;
    let incoming = parsed.songs;
    if (dupCount > 0) {
      const overwrite = window.confirm(
        `同じ曲が ${dupCount} 曲すでにあります。\n\n［OK］ファイルの内容で上書きする\n［キャンセル］別の曲として追加する`,
      );
      if (!overwrite) incoming = incoming.map((s) => (existing[s.id] ? reassignSongId(s) : s));
    }
    try {
      await addSongs(incoming);
    } catch (e) {
      showToast(`読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`, 6000);
      return;
    }
    const added = mergePalette(parsed.palette);
    showToast(`${incoming.length}曲を読み込みました${added ? `（パレット ${added} 件追加）` : ''}`);
  };

  return (
    <div className="page">
      <header className="app-header">
        <h1 className="app-title">TAB Sync</h1>
        <button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="設定">
          ⚙
        </button>
      </header>

      <main className="list-scroll">
        <InstallHint />
        {remind && (
          <div className="notice">
            <span>
              {daysSinceBackup === null
                ? 'まだバックアップがありません。'
                : `最後のバックアップから ${daysSinceBackup} 日たっています。`}
              端末の故障などに備えて書き出しておきましょう。
            </span>
            <button className="btn small" onClick={() => void exportSongs(songs, true)}>
              書き出す
            </button>
          </div>
        )}

        {songs.length === 0 ? (
          <div className="empty">
            <p>まだ曲がありません。</p>
            <p>右下の「＋ 新しい曲」から作成するか、
              <br />
              設定（⚙）からバックアップを読み込んでください。
            </p>
          </div>
        ) : (
          songs.map((s) => (
            <div key={s.id} className="song-card">
              <button className="song-card-main" onClick={() => navigate({ name: 'song', id: s.id })}>
                <div className="song-title">{songDisplayTitle(s)}</div>
                <div className="song-meta">
                  {s.artist && <span>{s.artist}・</span>}
                  {s.measures.length}小節・{s.timeSig}・BPM {s.bpm}
                  {s.youtube ? '・▶' : ''}
                </div>
                <div className="song-meta">更新 {formatDate(s.updatedAt)}</div>
              </button>
              <button className="icon-btn" onClick={() => setMenuSong(s)} aria-label={`${songDisplayTitle(s)}のメニュー`}>
                ⋯
              </button>
            </div>
          ))
        )}
      </main>

      <button className="fab" onClick={() => setCreating(true)}>
        ＋ 新しい曲
      </button>

      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json,text/plain"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void onImportFile(f);
        }}
      />

      <SongInfoSheet open={creating} onClose={() => setCreating(false)} />

      <Sheet open={menuSong !== null} title={menuSong ? songDisplayTitle(menuSong) : ''} onClose={() => setMenuSong(null)}>
        {menuSong && (
          <div className="menu-list">
            <button onClick={() => navigate({ name: 'song', id: menuSong.id })}>開く</button>
            <button
              onClick={async () => {
                await addSong(duplicateSong(menuSong));
                setMenuSong(null);
                showToast('複製しました');
              }}
            >
              複製
            </button>
            <button onClick={() => void exportSongs([menuSong], false)}>この曲をJSONで書き出す</button>
            <button
              className="danger"
              onClick={async () => {
                if (!window.confirm(`「${songDisplayTitle(menuSong)}」を削除しますか？\nこの操作は元に戻せません。`)) return;
                await removeSong(menuSong.id);
                setMenuSong(null);
                showToast('削除しました');
              }}
            >
              削除
            </button>
          </div>
        )}
      </Sheet>

      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onExportAll={() => void exportSongs(songs, true)}
        onImport={() => fileRef.current?.click()}
      />
    </div>
  );
}


/**
 * JSON の書き出し。
 * iPhone では共有シート（navigator.share）から「ファイルに保存」できるようにし、
 * 使えない環境（HTTP など）ではダウンロードにフォールバックする。
 *
 * 注意: navigator.share はタップ直後にしか呼べないため、この関数は
 * 「メモリ上のデータから同期的に JSON を作ってすぐ呼ぶ」こと（途中で IndexedDB を待たない）。
 */
import { songDisplayTitle } from '../model/song';
import type { PaletteShape, Song } from '../model/types';

export interface BackupFile {
  app: 'tab-sync';
  format: 1;
  exportedAt: string;
  songs: Song[];
  palette?: PaletteShape[];
}

export function makeBackup(songs: Song[], palette?: PaletteShape[]): BackupFile {
  return { app: 'tab-sync', format: 1, exportedAt: new Date().toISOString(), songs, ...(palette ? { palette } : {}) };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function backupFileName(songs: Song[], all: boolean): string {
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  if (!all && songs.length === 1) {
    const safe = songDisplayTitle(songs[0]).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    return `${safe}-${stamp}.tabsync.json`;
  }
  return `tab-sync-backup-${stamp}.json`;
}

export type DeliverResult = 'shared' | 'downloaded' | 'cancelled';

export async function deliverJson(filename: string, data: unknown): Promise<DeliverResult> {
  const json = JSON.stringify(data);
  const candidates = [
    new File([json], filename, { type: 'application/json' }),
    new File([json], filename, { type: 'text/plain' }),
  ];
  for (const file of candidates) {
    if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
        break; // 共有できなかった → ダウンロードへ
      }
    }
  }
  const url = URL.createObjectURL(candidates[0]);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return 'downloaded';
}

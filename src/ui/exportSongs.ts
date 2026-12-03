import type { Song } from '../model/types';
import { updateSettings, useSettings } from '../state/settings';
import { showToast } from '../state/toast';
import { backupFileName, deliverJson, makeBackup } from '../storage/backup';

/** 曲を JSON で書き出す（all = 全曲のバックアップ。パレットも含め、最後に書き出した日時を記録する） */
export async function exportSongs(songs: Song[], all: boolean): Promise<void> {
  const palette = all ? useSettings.getState().palette : undefined;
  const result = await deliverJson(backupFileName(songs, all), makeBackup(songs, palette));
  if (result === 'cancelled') return;
  if (all) updateSettings({ lastBackupAt: Date.now() });
  showToast(result === 'shared' ? '書き出しました' : 'ダウンロードしました');
}

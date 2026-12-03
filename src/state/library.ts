/** 曲一覧（メモリ上に全曲を保持。JSON 書き出しをタップ直後に同期的に行うため） */
import { create } from 'zustand';
import type { Song } from '../model/types';
import { migrateLegacyTempo } from '../model/validate';
import { deleteSong, getAllSongs, putSong, putSongs } from '../storage/db';

interface LibraryState {
  loaded: boolean;
  loadError: string | null;
  songs: Record<string, Song>;
}

export const useLibrary = create<LibraryState>(() => ({ loaded: false, loadError: null, songs: {} }));

export async function loadLibrary(): Promise<void> {
  try {
    // 古い形式で保存された曲も、読み込み時に今の形式へ直す（保存は次に編集したとき）
    const all = (await getAllSongs()).map(migrateLegacyTempo);
    useLibrary.setState({ loaded: true, loadError: null, songs: Object.fromEntries(all.map((s) => [s.id, s])) });
  } catch (e) {
    useLibrary.setState({
      loaded: true,
      loadError: `端末内の保存領域を開けませんでした（${e instanceof Error ? e.message : String(e)}）`,
    });
  }
}

/** 保存済みの曲をメモリ上の一覧に反映する */
export function upsertInMemory(song: Song): void {
  useLibrary.setState((s) => ({ songs: { ...s.songs, [song.id]: song } }));
}

export async function addSong(song: Song): Promise<void> {
  await putSong(song);
  upsertInMemory(song);
}

export async function addSongs(songs: Song[]): Promise<void> {
  await putSongs(songs);
  useLibrary.setState((s) => {
    const next = { ...s.songs };
    for (const song of songs) next[song.id] = song;
    return { songs: next };
  });
}

export async function removeSong(id: string): Promise<void> {
  await deleteSong(id);
  useLibrary.setState((s) => {
    const next = { ...s.songs };
    delete next[id];
    return { songs: next };
  });
}

export function sortedSongs(songs: Record<string, Song>): Song[] {
  return Object.values(songs).sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * IndexedDB（端末内の保存領域）。
 * - songs: 曲データ（1曲 = 1レコード）
 * - kv: 設定・パレット・クリップボードなど
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Song } from '../model/types';

interface TabSyncDB extends DBSchema {
  songs: { key: string; value: Song; indexes: { updatedAt: number } };
  kv: { key: string; value: unknown };
}

const DB_NAME = 'tab-sync';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<TabSyncDB>> | null = null;

function db(): Promise<IDBPDatabase<TabSyncDB>> {
  dbPromise ??= openDB<TabSyncDB>(DB_NAME, DB_VERSION, {
    upgrade(d) {
      const songs = d.createObjectStore('songs', { keyPath: 'id' });
      songs.createIndex('updatedAt', 'updatedAt');
      d.createObjectStore('kv');
    },
  });
  return dbPromise;
}

export async function getAllSongs(): Promise<Song[]> {
  return (await db()).getAll('songs');
}

export async function getSong(id: string): Promise<Song | undefined> {
  return (await db()).get('songs', id);
}

export async function putSong(song: Song): Promise<void> {
  await (await db()).put('songs', song);
}

export async function putSongs(songs: Song[]): Promise<void> {
  const tx = (await db()).transaction('songs', 'readwrite');
  await Promise.all([...songs.map((s) => tx.store.put(s)), tx.done]);
}

export async function deleteSong(id: string): Promise<void> {
  await (await db()).delete('songs', id);
}

export async function getKV<T>(key: string): Promise<T | undefined> {
  return (await db()).get('kv', key) as Promise<T | undefined>;
}

export async function setKV<T>(key: string, value: T): Promise<void> {
  await (await db()).put('kv', value, key);
}

/** ブラウザに「この保存データを勝手に消さないで」と依頼する（HTTPS でのみ有効） */
export async function requestPersistentStorage(): Promise<boolean | undefined> {
  try {
    if (!navigator.storage?.persist) return undefined;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return undefined;
  }
}

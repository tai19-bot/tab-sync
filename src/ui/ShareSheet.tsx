import { useState } from 'react';
import { songDisplayTitle } from '../model/song';
import type { Song } from '../model/types';
import { shareSong, stopSharing, useShares } from '../share/shares';
import { showToast } from '../state/toast';
import { formatDate, Sheet } from './common';

type Busy = 'create' | 'update' | 'stop' | null;

/**
 * 曲をリンクで共有する（作る・送る・内容を反映する・やめる）。
 * 共有した曲だけがサーバーに置かれる。リンクを知っている人は誰でも見られる（編集はできない）。
 */
export function ShareSheet({ open, onClose, song }: { open: boolean; onClose: () => void; song: Song }) {
  const rec = useShares((s) => s.bySong[song.id]);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const stale = !!rec && song.updatedAt > rec.songUpdatedAt;
  const title = songDisplayTitle(song);

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<unknown>, done: string) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      showToast(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const send = async (url: string) => {
    if (navigator.share) {
      try {
        await navigator.share({ title, text: `「${title}」のTAB譜`, url });
      } catch {
        /* キャンセル */
      }
      return;
    }
    await copy(url);
  };

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      showToast('リンクをコピーしました');
    } catch {
      showToast('コピーできませんでした。リンクを長押ししてコピーしてください', 4000);
    }
  };

  return (
    <Sheet open={open} title="リンクで共有" onClose={onClose}>
      <div className="share-sheet">
        {!rec ? (
          <>
            <p>この曲を見られるリンクを作ります。</p>
            <ul className="share-points">
              <li>受け取った人は、アプリを入れていなくても TAB 譜と動画の同期再生を見られます（編集はできません）。</li>
              <li>アプリを入れている人は「自分のアプリに追加」で自分の曲にして編集できます。あなたの曲には影響しません。</li>
              <li>リンクを知っている人は誰でも見られます。共有はいつでもやめられます。</li>
            </ul>
            <button
              className="btn primary block"
              disabled={busy !== null}
              onClick={() => void run('create', () => shareSong(song), '共有リンクを作りました')}
            >
              {busy === 'create' ? '作成中…' : '共有リンクを作る'}
            </button>
          </>
        ) : (
          <>
            <input
              className="share-url"
              type="text"
              readOnly
              value={rec.url}
              aria-label="共有リンク"
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="btn-row">
              <button className="btn primary" onClick={() => void send(rec.url)}>
                送る
              </button>
              <button className="btn" onClick={() => void copy(rec.url)}>
                コピー
              </button>
            </div>
            {stale ? (
              <div className="notice">
                <span>共有したあとの編集は、まだリンク先に反映されていません。</span>
                <button
                  className="btn small primary"
                  disabled={busy !== null}
                  onClick={() => void run('update', () => shareSong(song), 'リンク先を最新の内容にしました')}
                >
                  {busy === 'update' ? '反映中…' : '反映する'}
                </button>
              </div>
            ) : (
              <p className="field-hint">リンク先は最新の内容です（{formatDate(rec.sharedAt)} に反映）。</p>
            )}
            <button
              className="btn block danger-text share-stop"
              disabled={busy !== null}
              onClick={() => {
                if (!window.confirm('共有をやめますか？\nこのリンクを開いても見られなくなります（追加済みの人の曲は消えません）。')) return;
                void run('stop', () => stopSharing(song.id), '共有をやめました');
              }}
            >
              {busy === 'stop' ? '停止中…' : '共有をやめる'}
            </button>
          </>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

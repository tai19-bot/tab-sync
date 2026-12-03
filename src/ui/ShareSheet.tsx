import { useState } from 'react';
import { songDisplayTitle } from '../model/song';
import type { Song } from '../model/types';
import type { Access, HistoryItem } from '../share/api';
import {
  changeAccess,
  leaveLive,
  listHistory,
  restoreVersion,
  startLive,
  stopLive,
  useLive,
  type LiveLink,
  type SyncStatus,
} from '../share/live';
import { createSnapshot, stopSnapshot, useShares } from '../share/shares';
import { showToast } from '../state/toast';
import { formatDate, Segmented, Sheet } from './common';

const ACCESS_OPTIONS = [
  { value: 'view', label: '閲覧のみ' },
  { value: 'edit', label: '編集もできる' },
] as const;

const STATUS_TEXT: Record<SyncStatus, string> = {
  synced: '最新の内容がそろっています',
  syncing: '同期中…',
  pending: 'まだ送っていない変更があります（自動で送ります）',
  offline: 'オフラインです。電波が戻ったら自動で送ります',
  error: 'サーバーにつながりません。しばらくしてから自動でやり直します',
};

async function sendLink(title: string, url: string): Promise<void> {
  if (navigator.share) {
    try {
      await navigator.share({ title, text: `「${title}」のTAB譜`, url });
    } catch {
      /* キャンセル */
    }
    return;
  }
  await copyLink(url);
}

async function copyLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    showToast('リンクをコピーしました');
  } catch {
    showToast('コピーできませんでした。リンクを長押ししてコピーしてください', 4000);
  }
}

function LinkBox({ url, title }: { url: string; title: string }) {
  return (
    <>
      <input
        className="share-url"
        type="text"
        readOnly
        value={url}
        aria-label="共有リンク"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="btn-row">
        <button className="btn primary" onClick={() => void sendLink(title, url)}>
          送る
        </button>
        <button className="btn" onClick={() => void copyLink(url)}>
          コピー
        </button>
      </div>
    </>
  );
}

/**
 * 曲の共有。
 * - 連動して共有: オーナーが直すと相手の曲も変わる。リンクを知っている人の権限（閲覧のみ／編集もできる）を選べる
 * - 固定して共有（完成版）: 作った時点の内容で固定。あとで直しても、リンク先・相手の曲は変わらない
 */
export function ShareSheet({ open, onClose, song }: { open: boolean; onClose: () => void; song: Song }) {
  const link = useLive((s) => s.links[song.id]);
  const status = useLive((s) => s.status[song.id] ?? 'synced');
  const snapshots = useShares((s) => s.bySong[song.id]) ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newAccess, setNewAccess] = useState<Access>('view');
  const [history, setHistory] = useState<HistoryItem[] | null>(null);
  const title = songDisplayTitle(song);

  const run = async (kind: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      if (done) showToast(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const close = () => {
    setHistory(null);
    setError(null);
    onClose();
  };

  return (
    <Sheet open={open} title="共有" onClose={close}>
      <div className="share-sheet">
        {link?.role === 'member' ? (
          <MemberSection songId={song.id} link={link} status={status} />
        ) : (
          <section className="share-section">
            <h3>連動して共有</h3>
            <p className="field-hint">あなたが直すと、相手の曲にも自動で反映されます（数秒〜十数秒）。</p>
            {!link ? (
              <>
                <div className="field">
                  <label>リンクを知っている人</label>
                  <Segmented value={newAccess} options={ACCESS_OPTIONS} onChange={setNewAccess} />
                </div>
                <button
                  className="btn primary block"
                  disabled={busy !== null}
                  onClick={() => void run('live', () => startLive(song, newAccess), '連動リンクを作りました')}
                >
                  {busy === 'live' ? '作成中…' : '連動リンクを作る'}
                </button>
              </>
            ) : (
              <>
                <LinkBox url={link.url} title={title} />
                <div className="field">
                  <label>リンクを知っている人</label>
                  <Segmented
                    value={link.access}
                    options={ACCESS_OPTIONS}
                    onChange={(a) =>
                      a !== link.access &&
                      void run('access', () => changeAccess(song.id, a), a === 'edit' ? '編集もできるようにしました' : '閲覧のみにしました')
                    }
                  />
                  <p className="field-hint">
                    {link.access === 'edit'
                      ? '受け取った人も編集でき、その変更はあなたの曲にも反映されます。'
                      : '受け取った人は見るだけです。あなたが直すと反映されます。'}
                  </p>
                </div>
                <p className="share-status">{STATUS_TEXT[status]}</p>
                {history === null ? (
                  <button
                    className="btn block"
                    disabled={busy !== null}
                    onClick={() => void run('history', async () => setHistory(await listHistory(song.id)))}
                  >
                    {busy === 'history' ? '読み込み中…' : '以前の版に戻す'}
                  </button>
                ) : (
                  <div className="history-list">
                    <p className="field-hint">戻すと、今の内容も「以前の版」に残ります。</p>
                    {history.length === 0 && <p className="field-hint">まだ以前の版はありません。</p>}
                    {history.map((h) => (
                      <button
                        key={h.version}
                        className="history-item"
                        disabled={busy !== null}
                        onClick={() => {
                          if (!window.confirm(`${formatDate(h.savedAt)} の版に戻しますか？`)) return;
                          void run('restore', () => restoreVersion(song.id, h.version), '以前の版に戻しました').then(() =>
                            setHistory(null),
                          );
                        }}
                      >
                        <span>{formatDate(h.savedAt)}</span>
                        <small>{h.by === 'owner' ? 'あなた' : '編集者'}が保存</small>
                      </button>
                    ))}
                    <button className="btn small" onClick={() => setHistory(null)}>
                      閉じる
                    </button>
                  </div>
                )}
                <button
                  className="btn block share-stop"
                  disabled={busy !== null}
                  onClick={() => {
                    if (!window.confirm('連動共有をやめますか？\nリンクは使えなくなります。相手の端末の曲は消えず、連動しない曲として残ります。')) return;
                    void run('stop-live', () => stopLive(song.id), '連動共有をやめました');
                  }}
                >
                  {busy === 'stop-live' ? '停止中…' : '連動共有をやめる'}
                </button>
              </>
            )}
          </section>
        )}

        <section className="share-section">
          <h3>固定して共有（完成版）</h3>
          <p className="field-hint">今の内容で固定したリンクです。あとで直しても、リンク先や相手の曲は変わりません。</p>
          {snapshots.map((r) => (
            <div key={r.id} className="snapshot-row">
              <span className="snapshot-date">{formatDate(r.createdAt)} の内容</span>
              <div className="snapshot-actions">
                <button className="btn small" onClick={() => void sendLink(title, r.url)}>
                  送る
                </button>
                <button className="btn small" onClick={() => void copyLink(r.url)}>
                  コピー
                </button>
                <button
                  className="btn small share-stop"
                  disabled={busy !== null}
                  onClick={() => {
                    if (!window.confirm('この固定リンクを止めますか？\nリンクを開いても見られなくなります（追加済みの人の曲は消えません）。')) return;
                    void run(`stop-${r.id}`, () => stopSnapshot(song.id, r.id), '固定リンクを止めました');
                  }}
                >
                  止める
                </button>
              </div>
            </div>
          ))}
          <button
            className={snapshots.length ? 'btn block' : 'btn primary block'}
            disabled={busy !== null}
            onClick={() => void run('snapshot', () => createSnapshot(song), '固定リンクを作りました')}
          >
            {busy === 'snapshot' ? '作成中…' : '今の内容で固定リンクを作る'}
          </button>
        </section>

        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

function MemberSection({ songId, link, status }: { songId: string; link: LiveLink; status: SyncStatus }) {
  return (
    <section className="share-section">
      <h3>共有された曲（連動中）</h3>
      <p className="field-hint">
        {link.access === 'edit'
          ? 'あなたも編集できます。直した内容は、共有しているみんなの曲に反映されます。'
          : '閲覧のみです。オーナーが直すと自動で反映されます。'}
      </p>
      <p className="share-status">{STATUS_TEXT[status]}</p>
      <button
        className="btn block"
        onClick={() => {
          if (!window.confirm('連動をやめて、この端末だけの曲にしますか？\n今の内容のまま残り、自由に編集できます（共有元には影響しません）。もう一度連動するには、リンクから追加し直します。')) return;
          leaveLive(songId);
          showToast('連動をやめました。この曲はこの端末だけの曲です');
        }}
      >
        連動をやめて自分だけの曲にする
      </button>
    </section>
  );
}

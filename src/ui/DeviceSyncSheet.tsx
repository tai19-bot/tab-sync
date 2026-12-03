import { useEffect, useState } from 'react';
import { songDisplayTitle } from '../model/song';
import type { Song } from '../model/types';
import { showToast } from '../state/toast';
import { parseSyncLink, trashEntries, TRASH_DAYS } from '../sync/devicePlan';
import {
  disableSong,
  enableSong,
  GONE_MESSAGE,
  leaveGroup,
  listSyncHistory,
  restoreFromTrash,
  restoreSyncVersion,
  startGroup,
  syncDevices,
  syncLinkOf,
  useDeviceSync,
} from '../sync/deviceSync';
import { formatDate, Sheet } from './common';
import { openSyncLink } from './router';
import type { SyncHistoryItem } from '../share/protocol';

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast('同期リンクをコピーしました');
  } catch {
    showToast('コピーできませんでした。リンクを長押ししてコピーしてください', 4000);
  }
}

async function sendLink(url: string): Promise<void> {
  if (navigator.share) {
    try {
      await navigator.share({ title: 'TAB Sync の同期リンク', url });
    } catch {
      /* キャンセル */
    }
    return;
  }
  await copyText(url);
}

/**
 * 自分の端末どうしの同期（設定・曲のメニューから開く）。
 * - 始める前: 説明・「同期を始める」・ほかの端末の同期リンクを貼り付けてつなぐ
 * - 始めた後: つなぐリンク（送る・コピー）・状態・ごみ箱（戻す）・「この端末の同期をやめる」
 * song = 曲の「ほかの端末と同期」から開いたときの曲（始めたら、その曲も同期する）
 */
export function DeviceSyncSheet({ open, onClose, song }: { open: boolean; onClose: () => void; song?: Song }) {
  const group = useDeviceSync((s) => s.group);
  const conn = useDeviceSync((s) => s.conn);
  const count = useDeviceSync((s) => Object.keys(s.songs).length);
  const pendingOps = useDeviceSync((s) => Object.keys(s.ops).length);
  const lastCheckedAt = useDeviceSync((s) => s.lastCheckedAt);
  const entries = useDeviceSync((s) => s.entries);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkText, setLinkText] = useState('');
  const [showQr, setShowQr] = useState(false);

  // 開いたときに最新の状態（ごみ箱など）を読む
  useEffect(() => {
    if (open && group) void syncDevices();
  }, [open, group]);

  const run = async (kind: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      if (done) showToast(done, 3500);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const close = () => {
    setError(null);
    setLinkText('');
    setShowQr(false);
    onClose();
  };

  const parsed = parseSyncLink(linkText);
  const trash = trashEntries(entries);

  return (
    <Sheet open={open} title="端末どうしの同期" onClose={close}>
      <div className="share-sheet">
        {!group ? (
          <>
            <section className="share-section">
              <p className="field-hint">
                選んだ曲だけを、自分のほかの端末（スマホ・タブレット・パソコン）と同じ内容に保ちます。ログインは要りません。どの端末で直しても、ほかの端末に反映されます。
              </p>
              {song && (
                <p className="field-hint">
                  始めると「{songDisplayTitle(song)}」もほかの端末と同期します。ほかの曲は、曲のメニューの「ほかの端末と同期」で選べます。
                </p>
              )}
              <button
                className="btn primary block"
                disabled={busy !== null}
                onClick={() =>
                  void run(
                    'start',
                    async () => {
                      await startGroup();
                      if (song) await enableSong(song);
                    },
                    song ? '同期を始めました。この曲をほかの端末と同期します' : '同期を始めました。ほかの端末で同期リンクを開いてください',
                  )
                }
              >
                {busy === 'start' ? '準備中…' : '同期を始める'}
              </button>
            </section>
            <form
              className="share-section"
              onSubmit={(e) => {
                e.preventDefault();
                if (!parsed) return;
                close();
                openSyncLink(parsed.id, parsed.token);
              }}
            >
              <h3>ほかの端末で始めた同期につなぐ</h3>
              <p className="field-hint">ほかの端末の「同期リンク」を貼り付けてください。</p>
              <input
                className="share-url"
                type="url"
                inputMode="url"
                value={linkText}
                onChange={(e) => setLinkText(e.target.value)}
                placeholder="https://…/sync#…"
                aria-label="同期リンクを貼り付け"
                autoComplete="off"
              />
              {linkText.trim() !== '' && !parsed && <p className="field-error">同期リンクの形ではありません</p>}
              <button className="btn block" type="submit" disabled={!parsed || busy !== null}>
                つなぐ
              </button>
            </form>
          </>
        ) : (
          <>
            <section className="share-section">
              <h3>同期リンク</h3>
              <p className="sync-warning">
                このリンクを知っている人は、同期している曲を見たり直したりできます。パスワードと同じように扱い、自分の端末だけで開いてください。
              </p>
              <input
                className="share-url"
                type="text"
                readOnly
                value={syncLinkOf(group)}
                aria-label="同期リンク"
                onFocus={(e) => e.currentTarget.select()}
              />
              <div className="btn-row">
                <button className="btn primary" onClick={() => void sendLink(syncLinkOf(group))}>
                  送る
                </button>
                <button className="btn" onClick={() => void copyText(syncLinkOf(group))}>
                  コピー
                </button>
              </div>
              {showQr ? (
                <>
                  <SyncQr url={syncLinkOf(group)} />
                  <p className="field-hint">
                    ほかの端末のカメラでこのQRコードを読み取ってください。まわりの人に見られないところで使い、終わったら隠してください。
                  </p>
                  <button className="btn block" onClick={() => setShowQr(false)}>
                    QRコードを隠す
                  </button>
                </>
              ) : (
                <button className="btn block" onClick={() => setShowQr(true)}>
                  QRコードを表示
                </button>
              )}
              <p className="field-hint">ほかの端末でこのリンクを開き、「この端末をつなぐ」を押すとつながります。</p>
              <p className="share-status" role={conn === 'gone' ? 'alert' : undefined}>
                {conn === 'gone'
                  ? GONE_MESSAGE
                  : conn === 'offline'
                    ? 'オフラインです。電波が戻ったら自動で同期します。'
                    : conn === 'error'
                      ? 'サーバーにつながりません。しばらくしてから自動でやり直します。'
                      : `${count}曲を同期しています${lastCheckedAt ? `（最後に確認: ${formatDate(lastCheckedAt)}）` : ''}`}
                {pendingOps > 0 && conn !== 'gone' ? ` まだ送っていない操作が${pendingOps}件あります（自動で送ります）。` : ''}
              </p>
              <p className="field-hint">同期する曲は、曲のメニューの「ほかの端末と同期」で選べます。</p>
            </section>

            <section className="share-section">
              <h3>ごみ箱</h3>
              <p className="field-hint">
                同期している曲を削除すると、ここに{TRASH_DAYS}日間残ります。戻すと、すべての端末に戻ります。
              </p>
              {trash.length === 0 ? (
                <p className="field-hint">ごみ箱は空です。</p>
              ) : (
                trash.map((e) => (
                  <div key={e.songId} className="trash-row">
                    <div className="trash-info">
                      <span className="trash-title">{songDisplayTitle(e)}</span>
                      <small>{formatDate(e.deletedAt ?? e.updatedAt)} に削除</small>
                    </div>
                    <button
                      className="btn small"
                      disabled={busy !== null || conn === 'gone'}
                      onClick={() =>
                        void run('restore', () => restoreFromTrash(e), `「${songDisplayTitle(e)}」をごみ箱から戻しました`)
                      }
                    >
                      戻す
                    </button>
                  </div>
                ))
              )}
            </section>

            <section className="share-section">
              <button
                className="btn block share-stop"
                disabled={busy !== null}
                onClick={() => {
                  if (
                    !window.confirm(
                      'この端末の同期をやめますか？\nこの端末の曲はすべて残ります（ほかの端末の曲も消えません）。この端末で直しても、ほかの端末には反映されなくなります。\nもう一度つなぐには、同期リンクを開き直します。',
                    )
                  )
                    return;
                  void run('leave', async () => {
                    const restored = await leaveGroup();
                    showToast(
                      restored > 0
                        ? `この端末の同期をやめました。まだ送れていなかった削除は取り消し、${restored}曲をこの端末に戻しました`
                        : 'この端末の同期をやめました。曲はすべてこの端末に残っています',
                      5000,
                    );
                  });
                }}
              >
                {busy === 'leave' ? '処理中…' : 'この端末の同期をやめる'}
              </button>
            </section>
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

/**
 * 曲のメニューの「ほかの端末と同期」（オン・オフ）。
 * まだ同期を始めていなければ onNeedSetup（端末どうしの同期のシートを開く）
 */
export function SongSyncToggle({ song, onNeedSetup }: { song: Song; onNeedSetup: () => void }) {
  const group = useDeviceSync((s) => !!s.group);
  const gone = useDeviceSync((s) => s.conn === 'gone');
  const on = useDeviceSync((s) => !!s.group && !!s.songs[song.id]);
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    if (!group) {
      onNeedSetup();
      return;
    }
    if (gone) {
      showToast(GONE_MESSAGE, 6000);
      return;
    }
    const title = songDisplayTitle(song);
    if (on) {
      if (
        !window.confirm(
          `「${title}」の同期をやめますか？\nどの端末の曲も消えず、それぞれの端末だけの曲として残ります（ほかの端末で直しても反映されなくなります）。`,
        )
      )
        return;
    }
    setBusy(true);
    try {
      if (on) {
        await disableSong(song.id);
        showToast('同期をやめました。この曲はどの端末にも残ります', 3500);
      } else {
        await enableSong(song);
        showToast('ほかの端末と同期します', 3000);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 6000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      className="menu-switch"
      role="switch"
      aria-checked={on}
      aria-label="ほかの端末と同期"
      disabled={busy}
      onClick={() => void toggle()}
    >
      <span>ほかの端末と同期</span>
      <span className={on ? 'switch-pill is-on' : 'switch-pill'}>{busy ? '…' : on ? 'オン' : 'オフ'}</span>
    </button>
  );
}

/**
 * 同期している曲の「以前の版」（サーバーに、上書きされた版が新しい方から5つ残っている）。
 * 選んだ版に戻すと、今の内容も以前の版に残り、ほかの端末にも反映される
 */
export function SyncHistorySheet({ open, song, onClose }: { open: boolean; song: Song; onClose: () => void }) {
  const [items, setItems] = useState<SyncHistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setItems(null);
    setError(null);
    listSyncHistory(song.id)
      .then((r) => alive && setItems(r))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [open, song.id]);

  const restore = async (h: SyncHistoryItem) => {
    if (!window.confirm(`${formatDate(h.savedAt)} の版に戻しますか？
今の内容も「以前の版」に残るので、あとで戻せます。ほかの端末にも反映されます。`)) return;
    setBusy(true);
    try {
      await restoreSyncVersion(song.id, h.version);
      showToast('以前の版に戻しました', 3000);
      onClose();
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 6000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title="以前の版（同期）" onClose={onClose}>
      <div className="history-list">
        <p className="field-hint">ほかの端末とそろえた内容のうち、上書きされた版が新しい方から5つ残っています。</p>
        {error && (
          <p className="field-hint" role="alert">
            {error}
          </p>
        )}
        {!error && items === null && <p className="field-hint">読み込み中…</p>}
        {items?.length === 0 && <p className="field-hint">まだ以前の版はありません（直して同期すると残ります）。</p>}
        {items?.map((h) => (
          <button key={h.version} className="history-item" disabled={busy} onClick={() => void restore(h)}>
            {formatDate(h.savedAt)}
            <small>この版に戻す</small>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/**
 * 同期リンクの QR コード（ほかの端末のカメラで読み取る）。
 * QR を作るライブラリは、表示するときだけ読み込む（ふだんのアプリを重くしないため）
 */
function SyncQr({ url }: { url: string }) {
  const [qr, setQr] = useState<{ size: number; path: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    import('qrcode-generator')
      .then(({ default: qrcode }) => {
        const q = qrcode(0, 'M');
        q.addData(url);
        q.make();
        const n = q.getModuleCount();
        let path = '';
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
        if (alive) setQr({ size: n, path });
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [url]);

  if (failed) return <p className="field-error">QRコードを作れませんでした。リンクを「送る」かコピーしてください。</p>;
  if (!qr) return <p className="field-hint">QRコードを作っています…</p>;
  // まわりに4マスの余白（読み取りに必要）。背景は画面の色に関係なく白
  const m = 4;
  const v = qr.size + m * 2;
  return (
    <svg className="sync-qr" viewBox={`${-m} ${-m} ${v} ${v}`} role="img" aria-label="同期リンクのQRコード" shapeRendering="crispEdges">
      <rect x={-m} y={-m} width={v} height={v} fill="#fff" />
      <path d={qr.path} fill="#000" />
    </svg>
  );
}

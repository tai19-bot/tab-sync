import { useEffect, useState } from 'react';
import { parseSyncHash } from '../sync/devicePlan';
import { joinGroup, useDeviceSync } from '../sync/deviceSync';
import { showToast } from '../state/toast';
import { navigate } from './router';

/**
 * つなぐリンク（/sync#<id>.<token>）を開いた画面。
 * 押すまではつながない（「この端末をつなぐ」を押したときだけ、この端末を同期グループに入れる）。
 */
export function SyncJoinPage() {
  const [hash, setHash] = useState(location.hash);
  const link = parseSyncHash(hash);
  const group = useDeviceSync((s) => s.group);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 開いたままで別のリンクに変わったとき（# だけが変わる）も読み直す
  useEffect(() => {
    const onHash = () => {
      setHash(location.hash);
      setError(null);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const same = !!link && !!group && group.id === link.id && group.token === link.token;
  const other = !!link && !!group && !same;
  // 合言葉を含む URL を履歴に残さないよう、移るときは置き換える
  const toList = () => navigate({ name: 'list' }, { replace: true });

  const join = async () => {
    if (!link) return;
    if (
      other &&
      !window.confirm(
        'この端末は今、別の同期グループにつながっています。\nこのリンクの同期グループに切り替えますか？\nこの端末の曲はすべて残ります（今までの同期グループの曲も消えません）。',
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await joinGroup(link.id, link.token);
      const n = Object.keys(useDeviceSync.getState().songs).length;
      showToast(
        n > 0
          ? `この端末をつなぎました。${n}曲を同期しています`
          : 'この端末をつなぎました。同期する曲は、曲のメニューの「ほかの端末と同期」で選べます',
        5000,
      );
      toList();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <header className="app-header">
        <button className="icon-btn" onClick={toList} aria-label="曲一覧へ">
          ←
        </button>
        <h1 className="app-title">端末どうしの同期</h1>
      </header>
      <main className="list-scroll">
        <div className="share-sheet sync-join">
          {!link ? (
            <>
              <p role="alert">同期リンクの形ではありません。リンクを最後までコピーできているか確かめてください。</p>
              <button className="btn block" onClick={toList}>
                曲一覧へ
              </button>
            </>
          ) : same ? (
            <>
              <p>この端末は、すでにこの同期グループにつながっています。</p>
              <button className="btn primary block" onClick={toList}>
                曲一覧を開く
              </button>
            </>
          ) : (
            <>
              <p>
                この端末を同期グループにつなぎます。つなぐと、同期している曲がこの端末にも入り、どの端末で直しても同じ内容になります。
              </p>
              <p className="sync-warning">
                このリンクを知っている人は、同期している曲を見たり直したりできます。パスワードと同じように扱い、自分の端末だけで開いてください。
              </p>
              {other && (
                <p className="field-hint">
                  この端末は今、別の同期グループにつながっています。つなぐと切り替わります（この端末の曲は消えません）。
                </p>
              )}
              <button className="btn primary block" disabled={busy} onClick={() => void join()}>
                {busy ? 'つないでいます…' : 'この端末をつなぐ'}
              </button>
              {error && (
                <p className="field-error" role="alert">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { flushSave } from '../state/editor';
import { showToast } from '../state/toast';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Service Worker の登録と「新しいバージョンがあります」の案内。
 * - 1時間ごと、またアプリを開き直したときに更新を確認する
 * - 更新するときは、編集中の内容を先に保存してから入れ替える
 */
export function UpdatePrompt() {
  const [dismissed, setDismissed] = useState(false);
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => {
        if (navigator.onLine) void registration.update().catch(() => undefined);
      };
      setInterval(check, CHECK_INTERVAL_MS);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
    },
    onOfflineReady() {
      showToast('電波が無くても起動できるようになりました');
    },
    onRegisterError(e) {
      console.warn('Service Worker の登録に失敗しました', e);
    },
  });

  // 新しい更新が来たら、「あとで」を押していても再び出す
  useEffect(() => {
    if (needRefresh) setDismissed(false);
  }, [needRefresh]);

  if (!needRefresh || dismissed) return null;
  return (
    <div className="update-banner" role="status">
      <span>新しいバージョンがあります</span>
      <button
        className="btn small primary"
        onClick={async () => {
          await flushSave();
          await updateServiceWorker(true);
        }}
      >
        更新する
      </button>
      <button className="btn small" onClick={() => setDismissed(true)}>
        あとで
      </button>
    </div>
  );
}

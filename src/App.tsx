import { useEffect } from 'react';
import { loadLive, useLive } from './share/live';
import { loadShares } from './share/shares';
import { loadClipboard } from './state/editor';
import { loadLibrary, useLibrary } from './state/library';
import { loadSettings, useSettings } from './state/settings';
import { requestPersistentStorage } from './storage/db';
import { loadDeviceSync, useDeviceSync, useDeviceSyncRunner } from './sync/deviceSync';
import { Toast } from './ui/common';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { UpdatePrompt } from './ui/UpdatePrompt';
import { useRoute } from './ui/router';
import { SharedSongPage } from './ui/SharedSongPage';
import { SongListPage } from './ui/SongListPage';
import { SongPage } from './ui/SongPage';
import { SyncJoinPage } from './ui/SyncJoinPage';

export function App() {
  const route = useRoute();
  const libLoaded = useLibrary((s) => s.loaded);
  const loadError = useLibrary((s) => s.loadError);
  const settingsLoaded = useSettings((s) => s.loaded);
  const liveLoaded = useLive((s) => s.loaded);
  const syncLoaded = useDeviceSync((s) => s.loaded);

  // 自分の端末どうしの同期（同期グループに入っていれば、どの画面でも続ける）
  useDeviceSyncRunner();

  useEffect(() => {
    void loadLibrary();
    void loadSettings().catch(() => useSettings.setState({ loaded: true }));
    void loadClipboard();
    void loadShares();
    void loadLive();
    void loadDeviceSync();
    void requestPersistentStorage();
  }, []);

  let body;
  if ((route.name === 'shared' || route.name === 'live') && settingsLoaded && liveLoaded && (libLoaded || loadError)) {
    // 共有リンクは、端末内の保存領域が使えなくても見られるようにする（追加だけができない）
    body = <SharedSongPage key={route.name + route.id} kind={route.name === 'live' ? 'live' : 'snapshot'} shareId={route.id} />;
  } else if (loadError) {
    body = (
      <div className="splash">
        <p>{loadError}</p>
        <p>プライベートブラウズでは保存できません。通常のタブかホーム画面のアプリで開いてください。</p>
      </div>
    );
  } else if (!libLoaded || !settingsLoaded || !liveLoaded || !syncLoaded) {
    body = <div className="splash">読み込み中…</div>;
  } else if (route.name === 'sync') {
    body = <SyncJoinPage />;
  } else if (route.name === 'song') {
    body = <SongPage key={route.id} id={route.id} />;
  } else {
    body = <SongListPage />;
  }

  return (
    <>
      <ErrorBoundary>{body}</ErrorBoundary>
      <UpdatePrompt />
      <Toast />
    </>
  );
}

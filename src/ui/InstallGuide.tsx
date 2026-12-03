import { useEffect, useState } from 'react';
import { updateSettings, useSettings } from '../state/settings';
import {
  formatBytes,
  getStorageStatus,
  isIOS,
  isStandalone,
  type StorageStatus,
} from '../storage/deviceInfo';
import { requestPersistentStorage } from '../storage/db';
import { Sheet } from './common';

/** ホーム画面に追加する手順（iPhone / iPad の Safari） */
export function InstallSteps() {
  return (
    <ol className="install-steps">
      <li>
        Safari の画面下（または上）にある <b>共有ボタン</b>（四角から上向き矢印）を押す
      </li>
      <li>
        メニューを下へスクロールして <b>「ホーム画面に追加」</b> を押す
      </li>
      <li>
        右上の <b>「追加」</b> を押す
      </li>
      <li>
        以後は <b>ホーム画面の TAB Sync のアイコン</b> から開く
      </li>
    </ol>
  );
}

/**
 * 曲一覧に出す案内: iPhone / iPad の Safari で開いていて、まだホーム画面のアプリになっていないとき。
 * ホーム画面に追加していないサイトの保存データは、Safari が7日間使わないと消すことがあるため。
 */
export function InstallHint() {
  const dismissed = useSettings((s) => s.settings.installHintDismissed);
  const [open, setOpen] = useState(false);
  if (dismissed || !isIOS() || isStandalone()) return null;
  return (
    <>
      <div className="notice">
        <span>ホーム画面に追加して使うと、保存した曲が消えにくくなります。</span>
        <button className="btn small" onClick={() => setOpen(true)}>
          手順
        </button>
        <button className="btn small" onClick={() => updateSettings({ installHintDismissed: true })}>
          閉じる
        </button>
      </div>
      <Sheet open={open} title="ホーム画面に追加する" onClose={() => setOpen(false)}>
        <InstallSteps />
        <p className="field-hint">
          Safari で作った曲は、ホーム画面のアプリには自動では移りません（保存場所が別です）。
          移すときは、Safari で「⚙ → 全曲を書き出す」→ ホーム画面のアプリで「JSONを読み込む」を使ってください。
        </p>
      </Sheet>
    </>
  );
}

/** 設定画面: 保存の状態 */
export function StorageStatusField() {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const standalone = isStandalone();
  const ios = isIOS();

  useEffect(() => {
    void getStorageStatus().then(setStatus);
  }, []);

  return (
    <div className="field">
      <label>データの保存</label>
      <div className="status-list">
        <div>
          <span>開き方</span>
          <b>{standalone ? 'ホーム画面のアプリ' : 'ブラウザ（Safari など）'}</b>
        </div>
        <div>
          <span>消されにくい保存</span>
          <b>{status === null ? '確認中…' : status.persisted === undefined ? '不明' : status.persisted ? '有効' : '未許可'}</b>
        </div>
        <div>
          <span>使っている容量</span>
          <b>{status === null ? '確認中…' : formatBytes(status.usage)}</b>
        </div>
      </div>
      {status?.persisted === false && (
        <button
          className="btn block"
          style={{ marginTop: 8 }}
          onClick={async () => {
            await requestPersistentStorage();
            setStatus(await getStorageStatus());
          }}
        >
          消されにくい保存を許可する
        </button>
      )}
      {ios && !standalone && (
        <>
          <p className="field-hint">
            今はブラウザで開いています。ホーム画面に追加して使うと、7日間使わなくても曲が消されにくくなります。
          </p>
          <button className="btn block" onClick={() => setShowSteps(!showSteps)}>
            {showSteps ? '手順を閉じる' : 'ホーム画面に追加する手順'}
          </button>
          {showSteps && <InstallSteps />}
        </>
      )}
      <p className="field-hint">消されにくい保存でも、端末の故障や機種変更に備えて、ときどき「全曲を書き出す」をしてください。</p>
    </div>
  );
}

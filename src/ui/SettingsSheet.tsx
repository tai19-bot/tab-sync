import { MAX_FRET_OPTIONS, updateSettings, useSettings } from '../state/settings';
import { Segmented, Sheet, formatDate } from './common';
import { StorageStatusField } from './InstallGuide';
import { useDeviceSync } from '../sync/deviceSync';

interface Props {
  open: boolean;
  onClose: () => void;
  /** 曲一覧から開いたときだけ渡す（バックアップ操作） */
  onExportAll?: () => void;
  onImport?: () => void;
  /** 「端末どうしの同期」を開く */
  onOpenSync?: () => void;
}

export function SettingsSheet({ open, onClose, onExportAll, onImport, onOpenSync }: Props) {
  const settings = useSettings((s) => s.settings);
  const syncGroup = useDeviceSync((s) => !!s.group);
  const syncGone = useDeviceSync((s) => s.conn === 'gone');
  const syncCount = useDeviceSync((s) => Object.keys(s.songs).length);
  return (
    <Sheet open={open} title="設定" onClose={onClose}>
      <div className="field">
        <label>ギターのフレット数（入力パッドに出す数字の上限）</label>
        <Segmented
          value={settings.maxFret}
          options={MAX_FRET_OPTIONS.map((n) => ({ value: n, label: n }))}
          onChange={(v) => updateSettings({ maxFret: v })}
        />
        <p className="field-hint">アコースティックは19〜20、エレキは21〜24フレットが多いです。</p>
      </div>
      <div className="field">
        <label>TAB譜の並べ方</label>
        <Segmented
          value={settings.tabFlow}
          options={[
            { value: 'auto', label: '自動' },
            { value: 'wrap', label: '縦に並べる' },
            { value: 'horizontal', label: '横に流す' },
          ]}
          onChange={(v) => updateSettings({ tabFlow: v })}
        />
        <p className="field-hint">
          自動: スマホを横向きにしたときだけ、全小節を1行にして横に流します。曲の画面右上のボタンでも切り替えられます。
        </p>
      </div>
      <div className="field">
        <label>再生中の表示</label>
        <div className="toggle-list">
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={settings.playbackHideControls}
              onChange={(e) => updateSettings({ playbackHideControls: e.target.checked })}
            />
            <span>
              <b>再生に要らないボタンを隠す</b>
              <small>設定・メニュー・速度・同期・小節の追加などを、再生している間だけ隠します。</small>
            </span>
          </label>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={settings.playbackDense}
              onChange={(e) => updateSettings({ playbackDense: e.target.checked })}
            />
            <span>
              <b>小節を詰めて多く表示する</b>
              <small>入力パッドを閉じて再生しているときだけ、TAB譜を見る用に詰めて表示します（文字の大きさは保ちます）。</small>
            </span>
          </label>
        </div>
      </div>
      <div className="field">
        <label>コード名を入れたとき、この曲の押さえ方もTABに入れる</label>
        <Segmented
          value={settings.autoVoicing ? 'on' : 'off'}
          options={[
            { value: 'on', label: '入れる' },
            { value: 'off', label: '入れない' },
          ]}
          onChange={(v) => updateSettings({ autoVoicing: v === 'on' })}
        />
        <p className="field-hint">押さえ方はパレットの「＋」から「この曲のコード」として登録できます。空いているマスにだけ入ります。</p>
      </div>
      <div className="field">
        <label>和音を入れるときの弦の順番</label>
        <Segmented
          value={settings.stringOrder}
          options={[
            { value: '6to1', label: '6弦 → 1弦' },
            { value: '1to6', label: '1弦 → 6弦' },
          ]}
          onChange={(v) => updateSettings({ stringOrder: v })}
        />
      </div>
      <div className="field">
        <label>数字を入れた後のカーソル</label>
        <Segmented
          value={settings.advanceMode}
          options={[
            { value: 'string', label: '隣の弦へ（和音）' },
            { value: 'step', label: '次のマスへ（単音）' },
          ]}
          onChange={(v) => updateSettings({ advanceMode: v })}
        />
      </div>
      {onOpenSync && (
        <div className="field">
          <label>自分の端末どうしの同期</label>
          <p className="field-hint">
            {!syncGroup
              ? '選んだ曲を、自分のほかの端末と同じ内容に保てます（ログイン不要）。'
              : syncGone
                ? '同期グループが見つからないため、同期を止めています。'
                : `この端末は同期しています（${syncCount}曲）。`}
          </p>
          <button className="btn block" onClick={onOpenSync}>
            端末どうしの同期を開く
          </button>
        </div>
      )}
      <StorageStatusField />      {onExportAll && onImport && (
        <div className="field">
          <label>バックアップ</label>
          <p className="field-hint">
            最終バックアップ: {settings.lastBackupAt ? formatDate(settings.lastBackupAt) : 'なし'}
            <br />
            ホーム画面のアプリと Safari は保存場所が別です。移すときは書き出し → 読み込みを使ってください。
          </p>
          <div className="btn-row">
            <button className="btn" onClick={onExportAll}>
              全曲を書き出す
            </button>
            <button className="btn" onClick={onImport}>
              JSONを読み込む
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

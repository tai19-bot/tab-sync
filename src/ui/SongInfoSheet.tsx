import { useRef, useState } from 'react';
import { changeTimeSig } from '../model/ops';
import { createSong } from '../model/song';
import { TapTempo } from '../model/tapTempo';
import { TIME_SIGS, defaultDivision, divisionLabel, divisionOptions, isValidDivision, mapDivision } from '../model/time';
import type { Song, TimeSig } from '../model/types';
import { parseYouTubeUrl } from '../model/youtube';
import { updateSongInfo } from '../state/editor';
import { addSong } from '../state/library';
import { showToast } from '../state/toast';
import { Segmented, Sheet } from './common';
import { navigate } from './router';

interface Props {
  open: boolean;
  onClose: () => void;
  /** 省略時は新規作成 */
  song?: Song;
}

export function SongInfoSheet({ open, onClose, song }: Props) {
  return (
    <Sheet open={open} title={song ? '曲の情報' : '新しい曲'} onClose={onClose}>
      {open && <SongInfoForm song={song} onDone={onClose} />}
    </Sheet>
  );
}

function SongInfoForm({ song, onDone }: { song?: Song; onDone: () => void }) {
  const [title, setTitle] = useState(song?.title ?? '');
  const [artist, setArtist] = useState(song?.artist ?? '');
  const [bpmText, setBpmText] = useState(String(song?.bpm ?? 120));
  const [timeSig, setTimeSig] = useState<TimeSig>(song?.timeSig ?? '4/4');
  const [division, setDivision] = useState(song?.defaultDivision ?? defaultDivision('4/4'));
  const [url, setUrl] = useState(song?.youtube?.url ?? '');
  const [tapCount, setTapCount] = useState(0);
  const tapper = useRef(new TapTempo());

  const bpm = Number(bpmText);
  const bpmOk = Number.isFinite(bpm) && bpm >= 20 && bpm <= 400;
  const videoId = parseYouTubeUrl(url);
  const urlOk = url.trim() === '' || videoId !== null;

  const changeTs = (ts: TimeSig) => {
    setDivision((d) => (isValidDivision(ts, d) ? d : mapDivision(timeSig, ts, d)));
    setTimeSig(ts);
  };

  const onTap = () => {
    const v = tapper.current.tap(performance.now());
    setTapCount(tapper.current.count);
    if (v !== null) setBpmText(String(v));
  };

  const save = async () => {
    if (!bpmOk || !urlOk) return;
    const youtube = videoId ? { url: url.trim(), videoId } : null;
    const patch = { title: title.trim(), artist: artist.trim(), bpm, defaultDivision: division, youtube };
    if (!song) {
      const created = createSong({ ...patch, timeSig });
      try {
        await addSong(created);
      } catch (e) {
        showToast(`保存に失敗しました: ${e instanceof Error ? e.message : String(e)}`, 5000);
        return;
      }
      onDone();
      navigate({ name: 'song', id: created.id });
      return;
    }
    if (timeSig !== song.timeSig) {
      const { dropped } = changeTimeSig(song, timeSig);
      const msg =
        dropped > 0
          ? `拍子を ${timeSig} に変えると、収まらない音・コードが ${dropped} 個削除されます。\n変更しますか？（元に戻すで取り消せます）`
          : `拍子を ${timeSig} に変えますか？`;
      if (!window.confirm(msg)) return;
    }
    updateSongInfo(patch, timeSig);
    onDone();
  };

  return (
    <div>
      <div className="field">
        <label htmlFor="f-title">曲名</label>
        <input id="f-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="曲名" />
      </div>
      <div className="field">
        <label htmlFor="f-artist">アーティスト</label>
        <input id="f-artist" type="text" value={artist} onChange={(e) => setArtist(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="f-bpm">BPM{timeSig === '6/8' ? '（付点4分音符 = 1拍）' : ''}</label>
        <div className="bpm-row">
          <button className="btn" onClick={() => setBpmText(String(Math.max(20, Math.round((bpm || 120) - 1))))}>
            −
          </button>
          <input
            id="f-bpm"
            type="text"
            inputMode="decimal"
            value={bpmText}
            onChange={(e) => setBpmText(e.target.value.replace(/[^0-9.]/g, ''))}
            className={bpmOk ? '' : 'is-invalid'}
          />
          <button className="btn" onClick={() => setBpmText(String(Math.min(400, Math.round((bpm || 120) + 1))))}>
            ＋
          </button>
          <button className="btn tap-btn" onClick={onTap}>
            タップ{tapCount > 0 ? `（${tapCount}）` : ''}
          </button>
        </div>
        {!bpmOk && <p className="field-error">20〜400 の数値を入れてください</p>}
      </div>
      <div className="field">
        <label>拍子</label>
        <Segmented value={timeSig} options={TIME_SIGS.map((t) => ({ value: t, label: t }))} onChange={changeTs} />
      </div>
      <div className="field">
        <label>新しい小節の分割数</label>
        <Segmented
          value={division}
          options={divisionOptions(timeSig).map((d) => ({
            value: d,
            label: (
              <span className="div-opt">
                <b>{d}</b>
                <small>{divisionLabel(timeSig, d)}</small>
              </span>
            ),
          }))}
          onChange={setDivision}
        />
      </div>
      <div className="field">
        <label htmlFor="f-url">YouTube の URL（原曲の公式動画）</label>
        <input
          id="f-url"
          type="url"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://www.youtube.com/watch?v=..."
          className={urlOk ? '' : 'is-invalid'}
        />
        {url.trim() !== '' &&
          (videoId ? (
            <p className="field-hint">動画ID: {videoId}</p>
          ) : (
            <p className="field-error">YouTube の動画URLとして読み取れません</p>
          ))}
      </div>
      <button className="btn primary block" disabled={!bpmOk || !urlOk} onClick={() => void save()}>
        {song ? '保存' : '作成して開く'}
      </button>
    </div>
  );
}

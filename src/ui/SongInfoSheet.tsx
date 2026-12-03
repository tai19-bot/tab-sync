import { useState } from 'react';
import { changeTimeSig } from '../model/ops';
import { createSong, DEFAULT_BPM } from '../model/song';
import { parseBpm } from '../model/tempo';
import { TIME_SIGS, defaultDivision, divisionLabel, divisionOptions, isValidDivision, mapDivision } from '../model/time';
import type { Song, TimeSig } from '../model/types';
import { parseYouTubeUrl } from '../model/youtube';
import { updateSongInfo } from '../state/editor';
import { addSong } from '../state/library';
import { showToast } from '../state/toast';
import { BpmField } from './BpmField';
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
  const initialBpm = song?.bpm ?? DEFAULT_BPM;
  const [bpmText, setBpmText] = useState(String(initialBpm));
  const [timeSig, setTimeSig] = useState<TimeSig>(song?.timeSig ?? '4/4');
  const [division, setDivision] = useState(song?.defaultDivision ?? defaultDivision('4/4'));
  const [url, setUrl] = useState(song?.youtube?.url ?? '');

  const bpm = parseBpm(bpmText);
  const videoId = parseYouTubeUrl(url);
  const urlOk = url.trim() === '' || videoId !== null;

  const changeTs = (ts: TimeSig) => {
    setDivision((d) => (isValidDivision(ts, d) ? d : mapDivision(timeSig, ts, d)));
    setTimeSig(ts);
  };

  const save = async () => {
    if (bpm === null || !urlOk) return;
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
      <BpmField
        id="f-bpm"
        label={`BPM${timeSig === '6/8' ? '（付点4分音符 = 1拍）' : ''}`}
        text={bpmText}
        onTextChange={setBpmText}
        fallback={initialBpm}
      />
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
      <button className="btn primary block" disabled={bpm === null || !urlOk} onClick={() => void save()}>
        {song ? '保存' : '作成して開く'}
      </button>
    </div>
  );
}

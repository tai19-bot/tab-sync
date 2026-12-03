/**
 * 曲データの型定義。
 *
 * 時間の最小単位は16分音符 = 1 tick。
 * 1小節の tick 数: 4/4 = 16, 3/4 = 12, 6/8 = 12。
 * 音の長さはデータに持たず、「同じ小節内の次のイベントまで（無ければ小節末まで）」として計算する。
 */

export type TimeSig = '4/4' | '3/4' | '6/8';

/** 0〜24 のフレット番号、または 'x'（ミュート） */
export type Fret = number | 'x';

/** null = その弦は弾かない */
export type StringCell = Fret | null;

export const MAX_FRET = 24;

/**
 * 奏法（1つの音に1つまで）。
 * hammer / pull / slideUp / slideDown は「前の音からこの音へ」（TAB では数字の左に書く）。
 */
export type Technique =
  | 'hammer'
  | 'pull'
  | 'slideUp'
  | 'slideDown'
  | 'bendHalf'
  | 'bendFull'
  | 'release'
  | 'vibrato'
  | 'palmMute'
  | 'harmonic'
  | 'ghost';

/** null = 奏法なし */
export type TechCell = Technique | null;

export interface NotesEvent {
  tick: number;
  type: 'notes';
  /** 長さ6。[1弦, 2弦, …, 6弦] */
  strings: StringCell[];
  /**
   * 長さ6。各弦の音の奏法（strings と同じ並び）。
   * フレット番号が入っている弦にだけ付く。1つも無ければ項目ごと省く（schemaVersion 3 から）
   */
  techs?: TechCell[];
}

export interface RestEvent {
  tick: number;
  type: 'rest';
}

export type TabEvent = NotesEvent | RestEvent;

export interface ChordMark {
  tick: number;
  name: string;
}

export interface Measure {
  id: string;
  /** マス目の分割数（表示グリッド）。拍子ごとに選べる値は time.ts の divisionOptions を参照 */
  division: number;
  /** この小節から始まるセクション名（イントロ、Aメロ…） */
  section?: string;
  /** この小節からテンポを変える（曲の途中で BPM が変わる曲用）。無ければ直前のテンポのまま */
  bpm?: number;
  /** 通常より短い小節の長さ（tick）。弱起（1小節目が1拍だけ等）や途中の短い小節用。無ければ通常の1小節 */
  lengthTicks?: number;
  chords: ChordMark[];
  /** tick 昇順。同じ tick のイベントは1つまで */
  events: TabEvent[];
}

export interface SyncPoint {
  /** 小節番号ではなく ID で持つ（小節の挿入・削除に追従させるため） */
  measureId: string;
  /** その小節の頭が動画の何秒目か */
  timeSec: number;
}

export interface YouTubeRef {
  url: string;
  videoId: string;
}

/** この曲でのコードの押さえ方（例: この曲の G は 320033） */
export interface SongVoicing {
  chordName: string;
  strings: StringCell[];
}

export interface Song {
  id: string;
  /** 保存形式の版（src/model/migrate.ts の CURRENT_SCHEMA） */
  schemaVersion: number;
  title: string;
  artist: string;
  timeSig: TimeSig;
  /** 曲の最初のテンポ。4/4・3/4 は4分音符、6/8 は付点4分音符を1拍とする（途中の変更は Measure.bpm） */
  bpm: number;
  /** 新しく作る小節の分割数 */
  defaultDivision: number;
  youtube: YouTubeRef | null;
  /** 1つ以上 */
  syncPoints: SyncPoint[];
  /** 1つ以上 */
  measures: Measure[];
  /** この曲でのコードの押さえ方（古いデータには無いので省略可） */
  voicings?: SongVoicing[];
  createdAt: number;
  updatedAt: number;
}

/** よく使う押さえ方（全曲共通） */
export interface PaletteShape {
  id: string;
  label: string;
  /** 置いたマスにコード名が無いとき、自動で付けるコード名 */
  chordName?: string;
  strings: StringCell[];
}

export type AdvanceMode = 'string' | 'step';
export type TabFlow = 'auto' | 'wrap' | 'horizontal';
export type StringOrder = '6to1' | '1to6';

export interface AppSettings {
  /** 入力後のカーソル移動: string = 隣の弦へ（和音）, step = 次のマスへ（単音） */
  advanceMode: AdvanceMode;
  /** 和音入力時に弦を送る順番 */
  stringOrder: StringOrder;
  /** 再生ハイライトの表示オフセット（YouTube の再生位置と TAB の光る位置のずれを補正する） */
  displayOffsetMs: number;
  /** 使っているギターのフレット数（入力パッドに出す最大の数字） */
  maxFret: number;
  /** コード名を入れたとき、この曲の押さえ方が登録済みなら TAB にも入れる */
  autoVoicing: boolean;
  /**
   * TAB 譜の並べ方: wrap = 折り返して縦にスクロール、horizontal = 1行で横に流す、
   * auto = スマホを横向きにしたときだけ横に流す
   */
  tabFlow: TabFlow;
  /** 再生中は、再生に要らないボタン（設定・メニュー・速度など）を隠す */
  playbackHideControls: boolean;
  /** 再生中（入力パッドを閉じているとき）は、TAB 譜を詰めて多くの小節を表示する */
  playbackDense: boolean;
  /** 「ホーム画面に追加」の案内を閉じた */
  installHintDismissed?: boolean;
  lastBackupAt?: number;
}

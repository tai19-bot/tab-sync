/** 端末共通の設定とパレット */
import { create } from 'zustand';
import { newId } from '../model/ids';
import type { AppSettings, PaletteShape, StringCell } from '../model/types';
import { getKV, setKV } from '../storage/db';
import { showToast } from './toast';

export const DEFAULT_SETTINGS: AppSettings = {
  advanceMode: 'string',
  stringOrder: '6to1',
  displayOffsetMs: 0,
  maxFret: 24,
  autoVoicing: true,
  tabFlow: 'auto',
  playbackHideControls: true,
  playbackDense: true,
};

/** 選べるフレット数（アコギは19〜20、エレキは21〜24が多い） */
export const MAX_FRET_OPTIONS = [19, 20, 21, 22, 24] as const;

/** 初回だけ入れておく基本の押さえ方（不要なら削除してよい）。配列は [1弦…6弦] */
function defaultPalette(): PaletteShape[] {
  const s = (label: string, strings: StringCell[]): PaletteShape => ({ id: newId(), label, chordName: label, strings });
  return [
    s('C', [0, 1, 0, 2, 3, null]),
    s('D', [2, 3, 2, 0, null, null]),
    s('Em', [0, 0, 0, 2, 2, 0]),
    s('G', [3, 0, 0, 0, 2, 3]),
    s('Am', [0, 1, 2, 2, 0, null]),
    s('F', [1, 1, 2, 3, 3, 1]),
  ];
}

interface SettingsState {
  loaded: boolean;
  settings: AppSettings;
  palette: PaletteShape[];
}

export const useSettings = create<SettingsState>(() => ({
  loaded: false,
  settings: DEFAULT_SETTINGS,
  palette: [],
}));

function persistError(): void {
  showToast('設定の保存に失敗しました');
}

export async function loadSettings(): Promise<void> {
  const [settings, palette] = await Promise.all([getKV<AppSettings>('settings'), getKV<PaletteShape[]>('palette')]);
  const pal = palette ?? defaultPalette();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS, ...settings }, palette: pal });
  if (!palette) await setKV('palette', pal).catch(persistError);
}

export function updateSettings(patch: Partial<AppSettings>): void {
  const settings = { ...useSettings.getState().settings, ...patch };
  useSettings.setState({ settings });
  setKV('settings', settings).catch(persistError);
}

export function setPalette(palette: PaletteShape[]): void {
  useSettings.setState({ palette });
  setKV('palette', palette).catch(persistError);
}

export function addShape(shape: Omit<PaletteShape, 'id'>): void {
  setPalette([...useSettings.getState().palette, { ...shape, id: newId() }]);
}

export function updateShape(id: string, patch: Partial<Omit<PaletteShape, 'id'>>): void {
  setPalette(useSettings.getState().palette.map((p) => (p.id === id ? { ...p, ...patch } : p)));
}

export function removeShape(id: string): void {
  setPalette(useSettings.getState().palette.filter((p) => p.id !== id));
}

export function moveShape(id: string, delta: -1 | 1): void {
  const list = useSettings.getState().palette.slice();
  const i = list.findIndex((p) => p.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  setPalette(list);
}

/** 読み込んだバックアップのパレットを、まだ無いものだけ追加する */
export function mergePalette(shapes: PaletteShape[]): number {
  const current = useSettings.getState().palette;
  const ids = new Set(current.map((p) => p.id));
  const fresh = shapes.filter((p) => !ids.has(p.id));
  if (fresh.length) setPalette([...current, ...fresh]);
  return fresh.length;
}

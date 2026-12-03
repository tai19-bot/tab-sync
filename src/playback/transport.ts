/** 再生バーの状態（どちらで鳴らすか・A–B の設定欄を開いているか） */
import { create } from 'zustand';

export type TransportSource = 'video' | 'synth';

interface TransportState {
  source: TransportSource;
  loopOpen: boolean;
}

export const useTransport = create<TransportState>(() => ({ source: 'synth', loopOpen: false }));

export function setTransportSource(source: TransportSource): void {
  useTransport.setState({ source });
}

export function toggleLoopOpen(): void {
  useTransport.setState((s) => ({ loopOpen: !s.loopOpen }));
}

import { create } from 'zustand';

interface ToastState {
  message: string | null;
  seq: number;
}

export const useToast = create<ToastState>(() => ({ message: null, seq: 0 }));

let timer: ReturnType<typeof setTimeout> | undefined;

export function showToast(message: string, ms = 2600): void {
  clearTimeout(timer);
  useToast.setState((s) => ({ message, seq: s.seq + 1 }));
  timer = setTimeout(() => useToast.setState({ message: null }), ms);
}

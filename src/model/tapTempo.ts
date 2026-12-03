/** タップテンポ: 直近8回のタップ間隔の平均から BPM を出す。2秒空いたらリセット */
export class TapTempo {
  private taps: number[] = [];

  constructor(
    private readonly resetAfterMs = 2000,
    private readonly maxTaps = 8,
  ) {}

  tap(now: number): number | null {
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && now - last > this.resetAfterMs) this.taps = [];
    this.taps.push(now);
    if (this.taps.length > this.maxTaps) this.taps.shift();
    if (this.taps.length < 2) return null;
    const avg = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
    return Math.round(600000 / avg) / 10;
  }

  get count(): number {
    return this.taps.length;
  }

  reset(): void {
    this.taps = [];
  }
}

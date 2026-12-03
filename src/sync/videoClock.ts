/**
 * 動画の再生位置の時計。
 *
 * YouTube の getCurrentTime() は数百 ms ごとにしか更新されないため、
 * 200ms ごとに取得した値（sample）の間を、経過時間 × 再生速度で補間する（now）。
 * 基準は常に動画の再生位置なので、広告・一時停止・シークのあとも誤差がたまらない。
 */
export class VideoClock {
  private base = 0;
  private wall = 0;
  private rate = 1;
  private running = false;
  private lastRaw = Number.NaN;
  private lastChangeWall = 0;
  private paused = true;

  /** 再生中なのに、この時間（ms）以上動画の時刻が進まなければ止まっているとみなす（広告・読み込み待ち） */
  constructor(private readonly stallMs = 1000) {}

  /**
   * @param raw     player.getCurrentTime()
   * @param playing プレーヤーの状態が「再生中」か
   * @param rate    再生速度
   * @param now     performance.now()
   */
  sample(raw: number, playing: boolean, rate: number, now: number): void {
    const newRate = rate > 0 ? rate : 1;
    if (this.running && newRate !== this.rate) {
      // 速度が変わったら、ここまでを古い速度で確定させてから新しい速度で進める
      this.base = this.now(now);
      this.wall = now;
    }
    this.rate = newRate;
    const changed = raw !== this.lastRaw;
    this.lastRaw = raw;
    if (changed) this.lastChangeWall = now;

    if (!playing) {
      this.running = false;
      this.paused = true;
      this.base = raw;
      this.wall = now;
      return;
    }
    if (this.paused) {
      // 再開した瞬間から「進んでいない時間」を数え直す（一時停止中の時間を止まっていると誤判定しない）
      this.paused = false;
      this.lastChangeWall = now;
    }
    if (!changed && now - this.lastChangeWall > this.stallMs) {
      // 時刻が進んでいない → 補間を止めてその位置で待つ
      this.running = false;
      this.base = raw;
      this.wall = now;
      return;
    }
    if (!this.running) {
      this.running = true;
      this.base = raw;
      this.wall = now;
      return;
    }
    if (!changed) return; // まだ新しい値が届いていない → 補間を続ける

    const est = this.now(now);
    const err = raw - est;
    if (Math.abs(err) > 0.3) {
      // シークなどで大きく変わった
      this.base = raw;
    } else if (err > 0) {
      // 遅れている → すぐ追いつく
      this.base = raw;
    } else {
      // 進みすぎ → 表示が逆戻りしないよう少しずつ戻す
      this.base = est + err * 0.15;
    }
    this.wall = now;
  }

  now(now: number): number {
    return this.running ? this.base + ((now - this.wall) / 1000) * this.rate : this.base;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** シーク直後など、位置を強制的に合わせる */
  reset(t: number, now: number): void {
    this.base = t;
    this.wall = now;
    this.lastRaw = Number.NaN;
    this.lastChangeWall = now;
  }
}

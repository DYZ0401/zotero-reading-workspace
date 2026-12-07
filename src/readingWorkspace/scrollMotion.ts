/** One follower animation, retargeted by incoming frames instead of restarted. */
export class ScrollMotion {
  private frame?: number;
  private target?: number;
  private last = 0;
  private waiters: Array<() => void> = [];
  constructor(
    private read: () => number,
    private write: (value: number) => void,
    private request: (cb: () => void) => number,
    private cancel: (id: number) => void,
    private clock: () => number = () => Date.now(),
  ) {}
  get running() {
    return this.target !== undefined;
  }
  settled(): Promise<void> {
    return this.running
      ? new Promise((resolve) => this.waiters.push(resolve))
      : Promise.resolve();
  }
  private complete() {
    this.target = undefined;
    this.waiters.splice(0).forEach((resolve) => resolve());
  }
  move(target: number, smooth = true) {
    if (!Number.isFinite(target)) return false;
    const before = this.read();
    if (!smooth) {
      this.stop();
      if (Math.abs(target - before) < 0.5) return false;
      this.write(target);
      return true;
    }
    this.target = target;
    if (this.frame === undefined) {
      this.last = this.clock() - 16;
      this.tick();
    }
    return Math.abs(target - before) >= 0.5;
  }
  private tick = () => {
    this.frame = undefined;
    if (this.target === undefined) return;
    const now = this.clock(),
      dt = Math.max(1, Math.min(50, now - this.last));
    this.last = now;
    const before = this.read(),
      delta = this.target - before;
    if (Math.abs(delta) < 0.6) {
      this.write(this.target);
      this.complete();
      return;
    }
    this.write(before + delta * (1 - Math.exp(-dt / 42)));
    // Rounded scroll offsets and clamped document ends must not spin forever.
    if (Math.abs(this.read() - before) < 0.05) {
      this.write(this.target);
      this.complete();
      return;
    }
    this.frame = this.request(this.tick);
  };
  stop() {
    if (this.frame !== undefined) this.cancel(this.frame);
    this.frame = undefined;
    this.complete();
  }
}

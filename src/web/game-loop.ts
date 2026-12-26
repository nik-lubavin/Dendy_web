/** After a long stall the game goes on from where it was instead of racing to catch up. */
const MAX_FRAMES_BEHIND = 6;

/** Calls `onFrame` at the console's own rate, whatever the refresh rate of the display. */
export class GameLoop {
  /** 1 is the console's own speed. */
  speed = 1;
  private readonly frameTime: number;
  private readonly onFrame: (framesLeft: number) => void;
  private request = 0;
  private lastTime = 0;
  private owed = 0;

  /** `onFrame` gets the number of frames that still follow before the display shows anything. */
  constructor(framesPerSecond: number, onFrame: (framesLeft: number) => void) {
    this.frameTime = 1000 / framesPerSecond;
    this.onFrame = onFrame;
  }

  get isRunning(): boolean {
    return this.request !== 0;
  }

  start(): void {
    if (this.isRunning) return;
    this.lastTime = performance.now();
    this.owed = 0;
    this.request = requestAnimationFrame(this.tick);
  }

  stop(): void {
    cancelAnimationFrame(this.request);
    this.request = 0;
  }

  private readonly tick = (now: number): void => {
    this.request = requestAnimationFrame(this.tick);
    this.owed += (Math.max(0, now - this.lastTime) / this.frameTime) * this.speed;
    this.lastTime = now;
    if (this.owed > MAX_FRAMES_BEHIND) this.owed = 1;
    while (this.owed >= 1) {
      this.owed--;
      this.onFrame(Math.floor(this.owed));
    }
  };
}

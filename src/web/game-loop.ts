/** After a long stall the game goes on from where it was instead of racing to catch up. */
const MAX_FRAMES_BEHIND = 6;
/** Milliseconds between two looks at the clock while the page is hidden. */
const HIDDEN_INTERVAL = 16;

/** Calls `onFrame` at the console's own rate, whatever the refresh rate of the display. */
export class GameLoop {
  /** 1 is the console's own speed. */
  speed = 1;
  private readonly frameTime: number;
  private readonly onFrame: (framesLeft: number) => void;
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isStarted = false;
  private isUnseen = false;
  private lastTime = 0;
  private owed = 0;

  /** `onFrame` gets the number of frames that still follow before the display shows anything. */
  constructor(framesPerSecond: number, onFrame: (framesLeft: number) => void) {
    this.frameTime = 1000 / framesPerSecond;
    this.onFrame = onFrame;
  }

  get isRunning(): boolean {
    return this.isStarted;
  }

  /** The browser does not ask a hidden page for pictures, so there a timer keeps the game going. */
  set isHidden(isHidden: boolean) {
    this.isUnseen = isHidden;
    if (!this.isStarted) return;
    this.cancel();
    this.schedule();
  }

  start(): void {
    if (this.isStarted) return;
    this.isStarted = true;
    this.lastTime = performance.now();
    this.owed = 0;
    this.schedule();
  }

  stop(): void {
    this.isStarted = false;
    this.cancel();
  }

  private schedule(): void {
    if (this.isUnseen) this.timer = setTimeout(() => this.tick(performance.now()), HIDDEN_INTERVAL);
    else this.request = requestAnimationFrame(this.tick);
  }

  private cancel(): void {
    clearTimeout(this.timer);
    cancelAnimationFrame(this.request);
  }

  private readonly tick = (now: number): void => {
    this.schedule();
    this.owed += (Math.max(0, now - this.lastTime) / this.frameTime) * this.speed;
    this.lastTime = now;
    if (this.owed > MAX_FRAMES_BEHIND) this.owed = 1;
    while (this.owed >= 1) {
      this.owed--;
      this.onFrame(Math.floor(this.owed));
    }
  };
}

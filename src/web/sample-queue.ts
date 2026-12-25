/** Long enough not to click, short enough not to be noticed. In samples: 5 ms. */
const FADE_LENGTH = 240;

/**
 * Holds samples between the game, which makes them a frame at a time, and the sound card,
 * which takes them at a steady rate. A gap becomes a fade-out and a fade-in instead of a click.
 */
export class SampleQueue {
  private readonly target: number;
  private readonly buffer: Float32Array;
  private start = 0;
  private count = 0;
  private isPlaying = false;
  private gain = 0;
  private last = 0;

  /** Playing begins when `target` samples are there. Twice as many means that the sound lags behind. */
  constructor(target: number) {
    this.target = target;
    this.buffer = new Float32Array(target * 4);
  }

  get length(): number {
    return this.count;
  }

  push(samples: Float32Array): void {
    const { buffer } = this;
    for (const sample of samples) {
      buffer[(this.start + this.count) % buffer.length] = sample;
      if (this.count < buffer.length) this.count++;
      else this.start = (this.start + 1) % buffer.length;
    }
  }

  pull(output: Float32Array): void {
    for (let i = 0; i < output.length; i++) {
      if (this.count === 0 || this.count > this.target * 2) {
        this.isPlaying = false;
      }
      if (this.gain === 0 && this.count >= this.target) {
        this.skip(this.count - this.target);
        this.isPlaying = true;
      }
      this.gain = Math.min(1, Math.max(0, this.gain + (this.isPlaying ? 1 : -1) / FADE_LENGTH));
      if (this.gain > 0 && this.count > 0) {
        this.last = this.buffer[this.start];
        this.skip(1);
      }
      output[i] = this.last * this.gain;
    }
  }

  private skip(count: number): void {
    this.start = (this.start + count) % this.buffer.length;
    this.count -= count;
  }
}

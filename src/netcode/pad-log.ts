/** Frames to remember, about four seconds. Must be a power of two. */
export const LOG_LENGTH = 256;

/** What one player pressed, frame by frame. */
export class PadLog {
  /** The first frame that is not known yet. */
  end: number;
  private readonly pads = new Uint8Array(LOG_LENGTH);

  /** Nothing is pressed in the first `delay` frames. */
  constructor(delay: number) {
    this.end = delay;
  }

  add(pad: number): void {
    this.pads[this.end % LOG_LENGTH] = pad;
    this.end++;
  }

  /** For frames that are not known yet, guesses that nothing changes: buttons are held much longer than a frame. */
  get(frame: number): number {
    const known = Math.min(frame, this.end - 1);
    return known < 0 ? 0 : this.pads[known % LOG_LENGTH];
  }

  /** Copies the pads from `first` to the end. */
  since(first: number): Uint8Array {
    return Uint8Array.from({ length: Math.max(0, this.end - first) }, (_, i) => this.get(first + i));
  }
}

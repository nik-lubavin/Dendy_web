/** At most this much off the true pitch: a twelfth of a semitone, which nobody hears. */
const MAX_CORRECTION = 0.005;
/** The correction reaches its maximum when the reserve is this far off, as a fraction of the target. */
const RANGE = 0.5;
/** How much a single report counts. The level jumps with every frame, so only the average matters. */
const SMOOTHING = 1 / 32;

/**
 * Keeps a steady reserve of samples. The clocks of the computer and the sound card differ slightly,
 * so at a fixed rate the reserve would run out or pile up within minutes.
 */
export class Pace {
  private readonly target: number;
  private average: number;

  constructor(target: number) {
    this.target = target;
    this.average = target;
  }

  /** Takes the number of samples in reserve, as measured after each frame. */
  report(level: number): void {
    this.average += (level - this.average) * SMOOTHING;
  }

  /** How many times more samples to make than the sound card nominally needs. */
  get ratio(): number {
    const error = (this.target - this.average) / this.target / RANGE;
    return 1 + Math.max(-1, Math.min(1, error)) * MAX_CORRECTION;
  }
}

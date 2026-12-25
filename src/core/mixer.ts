/** Samples each step is spread over. */
const WIDTH = 16;
/** Positions between two samples that a step can start at. */
const PHASES = 256;
/** Upper limit of the sound as a fraction of the sample rate. What little gets past it is inaudible. */
const CUTOFF = 0.43;
/** Like the filter in the original Famicom: removes the constant part and nothing you can hear. */
const HIGH_PASS_HZ = 37;
/** Enough for a frame at 400 kHz. */
const CAPACITY = 0x2000;

/** Points per sample at which the slope of a step is averaged. */
const SLOPE_PARTS = 16;

/** For each phase, how the change of level is divided between samples. */
const KERNEL = createKernel();

/**
 * Turns the output of the channels into sound.
 *
 * The level changes in steps, up to a million times a second. Picking a value per sample would
 * turn the inaudible part of that into false notes, so each step is smoothed instead.
 *
 * Nothing here affects the game, so none of it belongs to the saved state.
 */
export class Mixer {
  private readonly cyclesPerSecond: number;
  private samplesPerCycle = 0;
  private decay = 0;

  /** Changes between consecutive samples, waiting to be added up. */
  private readonly changes = new Float32Array(CAPACITY + WIDTH);
  private readonly output = new Float32Array(CAPACITY);
  /** Where the current frame starts in `changes`: the fraction of a sample left over from the last one. */
  private frameStart = 0;
  /** Cycles since then. */
  private cycles = 0;
  /** The last level, or -1 before there was one. */
  private level = -1;
  private sum = 0;

  constructor(cyclesPerSecond: number, sampleRate: number) {
    this.cyclesPerSecond = cyclesPerSecond;
    this.sampleRate = sampleRate;
  }

  get sampleRate(): number {
    return this.samplesPerCycle * this.cyclesPerSecond;
  }

  /** May change a little between frames without a break in the sound. */
  set sampleRate(value: number) {
    this.samplesPerCycle = value / this.cyclesPerSecond;
    this.decay = 1 - Math.exp((-2 * Math.PI * HIGH_PASS_HZ) / value);
  }

  /** Now, in samples since the start of `changes`. */
  private get position(): number {
    return this.frameStart + this.cycles * this.samplesPerCycle;
  }

  /** Sets what the channels put out from now on: see `mix`. */
  setLevel(level: number): void {
    if (level === this.level) return;
    // The first level is not a change: it would be heard as a thump.
    if (this.level >= 0) this.addStep(level - this.level);
    this.level = level;
  }

  /**
   * Accepts a change of level without making it heard. A jump that no channel made would sound like a click,
   * while a constant shift is inaudible, and the high-pass filter removes it within milliseconds.
   */
  shiftLevel(change: number): void {
    if (this.level >= 0) this.level += change;
  }

  advance(cycles: number): void {
    this.cycles += cycles;
  }

  /** Returns the samples that are complete. They are valid until the next call. */
  takeSamples(): Float32Array {
    const { changes, output, decay, position } = this;
    const count = Math.min(Math.floor(position), CAPACITY);
    let { sum } = this;
    for (let i = 0; i < count; i++) {
      sum += changes[i];
      output[i] = sum;
      sum -= sum * decay;
    }
    this.sum = sum;
    // The last steps reach into the next frame.
    changes.copyWithin(0, count, count + WIDTH);
    changes.fill(0, WIDTH, count + WIDTH);
    this.frameStart = position - count;
    this.cycles = 0;
    return output.subarray(0, count);
  }

  private addStep(change: number): void {
    const { changes, position } = this;
    const start = Math.floor(position);
    const phase = Math.round((position - start) * PHASES) * WIDTH;
    for (let i = 0; i < WIDTH; i++) changes[start + i] += change * KERNEL[phase + i];
  }
}

/** Adds up the channels. The chip has two converters, and neither is linear: louder channels dampen the others. */
export function mix(pulses: number, triangle: number, noise: number, dmc: number): number {
  const others = triangle / 8227 + noise / 12241 + dmc / 22638;
  return (95.88 * pulses) / (8128 + 100 * pulses) + (159.79 * others) / (1 + 100 * others);
}

/** The slope of a smooth step, averaged over each sample. Shifted by a fraction of a sample from row to row. */
function createKernel(): Float32Array {
  const kernel = new Float32Array((PHASES + 1) * WIDTH);
  for (let phase = 0; phase <= PHASES; phase++) {
    const row = kernel.subarray(phase * WIDTH, (phase + 1) * WIDTH);
    const center = WIDTH / 2 - 1 + phase / PHASES;
    for (let i = 0; i < WIDTH; i++) {
      for (let part = 0; part < SLOPE_PARTS; part++) row[i] += slope(i - center + (part + 0.5) / SLOPE_PARTS - 0.5);
    }
    // Every step must arrive in full, whatever its phase.
    const total = row.reduce((sum, value) => sum + value, 0);
    for (let i = 0; i < WIDTH; i++) row[i] /= total;
  }
  return kernel;
}

/** A sinc under a Blackman window. */
function slope(x: number): number {
  const angle = (2 * Math.PI * x) / (WIDTH - 1);
  if (Math.abs(angle) >= Math.PI) return 0;
  const window = 0.42 + 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle);
  const phase = 2 * Math.PI * CUTOFF * x;
  return phase === 0 ? window : (window * Math.sin(phase)) / phase;
}

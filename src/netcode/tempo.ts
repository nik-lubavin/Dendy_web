/** How much a single message counts. Delays vary a lot, so only the average is of use. */
const SMOOTHING = 1 / 32;
/** Being ahead by less than this, in frames, is fine. */
const TOLERANCE = 0.5;
/** Slowdown per frame of lead beyond that, and its limit: a sixth of a semitone in the sound. */
const GAIN = 0.005;
const MAX_SLOWDOWN = 0.01;

/**
 * Keeps the two games at the same frame. Whoever is ahead has to guess more and to go back further,
 * so it slows down a little until the other one has caught up.
 */
export class Tempo {
  /** How many frames we are ahead, or behind if negative. */
  lead = 0;

  /**
   * Takes how far each side sees itself ahead of the last message from the other. Both numbers include
   * the delay of the network, so half of their difference does not.
   */
  report(ownLead: number, otherLead: number): void {
    this.lead += ((ownLead - otherLead) / 2 - this.lead) * SMOOTHING;
  }

  /** 1 or slightly less. */
  get speed(): number {
    return 1 - Math.min(MAX_SLOWDOWN, Math.max(0, this.lead - TOLERANCE) * GAIN);
  }
}

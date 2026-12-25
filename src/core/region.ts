export type Region = 'ntsc' | 'dendy';

export interface Timing {
  scanlines: number;
  /** The scanline on which the PPU raises the vblank flag and NMI. */
  vblankLine: number;
  /** Whether every other frame is one dot shorter while rendering. */
  skipsOddDot: boolean;
  cyclesPerSecond: number;
  framesPerSecond: number;
}

const DOTS_PER_LINE = 341;
const DOTS_PER_CYCLE = 3;

const NTSC_CYCLES_PER_SECOND = 236_250_000 / 11 / 12;
const DENDY_CYCLES_PER_SECOND = 26_601_712 / 15;

/**
 * Both run 3 PPU dots per CPU cycle and share the sound tables. The Dendy adds 50 idle lines before vblank
 * to reach 50 Hz, so games written for NTSC keep their vblank length.
 */
export const TIMINGS: Record<Region, Timing> = {
  ntsc: {
    scanlines: 262,
    vblankLine: 241,
    skipsOddDot: true,
    cyclesPerSecond: NTSC_CYCLES_PER_SECOND,
    framesPerSecond: (NTSC_CYCLES_PER_SECOND * DOTS_PER_CYCLE) / (DOTS_PER_LINE * 262 - 0.5),
  },
  dendy: {
    scanlines: 312,
    vblankLine: 291,
    skipsOddDot: false,
    cyclesPerSecond: DENDY_CYCLES_PER_SECOND,
    framesPerSecond: (DENDY_CYCLES_PER_SECOND * DOTS_PER_CYCLE) / (DOTS_PER_LINE * 312),
  },
};

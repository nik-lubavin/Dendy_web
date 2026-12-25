export type Region = 'ntsc' | 'dendy';

export interface Timing {
  scanlines: number;
  /** The scanline on which the PPU raises the vblank flag and NMI. */
  vblankLine: number;
  /** Whether every other frame is one dot shorter while rendering. */
  skipsOddDot: boolean;
  framesPerSecond: number;
}

const DOTS_PER_LINE = 341;

/**
 * Both run 3 PPU dots per CPU cycle. The Dendy adds 50 idle lines before vblank
 * to reach 50 Hz, so games written for NTSC keep their vblank length.
 */
export const TIMINGS: Record<Region, Timing> = {
  ntsc: {
    scanlines: 262,
    vblankLine: 241,
    skipsOddDot: true,
    framesPerSecond: 236_250_000 / 11 / 4 / (DOTS_PER_LINE * 262 - 0.5),
  },
  dendy: {
    scanlines: 312,
    vblankLine: 291,
    skipsOddDot: false,
    framesPerSecond: 26_601_712 / 5 / (DOTS_PER_LINE * 312),
  },
};

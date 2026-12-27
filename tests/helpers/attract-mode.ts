import { expect } from 'vitest';
import { Nes } from '../../src/core/nes.ts';

/** Leaves the game alone for so many frames: it must go through its title, intro and demo, with music. */
export function checkAttractMode(rom: Uint8Array, frames: number): void {
  const nes = new Nes(rom);
  const seen = new Set<number>();
  let loudest = 0;
  for (let frame = 0; frame < frames; frame++) {
    nes.runFrame(0, 0, { video: true, audio: true });
    for (const sample of nes.samples) loudest = Math.max(loudest, Math.abs(sample));
    if (nes.cpu.jammed) expect.fail(`CPU jammed at $${nes.cpu.pc.toString(16)} on frame ${frame}`);
    if (frame % 60 === 0) seen.add(hash(nes.frame));
  }

  // A hang would leave the same picture.
  expect(seen.size).toBeGreaterThan(20);
  expect(loudest).toBeGreaterThan(0.1);
  expect(loudest).toBeLessThan(1);
}

function hash(pixels: Uint16Array): number {
  let result = 0;
  for (const pixel of pixels) result = (Math.imul(result, 31) + pixel) | 0;
  return result;
}

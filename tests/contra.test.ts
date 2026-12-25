import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { Nes } from '../src/core/nes.ts';
import { parseRom } from '../src/core/rom.ts';
import { extractRom } from '../src/web/rom-file.ts';
import { findGame } from './helpers/files.ts';

const game = findGame('Contra (USA).zip');

test.skipIf(!game)('Contra runs its attract mode, with music', { timeout: 30_000 }, async () => {
  const file = await extractRom(new Uint8Array(readFileSync(game!)));
  expect(parseRom(file)).toMatchObject({ mapper: 2, submapper: 2, mirroring: 'vertical', chrRamSize: 0x2000 });

  const nes = new Nes(file);
  const seen = new Set<number>();
  let loudest = 0;
  for (let frame = 0; frame < 1800; frame++) {
    nes.runFrame(0, 0, { video: true, audio: true });
    for (const sample of nes.samples) loudest = Math.max(loudest, Math.abs(sample));
    if (nes.cpu.jammed) expect.fail(`CPU jammed at $${nes.cpu.pc.toString(16)} on frame ${frame}`);
    if (frame % 60 === 0) seen.add(hash(nes.frame));
  }

  // Title, intro and demo levels: a hang would leave the same picture.
  expect(seen.size).toBeGreaterThan(20);
  expect(loudest).toBeGreaterThan(0.1);
  expect(loudest).toBeLessThan(1);
});

function hash(pixels: Uint16Array): number {
  let result = 0;
  for (const pixel of pixels) result = (Math.imul(result, 31) + pixel) | 0;
  return result;
}

import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parseRom } from '../src/core/rom.ts';
import { extractRom } from '../src/web/rom-file.ts';
import { checkAttractMode } from './helpers/attract-mode.ts';
import { findGame } from './helpers/files.ts';

const game = findGame('Battletoads-Double Dragon (USA).zip');

test.skipIf(!game)('Battletoads runs its attract mode, with music', { timeout: 30_000 }, async () => {
  const file = await extractRom(new Uint8Array(readFileSync(game!)));
  expect(parseRom(file)).toMatchObject({ mapper: 7, submapper: 2, chrRamSize: 0x2000 });
  // The title alone stays for 36 seconds.
  checkAttractMode(file, 4200);
});

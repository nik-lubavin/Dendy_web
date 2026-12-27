import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parseRom } from '../src/core/rom.ts';
import { extractRom } from '../src/web/rom-file.ts';
import { checkAttractMode } from './helpers/attract-mode.ts';
import { findGame } from './helpers/files.ts';

const game = findGame('Contra (USA).zip');

test.skipIf(!game)('Contra runs its attract mode, with music', { timeout: 30_000 }, async () => {
  const file = await extractRom(new Uint8Array(readFileSync(game!)));
  expect(parseRom(file)).toMatchObject({ mapper: 2, submapper: 2, mirroring: 'vertical', chrRamSize: 0x2000 });
  checkAttractMode(file, 1800);
});

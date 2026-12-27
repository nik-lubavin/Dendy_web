import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { extractRom } from '../src/web/rom-file.ts';
import { checkRollbacks } from './helpers/determinism.ts';
import { findGame } from './helpers/files.ts';

const game = findGame('Battletoads-Double Dragon (USA).zip');

test.skipIf(!game)('Battletoads: 10 000 frames with rollbacks end like a straight run', { timeout: 30_000 }, async () => {
  checkRollbacks(await extractRom(new Uint8Array(readFileSync(game!))), 10_000);
});

import { test } from 'vitest';
import { checkRollbacks } from './helpers/determinism.ts';
import { buildPadRom } from './helpers/pad-rom.ts';

test('10 000 frames with rollbacks end like a straight run', { timeout: 30_000 }, () => {
  checkRollbacks(buildPadRom(), 10_000);
});

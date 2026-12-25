import { expect, test } from 'vitest';
import { runWithResultCode } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  '1.Basics',
  '2.Details',
  '3.Timing',
  '4.Obscure',
  '5.Emulator',
])('sprite_overflow_tests: %s', (name) => {
  const { passed, details } = runWithResultCode(readTestRom(`sprite_overflow_tests/${name}.nes`));
  expect(passed, details).toBe(true);
});

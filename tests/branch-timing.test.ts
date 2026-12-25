import { expect, test } from 'vitest';
import { runWithResultCode } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  '1.Branch_Basics',
  '2.Backward_Branch',
  '3.Forward_Branch',
])('branch_timing_tests: %s', (name) => {
  const { passed, details } = runWithResultCode(readTestRom(`branch_timing_tests/${name}.nes`));
  expect(passed, details).toBe(true);
});

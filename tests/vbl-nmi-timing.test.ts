import { expect, test } from 'vitest';
import { runWithResultCode } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  '1.frame_basics',
  '2.vbl_timing',
  '3.even_odd_frames',
  '4.vbl_clear_timing',
  '5.nmi_suppression',
  '6.nmi_disable',
  '7.nmi_timing',
])('vbl_nmi_timing: %s', (name) => {
  const { passed, details } = runWithResultCode(readTestRom(`vbl_nmi_timing/${name}.nes`));
  expect(passed, details).toBe(true);
});

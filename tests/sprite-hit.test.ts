import { expect, test } from 'vitest';
import { runWithResultCode } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  '01.basics',
  '02.alignment',
  '03.corners',
  '04.flip',
  '05.left_clip',
  '06.right_edge',
  '07.screen_bottom',
  '08.double_height',
  '09.timing_basics',
  '10.timing_order',
  '11.edge_timing',
])('sprite_hit_tests_2005.10.05: %s', (name) => {
  const { passed, details } = runWithResultCode(readTestRom(`sprite_hit_tests_2005.10.05/${name}.nes`));
  expect(passed, details).toBe(true);
});

import { expect, test } from 'vitest';
import { runWithResultCode } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  'palette_ram',
  'sprite_ram',
  'vbl_clear_time',
  'vram_access',
])('blargg_ppu_tests_2005.09.15b: %s', (name) => {
  const { passed, details } = runWithResultCode(readTestRom(`blargg_ppu_tests_2005.09.15b/${name}.nes`), 0xf0);
  expect(passed, details).toBe(true);
});

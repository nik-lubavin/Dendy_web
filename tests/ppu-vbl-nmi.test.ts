import { expect, test } from 'vitest';
import { runWithStatusByte } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  '01-vbl_basics',
  '02-vbl_set_time',
  '03-vbl_clear_time',
  '04-nmi_control',
  '05-nmi_timing',
  '06-suppression',
  '07-nmi_on_timing',
  '08-nmi_off_timing',
  '09-even_odd_frames',
  '10-even_odd_timing',
])('ppu_vbl_nmi/rom_singles: %s', (name) => {
  const { passed, details } = runWithStatusByte(readTestRom(`ppu_vbl_nmi/rom_singles/${name}.nes`));
  expect(passed, details).toBe(true);
});

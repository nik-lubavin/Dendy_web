import { expect, test } from 'vitest';
import { runWithStatusByte } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  '01-basics',
  '02-implied',
  '03-immediate',
  '04-zero_page',
  '05-zp_xy',
  '06-absolute',
  '07-abs_xy',
  '08-ind_x',
  '09-ind_y',
  '10-branches',
  '11-stack',
  '12-jmp_jsr',
  '13-rts',
  '14-rti',
  '15-brk',
  '16-special',
])('instr_test-v5/rom_singles: %s', (name) => {
  const { passed, details } = runWithStatusByte(readTestRom(`instr_test-v5/rom_singles/${name}.nes`));
  expect(passed, details).toBe(true);
});

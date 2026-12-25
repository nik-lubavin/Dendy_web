import { expect, test } from 'vitest';
import { runWithStatusByte } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  'cpu_dummy_writes/cpu_dummy_writes_oam',
  'cpu_dummy_writes/cpu_dummy_writes_ppumem',
  'oam_read/oam_read',
  'oam_stress/oam_stress',
])('%s', (name) => {
  const { passed, details } = runWithStatusByte(readTestRom(`${name}.nes`));
  expect(passed, details).toBe(true);
});

// Known gap: unused register bits should fade to 0 within a second. No game is known to depend on it.
test.fails('ppu_open_bus/ppu_open_bus', () => {
  const { passed, details } = runWithStatusByte(readTestRom('ppu_open_bus/ppu_open_bus.nes'));
  expect(passed, details).toBe(true);
});

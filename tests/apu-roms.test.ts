import { describe, expect, test } from 'vitest';
import { Nes } from '../src/core/nes.ts';
import { runWithResultCode, runWithScreen, runWithStatusByte } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';

test.each([
  'apu_test/rom_singles/1-len_ctr',
  'apu_test/rom_singles/2-len_table',
  'apu_test/rom_singles/3-irq_flag',
  'apu_test/rom_singles/4-jitter',
  'apu_test/rom_singles/5-len_timing',
  'apu_test/rom_singles/6-irq_flag_timing',
  'apu_test/rom_singles/7-dmc_basics',
  'apu_test/rom_singles/8-dmc_rates',
  'cpu_exec_space/test_cpu_exec_space_apu',
  'cpu_interrupts_v2/rom_singles/1-cli_latency',
  'cpu_interrupts_v2/rom_singles/2-nmi_and_brk',
  'cpu_interrupts_v2/rom_singles/3-nmi_and_irq',
  'cpu_interrupts_v2/rom_singles/4-irq_and_dma',
  'cpu_interrupts_v2/rom_singles/5-branch_delays_irq',
  'instr_misc/rom_singles/04-dummy_reads_apu',
  'sprdma_and_dmc_dma/sprdma_and_dmc_dma',
  'sprdma_and_dmc_dma/sprdma_and_dmc_dma_512',
])('%s', (name) => {
  const { passed, details } = runWithStatusByte(readTestRom(`${name}.nes`));
  expect(passed, details).toBe(true);
});

test.each([
  '01.len_ctr',
  '02.len_table',
  '03.irq_flag',
  '04.clock_jitter',
  '05.len_timing_mode0',
  '06.len_timing_mode1',
  '07.irq_flag_timing',
  '08.irq_timing',
  '09.reset_timing',
  '10.len_halt_timing',
  '11.len_reload_timing',
])('blargg_apu_2005.07.30: %s', (name) => {
  const { passed, details } = runWithResultCode(readTestRom(`blargg_apu_2005.07.30/${name}.nes`), 0xf0);
  expect(passed, details).toBe(true);
});

describe('dmc_dma_during_read4', () => {
  const run = (name: string, end: RegExp) => runWithScreen(readTestRom(`dmc_dma_during_read4/${name}.nes`), end);

  test.each(['dma_2007_write', 'dma_4016_read', 'read_write_2007'])('%s', (name) => {
    expect(run(name, /Passed|Failed/)).toContain('Passed');
  });

  // The result depends on how the chips line up at power-on. The source lists the ones seen on consoles.
  test('dma_2007_read', () => {
    expect(run('dma_2007_read', /[0-9A-F]{8}/)).toMatch(/159A7A8F|5E3DF9C4/);
  });

  // Known gap: of two $2007 reads in a row the PPU ignores one. It has nothing to do with sound,
  // and no game is known to depend on it.
  test.fails('double_2007_read', () => {
    expect(run('double_2007_read', /[0-9A-F]{8}/)).toMatch(/85CFD627|F018C287|440EF923|E52F41A5/);
  });
});

/**
 * Each ROM plays a channel together with its opposite made by the DMC. If the volumes and the
 * way channels dampen each other are right, nothing is left between two reference beeps.
 */
test.each(['dmc', 'square', 'triangle'])('apu_mixer: %s cancels out', (name) => {
  const nes = new Nes(readTestRom(`apu_mixer/${name}.nes`));
  const loudness: number[] = [];
  while (nes.mapper.cpuRead(0x6000, 0) !== 0 || loudness.length < 60) {
    nes.runFrame(0, 0, { video: false, audio: true });
    loudness.push(Math.sqrt(nes.samples.reduce((sum, sample) => sum + sample ** 2, 0) / nes.samples.length));
    if (loudness.length > 1500) expect.fail('The test ROM did not finish');
  }
  // The first beep starts after 3.6 seconds, and the last one ends just before the ROM does.
  const isBeep = loudness.map((value, frame) => frame > 200 && value > 0.05);
  const firstEnd = isBeep.indexOf(false, isBeep.indexOf(true));
  const lastStart = isBeep.indexOf(true, firstEnd);
  expect(lastStart - firstEnd).toBeGreaterThan(300);
  const between = loudness.slice(firstEnd + 5, lastStart - 5);
  // The DMC has 128 levels, so it can only come close.
  expect(Math.max(...between)).toBeLessThan(0.1 * Math.max(...loudness.slice(200)));
});

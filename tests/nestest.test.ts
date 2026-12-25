import { expect, test } from 'vitest';
import { createMachine } from './helpers/machine.ts';
import { readTestRom } from './helpers/files.ts';

const LINE = /^(\w{4}) .* A:(\w\w) X:(\w\w) Y:(\w\w) P:(\w\w) SP:(\w\w) .*CYC:(\d+)$/;
const hex = (value: number, width = 2) => value.toString(16).toUpperCase().padStart(width, '0');

test('nestest: every instruction matches the reference log, cycles included', () => {
  const log = new TextDecoder().decode(readTestRom('other/nestest.log')).trim().split(/\r?\n/);
  const { cpu, bus } = createMachine(readTestRom('other/nestest.nes'));
  cpu.pc = 0xc000; // the automated mode, which needs no picture

  expect(log).toHaveLength(8991);
  log.forEach((line, index) => {
    const [, pc, a, x, y, p, sp, cycles] = LINE.exec(line)!;
    const expected = `${pc} A:${a} X:${x} Y:${y} P:${p} SP:${sp} CYC:${cycles}`;
    const actual =
      `${hex(cpu.pc, 4)} A:${hex(cpu.a)} X:${hex(cpu.x)} Y:${hex(cpu.y)} ` +
      `P:${hex(cpu.p)} SP:${hex(cpu.sp)} CYC:${cpu.cycles}`;
    if (actual !== expected) expect.fail(`line ${index + 1}: expected ${expected}, got ${actual}\n${line}`);
    cpu.step();
  });

  // The ROM's own verdict: error codes for documented and undocumented opcodes.
  expect([bus.ram[2], bus.ram[3]]).toEqual([0, 0]);
});

import { expect, test } from 'vitest';
import { createMachine } from './helpers/machine.ts';
import { readTestRom } from './helpers/files.ts';

const RUNNING = 0x80;
const MAX_FRAMES = 60 * 60;

/** blargg's ROMs report through $6000: a status byte, a signature, then text. */
function runBlargg(file: Uint8Array) {
  const { cpu, devices, mapper } = createMachine(file);
  const peek = (addr: number) => mapper.cpuRead(addr, 0);
  const started = () => peek(0x6001) === 0xde && peek(0x6002) === 0xb0 && peek(0x6003) === 0x61;

  while (!(started() && peek(0x6000) !== RUNNING)) {
    if (cpu.jammed) throw new Error(`CPU jammed at $${cpu.pc.toString(16)}`);
    if (devices.frames > MAX_FRAMES) throw new Error('The test ROM did not finish');
    cpu.step();
  }

  let text = '';
  for (let addr = 0x6004; peek(addr) !== 0; addr++) text += String.fromCharCode(peek(addr));
  return { status: peek(0x6000), text: text.trim() };
}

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
])('blargg instr_test-v5: %s', (name) => {
  const { status, text } = runBlargg(readTestRom(`instr_test-v5/rom_singles/${name}.nes`));
  expect(status, text).toBe(0);
});

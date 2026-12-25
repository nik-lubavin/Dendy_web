import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parseRom } from '../src/core/rom.ts';
import { extractRom } from '../src/web/rom-file.ts';
import { findGame } from './helpers/files.ts';
import { createMachine } from './helpers/machine.ts';

const game = findGame('Contra (USA).zip');

test.skipIf(!game)('Contra runs its attract mode without the PPU', async () => {
  const file = await extractRom(new Uint8Array(readFileSync(game!)));
  expect(parseRom(file)).toMatchObject({ mapper: 2, submapper: 2, mirroring: 'vertical', chrRamSize: 0x2000 });

  const { cpu, devices, mapper } = createMachine(file);
  const nmiHandler = mapper.cpuRead(0xfffa, 0) | (mapper.cpuRead(0xfffb, 0) << 8);
  let handled = 0;
  while (devices.frames < 1800) {
    cpu.step();
    if (cpu.jammed) expect.fail(`CPU jammed at $${cpu.pc.toString(16)} on frame ${devices.frames}`);
    if (cpu.pc === nmiHandler) handled++;
  }

  // The game does all its work in the NMI handler, so a hang or a crash stops the count.
  expect(handled).toBeGreaterThan(1700);
});

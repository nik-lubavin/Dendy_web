import { Bus } from '../../src/core/bus.ts';
import { Cpu } from '../../src/core/cpu.ts';
import { createMapper } from '../../src/core/mapper.ts';
import { parseRom } from '../../src/core/rom.ts';
import { StubDevices } from './stub-devices.ts';

/** A console without the PPU: enough to run code. */
export function createMachine(file: Uint8Array) {
  const mapper = createMapper(parseRom(file));
  const devices = new StubDevices();
  const bus = new Bus(mapper, devices);
  const cpu = new Cpu(bus);
  cpu.reset();
  return { cpu, bus, devices, mapper };
}

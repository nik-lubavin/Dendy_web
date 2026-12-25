import type { Controllers } from './controllers.ts';
import type { CpuBus } from './cpu.ts';
import type { Mapper } from './mapper.ts';
import type { Ppu } from './ppu.ts';

// The CPU touches the bus part-way through its cycle, so the PPU runs on both sides of the access.
const DOTS_BEFORE_ACCESS = 2;
const DOTS_AFTER_ACCESS = 1;

/** Decodes CPU addresses and keeps the PPU in step: every access is one CPU cycle, or three dots. */
export class Bus implements CpuBus {
  readonly ram = new Uint8Array(0x800);
  readonly irqLine = false;
  private openBus = 0;
  private readonly mapper: Mapper;
  private readonly ppu: Ppu;
  private readonly controllers: Controllers;

  constructor(mapper: Mapper, ppu: Ppu, controllers: Controllers) {
    this.mapper = mapper;
    this.ppu = ppu;
    this.controllers = controllers;
  }

  get nmiLine(): boolean {
    return this.ppu.nmiLine;
  }

  read(addr: number): number {
    this.ppu.run(DOTS_BEFORE_ACCESS);
    let value: number;
    if (addr < 0x2000) value = this.ram[addr & 0x7ff];
    else if (addr >= 0x4020) value = this.mapper.cpuRead(addr, this.openBus);
    else if (addr < 0x4000) value = this.ppu.readRegister(addr & 7);
    else if (addr === 0x4016 || addr === 0x4017) value = (this.openBus & 0xe0) | this.controllers.read(addr & 1);
    else value = this.openBus;
    this.openBus = value;
    this.ppu.run(DOTS_AFTER_ACCESS);
    return value;
  }

  write(addr: number, value: number): void {
    this.ppu.run(DOTS_BEFORE_ACCESS);
    this.openBus = value;
    if (addr < 0x2000) this.ram[addr & 0x7ff] = value;
    else if (addr >= 0x4020) this.mapper.cpuWrite(addr, value);
    else if (addr < 0x4000) this.ppu.writeRegister(addr & 7, value);
    else if (addr === 0x4016) this.controllers.write(value);
    this.ppu.run(DOTS_AFTER_ACCESS);
  }
}

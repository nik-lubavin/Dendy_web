import type { Controllers } from './controllers.ts';
import type { CpuBus } from './cpu.ts';
import type { Mapper } from './mapper.ts';
import type { Ppu } from './ppu.ts';

const DOTS_PER_CYCLE = 3;
/** The CPU touches registers part-way through its cycle. */
const DOTS_BEFORE_ACCESS = 2;

/** Connects the CPU to the other chips and keeps them in step. */
export class Bus implements CpuBus {
  readonly ram = new Uint8Array(0x800);
  readonly prg: Uint8Array;
  readonly prgBanks: Int32Array;
  readonly irqLine = false;
  private readonly mapper: Mapper;
  private readonly ppu: Ppu;
  private readonly controllers: Controllers;

  constructor(mapper: Mapper, ppu: Ppu, controllers: Controllers) {
    this.prg = mapper.prg;
    this.prgBanks = mapper.prgBanks;
    this.mapper = mapper;
    this.ppu = ppu;
    this.controllers = controllers;
  }

  get nmiLine(): boolean {
    return this.ppu.nmiLine;
  }

  addTime(cycles: number): void {
    this.ppu.advance(cycles * DOTS_PER_CYCLE);
  }

  run(): number {
    this.ppu.catchUp();
    return Math.ceil(this.ppu.dotsToEvent / DOTS_PER_CYCLE);
  }

  read(addr: number, openBus: number): number {
    if (addr < 0x4000) {
      this.ppu.advance(DOTS_BEFORE_ACCESS);
      const value = this.ppu.readRegister(addr & 7);
      this.ppu.advance(-DOTS_BEFORE_ACCESS);
      return value;
    }
    if (addr === 0x4016 || addr === 0x4017) return (openBus & 0xe0) | this.controllers.read(addr & 1);
    return addr < 0x4020 ? openBus : this.mapper.cpuRead(addr, openBus);
  }

  write(addr: number, value: number): void {
    if (addr < 0x4000) {
      this.ppu.advance(DOTS_BEFORE_ACCESS);
      this.ppu.writeRegister(addr & 7, value);
      this.ppu.advance(-DOTS_BEFORE_ACCESS);
    } else if (addr >= 0x8000) {
      // The write may switch graphics banks or mirroring.
      this.ppu.advance(DOTS_BEFORE_ACCESS);
      this.ppu.catchUp();
      this.mapper.cpuWrite(addr, value);
      this.ppu.advance(-DOTS_BEFORE_ACCESS);
    } else if (addr >= 0x4020) {
      this.mapper.cpuWrite(addr, value);
    } else if (addr === 0x4016) {
      this.controllers.write(value);
    }
  }
}

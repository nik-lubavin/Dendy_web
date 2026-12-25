import type { Apu } from './apu.ts';
import type { Controllers } from './controllers.ts';
import type { CpuBus } from './cpu.ts';
import type { Mapper } from './mapper.ts';
import type { Ppu } from './ppu.ts';

const DOTS_PER_CYCLE = 3;
/** The CPU touches registers part-way through its cycle. */
const DOTS_BEFORE_ACCESS = 2;

const APU_STATUS = 0x4015;
const PAD_1 = 0x4016;
const PAD_2 = 0x4017;
/** Shares its address with the second pad: one is for writing, the other for reading. */
const FRAME_COUNTER = 0x4017;

/** Connects the CPU to the other chips and keeps them in step. */
export class Bus implements CpuBus {
  readonly ram = new Uint8Array(0x800);
  readonly prg: Uint8Array;
  readonly prgBanks: Int32Array;
  private readonly mapper: Mapper;
  private readonly ppu: Ppu;
  private readonly apu: Apu;
  private readonly controllers: Controllers;

  constructor(mapper: Mapper, ppu: Ppu, apu: Apu, controllers: Controllers) {
    this.prg = mapper.prg;
    this.prgBanks = mapper.prgBanks;
    this.mapper = mapper;
    this.ppu = ppu;
    this.apu = apu;
    this.controllers = controllers;
  }

  get nmiLine(): boolean {
    return this.ppu.nmiLine;
  }

  get irqLine(): boolean {
    return this.apu.irqLine;
  }

  get sampleAddress(): number {
    return this.apu.sampleAddress;
  }

  receiveSample(value: number): void {
    this.apu.receiveSample(value);
  }

  addTime(cycles: number): void {
    this.ppu.advance(cycles * DOTS_PER_CYCLE);
    this.apu.advance(cycles);
  }

  run(): number {
    return Math.min(Math.ceil(this.ppu.run() / DOTS_PER_CYCLE), this.apu.run());
  }

  read(addr: number, openBus: number): number {
    if (addr < 0x4000) {
      this.ppu.advance(DOTS_BEFORE_ACCESS);
      const value = this.ppu.readRegister(addr & 7);
      this.ppu.advance(-DOTS_BEFORE_ACCESS);
      return value;
    }
    if (addr === PAD_1 || addr === PAD_2) return (openBus & 0xe0) | this.controllers.read(addr & 1);
    if (addr === APU_STATUS) {
      this.apu.advance(1);
      const value = this.apu.readStatus() | (openBus & 0x20);
      this.apu.advance(-1);
      return value;
    }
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
    } else if (addr === PAD_1) {
      this.controllers.write(value);
    } else if (addr < 0x4014 || addr === APU_STATUS || addr === FRAME_COUNTER) {
      this.apu.advance(1);
      this.apu.writeRegister(addr, value);
      this.apu.advance(-1);
    }
  }
}

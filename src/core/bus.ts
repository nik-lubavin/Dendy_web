import type { CpuBus } from './cpu.ts';
import type { Mapper } from './mapper.ts';

/** Chips behind the $2000-$401F registers, and the clock that drives them. */
export interface Devices {
  /** True while the NMI output is asserted. */
  readonly nmiLine: boolean;
  /** True while any interrupt source is asserted. */
  readonly irqLine: boolean;
  /** Advances by one CPU cycle. */
  tick(): void;
  readRegister(addr: number, openBus: number): number;
  writeRegister(addr: number, value: number): void;
}

/** Decodes CPU addresses. Every access takes exactly one CPU cycle. */
export class Bus implements CpuBus {
  readonly ram = new Uint8Array(0x800);
  private openBus = 0;
  private readonly mapper: Mapper;
  private readonly devices: Devices;

  constructor(mapper: Mapper, devices: Devices) {
    this.mapper = mapper;
    this.devices = devices;
  }

  get nmiLine(): boolean {
    return this.devices.nmiLine;
  }

  get irqLine(): boolean {
    return this.devices.irqLine;
  }

  read(addr: number): number {
    this.devices.tick();
    let value: number;
    if (addr < 0x2000) value = this.ram[addr & 0x7ff];
    else if (addr < 0x4020) value = this.devices.readRegister(addr, this.openBus);
    else value = this.mapper.cpuRead(addr, this.openBus);
    this.openBus = value;
    return value;
  }

  write(addr: number, value: number): void {
    this.devices.tick();
    this.openBus = value;
    if (addr < 0x2000) this.ram[addr & 0x7ff] = value;
    else if (addr < 0x4020) this.devices.writeRegister(addr, value);
    else this.mapper.cpuWrite(addr, value);
  }
}

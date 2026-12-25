import type { Devices } from '../../src/core/bus.ts';

const CYCLES_PER_FRAME = 29781;
const VBLANK_CYCLES = 2273;

/** Stands in for the PPU: no picture, only the vblank flag and NMI at the NTSC rate. */
export class StubDevices implements Devices {
  irqLine = false;
  frames = 0;
  nmiEnabled = false;
  /** Registers written at least once. */
  readonly written = new Set<number>();
  private cycle = 0;
  private vblank = false;

  get nmiLine(): boolean {
    return this.vblank && this.nmiEnabled;
  }

  tick(): void {
    this.cycle++;
    if (this.cycle === CYCLES_PER_FRAME) {
      this.cycle = 0;
      this.vblank = true;
      this.frames++;
    } else if (this.cycle === VBLANK_CYCLES) {
      this.vblank = false;
    }
  }

  readRegister(addr: number, openBus: number): number {
    if (addr < 0x4000 && (addr & 7) === 2) {
      const status = this.vblank ? 0x80 : 0;
      this.vblank = false;
      return status;
    }
    return addr === 0x4016 || addr === 0x4017 ? 0x40 : openBus;
  }

  writeRegister(addr: number, value: number): void {
    const register = addr < 0x4000 ? 0x2000 | (addr & 7) : addr;
    this.written.add(register);
    if (register === 0x2000) this.nmiEnabled = (value & 0x80) !== 0;
  }
}

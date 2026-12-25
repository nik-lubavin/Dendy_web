import type { StateVisitor } from './state.ts';

/** Bits of a pad state, in the order the console reads them. */
export const Button = {
  A: 0x01,
  B: 0x02,
  Select: 0x04,
  Start: 0x08,
  Up: 0x10,
  Down: 0x20,
  Left: 0x40,
  Right: 0x80,
} as const;

/** Two standard pads: shift registers behind $4016 and $4017. */
export class Controllers {
  /** Buttons held right now, one byte per pad. */
  readonly pads = new Uint8Array(2);
  private readonly shift = new Uint8Array(2);
  private strobe = false;

  write(value: number): void {
    this.strobe = (value & 1) !== 0;
    if (this.strobe) this.latch();
  }

  /** The next button of a pad, in bit 0. After all eight, official pads return 1. */
  read(port: number): number {
    if (this.strobe) this.latch();
    const bit = this.shift[port] & 1;
    this.shift[port] = (this.shift[port] >> 1) | 0x80;
    return bit;
  }

  visitState(state: StateVisitor): void {
    state.bytes(this.pads);
    state.bytes(this.shift);
    this.strobe = state.flag(this.strobe);
  }

  private latch(): void {
    this.shift.set(this.pads);
  }
}

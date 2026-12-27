import { type Mirroring, type Rom, RomFormatError } from './rom.ts';
import type { StateVisitor } from './state.ts';

export function createMapper(rom: Rom): Mapper {
  switch (rom.mapper) {
    case 0:
      return new Nrom(rom);
    case 2:
      return new Uxrom(rom);
    case 7:
      return new Axrom(rom);
    default:
      throw new RomFormatError(`Mapper ${rom.mapper} is not supported yet`);
  }
}

/** Offsets into the PPU's nametable memory for the four screens. */
const NAMETABLES: Record<Mirroring, readonly number[]> = {
  horizontal: [0x000, 0x000, 0x400, 0x400],
  vertical: [0x000, 0x400, 0x000, 0x400],
  'four-screen': [0x000, 0x400, 0x800, 0xc00],
};
const NAMETABLE_SIZE = 0x400;

/** A cartridge board: decides which memory the CPU and the PPU see at each address. */
export abstract class Mapper {
  /** Program ROM. */
  readonly prg: Uint8Array;
  /** Offsets into `prg` for each 8 KiB of $8000-$FFFF. The CPU reads through these directly. */
  readonly prgBanks = new Int32Array(4);
  /** Pattern memory, ROM or RAM. */
  readonly chr: Uint8Array;
  readonly chrWritable: boolean;
  /** Offsets into `chr` for each 1 KiB of $0000-$1FFF. The PPU reads through these directly. */
  readonly chrBanks = new Int32Array(8);
  /** Offsets into nametable memory for $2000, $2400, $2800 and $2C00. */
  readonly nametables = new Int32Array(4);

  protected readonly prgRam: Uint8Array;

  constructor(rom: Rom) {
    this.prg = rom.prg;
    this.prgRam = new Uint8Array(rom.prgRamSize);
    this.mapPrg(0, 4, 0);
    this.chrWritable = rom.chr.length === 0;
    this.chr = this.chrWritable ? new Uint8Array(rom.chrRamSize) : rom.chr;
    for (let i = 0; i < 8; i++) this.chrBanks[i] = (i * 0x400) % this.chr.length;
    this.nametables.set(NAMETABLES[rom.mirroring]);
  }

  /** $4020-$FFFF. `openBus` is what the CPU sees when no chip answers. */
  cpuRead(addr: number, openBus: number): number {
    if (addr >= 0x8000) return this.prg[this.prgBanks[(addr >> 13) & 3] + (addr & 0x1fff)];
    if (addr >= 0x6000 && this.prgRam.length > 0) return this.prgRam[(addr - 0x6000) % this.prgRam.length];
    return openBus;
  }

  cpuWrite(addr: number, value: number): void {
    if (addr >= 0x8000) this.writeRegister(addr, value);
    else if (addr >= 0x6000 && this.prgRam.length > 0) this.prgRam[(addr - 0x6000) % this.prgRam.length] = value;
  }

  /** Boards with registers of their own add them here. */
  visitState(state: StateVisitor): void {
    state.ints(this.prgBanks);
    state.ints(this.chrBanks);
    state.ints(this.nametables);
    state.bytes(this.prgRam);
    if (this.chrWritable) state.bytes(this.chr);
  }

  /** Maps `count` 8 KiB slots, starting at `slot`, to consecutive ROM from `offset` on. */
  protected mapPrg(slot: number, count: number, offset: number): void {
    for (let i = 0; i < count; i++) this.prgBanks[slot + i] = (offset + i * 0x2000) % this.prg.length;
  }

  protected abstract writeRegister(addr: number, value: number): void;
}

/** Mapper 0: 16 or 32 KiB of fixed PRG. */
class Nrom extends Mapper {
  protected writeRegister(): void {}
}

/** Mapper 2: a switchable 16 KiB bank at $8000, the last bank fixed at $C000. */
class Uxrom extends Mapper {
  private readonly hasBusConflicts: boolean;

  constructor(rom: Rom) {
    super(rom);
    this.hasBusConflicts = rom.submapper === 2;
    this.mapPrg(2, 2, rom.prg.length - 0x4000);
  }

  protected writeRegister(addr: number, value: number): void {
    // Without address decoding the ROM drives the bus too, and zero bits win.
    const bank = this.hasBusConflicts ? value & this.cpuRead(addr, 0) : value;
    this.mapPrg(0, 2, bank * 0x4000);
  }
}

/** Mapper 7: switches all 32 KiB at $8000 at once, and picks the one nametable that fills all four screens. */
class Axrom extends Mapper {
  private readonly hasBusConflicts: boolean;

  constructor(rom: Rom) {
    super(rom);
    this.hasBusConflicts = rom.submapper === 2;
    this.nametables.fill(0);
  }

  protected writeRegister(addr: number, value: number): void {
    const bits = this.hasBusConflicts ? value & this.cpuRead(addr, 0) : value;
    this.mapPrg(0, 4, (bits & 0x07) * 0x8000);
    this.nametables.fill(bits & 0x10 ? NAMETABLE_SIZE : 0);
  }
}

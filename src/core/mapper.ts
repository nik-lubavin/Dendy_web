import { type Mirroring, type Rom, RomFormatError } from './rom.ts';

export function createMapper(rom: Rom): Mapper {
  switch (rom.mapper) {
    case 0:
      return new Nrom(rom);
    case 2:
      return new Uxrom(rom);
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

/** A cartridge board: decides which memory the CPU and the PPU see at each address. */
export abstract class Mapper {
  /** Pattern memory, ROM or RAM. */
  readonly chr: Uint8Array;
  readonly chrWritable: boolean;
  /** Offsets into `chr` for each 1 KiB of $0000-$1FFF. The PPU reads through these directly. */
  readonly chrBanks = new Int32Array(8);
  /** Offsets into nametable memory for $2000, $2400, $2800 and $2C00. */
  readonly nametables = new Int32Array(4);

  protected readonly prg: Uint8Array;
  protected readonly prgRam: Uint8Array;

  constructor(rom: Rom) {
    this.prg = rom.prg;
    this.prgRam = new Uint8Array(rom.prgRamSize);
    this.chrWritable = rom.chr.length === 0;
    this.chr = this.chrWritable ? new Uint8Array(rom.chrRamSize) : rom.chr;
    for (let i = 0; i < 8; i++) this.chrBanks[i] = (i * 0x400) % this.chr.length;
    this.nametables.set(NAMETABLES[rom.mirroring]);
  }

  /** $4020-$FFFF. `openBus` is what the CPU sees when no chip answers. */
  cpuRead(addr: number, openBus: number): number {
    if (addr >= 0x8000) return this.readPrg(addr);
    if (addr >= 0x6000 && this.prgRam.length > 0) return this.prgRam[(addr - 0x6000) % this.prgRam.length];
    return openBus;
  }

  cpuWrite(addr: number, value: number): void {
    if (addr >= 0x8000) this.writeRegister(addr, value);
    else if (addr >= 0x6000 && this.prgRam.length > 0) this.prgRam[(addr - 0x6000) % this.prgRam.length] = value;
  }

  protected abstract readPrg(addr: number): number;
  protected abstract writeRegister(addr: number, value: number): void;
}

/** Mapper 0: 16 or 32 KiB of fixed PRG. */
class Nrom extends Mapper {
  protected readPrg(addr: number): number {
    return this.prg[(addr - 0x8000) % this.prg.length];
  }

  protected writeRegister(): void {}
}

/** Mapper 2: a switchable 16 KiB bank at $8000, the last bank fixed at $C000. */
class Uxrom extends Mapper {
  private bank = 0;
  private readonly bankCount: number;
  private readonly lastBankOffset: number;
  private readonly hasBusConflicts: boolean;

  constructor(rom: Rom) {
    super(rom);
    this.bankCount = rom.prg.length >> 14;
    this.lastBankOffset = rom.prg.length - 0x4000;
    this.hasBusConflicts = rom.submapper === 2;
  }

  protected readPrg(addr: number): number {
    const base = addr < 0xc000 ? this.bank << 14 : this.lastBankOffset;
    return this.prg[base + (addr & 0x3fff)];
  }

  protected writeRegister(addr: number, value: number): void {
    // Without address decoding the ROM drives the bus too, and zero bits win.
    const latched = this.hasBusConflicts ? value & this.readPrg(addr) : value;
    this.bank = latched % this.bankCount;
  }
}

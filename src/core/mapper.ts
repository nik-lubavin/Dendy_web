import { type Rom, RomFormatError } from './rom.ts';

/** The CPU side of a cartridge: everything in $4020-$FFFF. */
export interface Mapper {
  /** `openBus` is what the CPU sees when no chip answers. */
  cpuRead(addr: number, openBus: number): number;
  cpuWrite(addr: number, value: number): void;
}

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

abstract class BaseMapper implements Mapper {
  protected readonly prg: Uint8Array;
  protected readonly prgRam: Uint8Array;

  constructor(rom: Rom) {
    this.prg = rom.prg;
    this.prgRam = new Uint8Array(rom.prgRamSize);
  }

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
class Nrom extends BaseMapper {
  protected readPrg(addr: number): number {
    return this.prg[(addr - 0x8000) % this.prg.length];
  }

  protected writeRegister(): void {}
}

/** Mapper 2: a switchable 16 KiB bank at $8000, the last bank fixed at $C000. */
class Uxrom extends BaseMapper {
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

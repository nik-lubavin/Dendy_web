export type Mirroring = 'horizontal' | 'vertical' | 'four-screen';

export interface Rom {
  mapper: number;
  submapper: number;
  mirroring: Mirroring;
  hasBattery: boolean;
  prg: Uint8Array;
  /** Empty when the cartridge uses CHR-RAM. */
  chr: Uint8Array;
  prgRamSize: number;
  chrRamSize: number;
}

export class RomFormatError extends Error {
  override name = 'RomFormatError';
}

const HEADER_SIZE = 16;
const TRAINER_SIZE = 512;
const PRG_UNIT = 0x4000;
const CHR_UNIT = 0x2000;

/** Parses an iNES or NES 2.0 image. */
export function parseRom(file: Uint8Array): Rom {
  if (file.length < HEADER_SIZE || file[0] !== 0x4e || file[1] !== 0x45 || file[2] !== 0x53 || file[3] !== 0x1a) {
    throw new RomFormatError('Not an iNES file: the "NES" signature is missing');
  }

  const flags6 = file[6];
  const flags7 = file[7];
  const isNes2 = (flags7 & 0x0c) === 0x08;
  // Old dumping tools wrote text such as "DiskDude!" over bytes 7-15, which corrupts the high mapper bits.
  const hasGarbage = !isNes2 && (file[12] | file[13] | file[14] | file[15]) !== 0;

  let mapper = flags6 >> 4;
  if (!hasGarbage) mapper |= flags7 & 0xf0;
  let submapper = 0;
  let prgSize = file[4] * PRG_UNIT;
  let chrSize = file[5] * CHR_UNIT;
  let prgRamSize = PRG_RAM_DEFAULT;
  let chrRamSize = chrSize === 0 ? CHR_UNIT : 0;

  if (isNes2) {
    mapper |= (file[8] & 0x0f) << 8;
    submapper = file[8] >> 4;
    prgSize = nes2RomSize(file[4], file[9] & 0x0f, PRG_UNIT);
    chrSize = nes2RomSize(file[5], file[9] >> 4, CHR_UNIT);
    prgRamSize = nes2RamSize(file[10] & 0x0f) + nes2RamSize(file[10] >> 4);
    chrRamSize = nes2RamSize(file[11] & 0x0f) + nes2RamSize(file[11] >> 4);
  }

  if (prgSize === 0) throw new RomFormatError('The ROM has no program code');
  if (chrSize === 0 && chrRamSize === 0) throw new RomFormatError('The ROM has no graphics memory');

  const prgStart = HEADER_SIZE + (flags6 & 0x04 ? TRAINER_SIZE : 0);
  const chrStart = prgStart + prgSize;
  if (file.length < chrStart + chrSize) {
    throw new RomFormatError(`The ROM is truncated: expected ${chrStart + chrSize} bytes, got ${file.length}`);
  }

  return {
    mapper,
    submapper,
    mirroring: flags6 & 0x08 ? 'four-screen' : flags6 & 0x01 ? 'vertical' : 'horizontal',
    hasBattery: (flags6 & 0x02) !== 0,
    prg: file.slice(prgStart, chrStart),
    chr: file.slice(chrStart, chrStart + chrSize),
    prgRamSize,
    chrRamSize,
  };
}

/** iNES 1.0 cannot say how much PRG-RAM there is, so everyone assumes 8 KiB. */
const PRG_RAM_DEFAULT = 0x2000;

function nes2RomSize(low: number, high: number, unit: number): number {
  if (high < 0x0f) return ((high << 8) | low) * unit;
  return 2 ** (low >> 2) * ((low & 3) * 2 + 1);
}

function nes2RamSize(shift: number): number {
  return shift === 0 ? 0 : 64 << shift;
}

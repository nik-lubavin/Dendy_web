import { deflateRawSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { createMapper, type Mapper } from '../src/core/mapper.ts';
import { parseRom } from '../src/core/rom.ts';
import { extractRom } from '../src/web/rom-file.ts';
import { buildRom } from './helpers/rom-builder.ts';

describe('parseRom', () => {
  test('reads an iNES header', () => {
    const file = buildRom({ mapper: 2, prgBanks: 8 });
    file[6] |= 0x03;
    expect(parseRom(file)).toMatchObject({
      mapper: 2,
      mirroring: 'vertical',
      hasBattery: true,
      prgRamSize: 0x2000,
      chrRamSize: 0x2000,
    });
  });

  test('reads a NES 2.0 header', () => {
    const file = buildRom({ mapper: 2, submapper: 2, prgBanks: 8, nes2: true });
    expect(parseRom(file)).toMatchObject({ mapper: 2, submapper: 2, prgRamSize: 0, chrRamSize: 0x2000 });
  });

  test('ignores the high mapper bits when an old tool left text in the header', () => {
    const file = buildRom({ mapper: 2 });
    file.set(new TextEncoder().encode('DiskDude!'), 7);
    expect(parseRom(file).mapper).toBe(2);
  });

  test('rejects files that are not ROMs or are cut short', () => {
    expect(() => parseRom(new Uint8Array(100))).toThrow('signature');
    expect(() => parseRom(buildRom().slice(0, -1))).toThrow('truncated');
  });

  test('names a mapper that is not supported', () => {
    expect(() => createMapper(parseRom(buildRom({ mapper: 5 })))).toThrow('Mapper 5');
  });
});

describe('UxROM', () => {
  function create(submapper: number) {
    const file = buildRom({ mapper: 2, submapper, prgBanks: 8, nes2: true });
    for (let bank = 0; bank < 8; bank++) file[16 + bank * 0x4000] = bank;
    file[16 + 7 * 0x4000 + 1] = 0x03; // $C001
    file[16 + 7 * 0x4000 + 2] = 0xff; // $C002
    return createMapper(parseRom(file));
  }

  test('switches the bank at $8000 and keeps the last one at $C000', () => {
    const mapper = create(2);
    expect([mapper.cpuRead(0x8000, 0), mapper.cpuRead(0xc000, 0)]).toEqual([0, 7]);
    mapper.cpuWrite(0xc002, 5);
    expect([mapper.cpuRead(0x8000, 0), mapper.cpuRead(0xc000, 0)]).toEqual([5, 7]);
  });

  test('has bus conflicts only in submapper 2', () => {
    const [without, withConflicts] = [create(1), create(2)];
    without.cpuWrite(0xc001, 6);
    withConflicts.cpuWrite(0xc001, 6);
    expect(without.cpuRead(0x8000, 0)).toBe(6);
    expect(withConflicts.cpuRead(0x8000, 0)).toBe(6 & 3);
  });
});

describe('AxROM', () => {
  function create(submapper: number, prgBanks = 16) {
    const file = buildRom({ mapper: 7, submapper, prgBanks, nes2: true });
    // Each 32 KiB bank has its number in its first and last byte, and all bits set at $8001.
    for (let bank = 0; bank < prgBanks / 2; bank++) {
      const start = 16 + bank * 0x8000;
      file[start] = file[start + 0x7fff] = bank;
      file[start + 1] = 0xff;
    }
    return createMapper(parseRom(file));
  }
  const banks = (mapper: Mapper) => [mapper.cpuRead(0x8000, 0), mapper.cpuRead(0xffff, 0)];

  test('switches all of $8000-$FFFF at once', () => {
    const mapper = create(2);
    expect(banks(mapper)).toEqual([0, 0]);
    mapper.cpuWrite(0x8001, 5);
    expect(banks(mapper)).toEqual([5, 5]);
  });

  test('repeats a smaller ROM', () => {
    const mapper = create(2, 8);
    mapper.cpuWrite(0x8001, 6);
    expect(banks(mapper)).toEqual([2, 2]);
  });

  test('shows one nametable on all four screens, whatever the header says', () => {
    const mapper = create(2);
    expect([...mapper.nametables]).toEqual([0, 0, 0, 0]);
    mapper.cpuWrite(0x8001, 0x13);
    expect([...mapper.nametables]).toEqual([0x400, 0x400, 0x400, 0x400]);
    expect(banks(mapper)).toEqual([3, 3]);
    mapper.cpuWrite(0x8001, 0x03);
    expect([...mapper.nametables]).toEqual([0, 0, 0, 0]);
  });

  test('has bus conflicts only in submapper 2', () => {
    const [without, withConflicts] = [create(1), create(2)];
    for (const mapper of [without, withConflicts]) {
      mapper.cpuWrite(0x8001, 3);
      mapper.cpuWrite(0x8000, 6);
    }
    expect(banks(without)).toEqual([6, 6]);
    expect(banks(withConflicts)).toEqual([6 & 3, 6 & 3]);
  });
});

describe('extractRom', () => {
  function zip(name: string, data: Uint8Array, declaredSize = data.length): Uint8Array<ArrayBuffer> {
    const body = deflateRawSync(data);
    const fields = Buffer.alloc(26); // from "version needed" to "extra length", shared by both headers
    fields.writeUInt16LE(8, 4);
    fields.writeUInt32LE(body.length, 14);
    fields.writeUInt32LE(declaredSize, 18);
    fields.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), fields, Buffer.from(name), body]);
    const central = Buffer.concat([Buffer.from('PK\x01\x02\0\0'), fields, Buffer.alloc(14), Buffer.from(name)]);
    const end = Buffer.alloc(22);
    end.write('PK\x05\x06');
    end.writeUInt32LE(local.length, 16);
    return new Uint8Array(Buffer.concat([local, central, end]));
  }

  test('returns a plain ROM unchanged', async () => {
    const rom = buildRom();
    expect(await extractRom(rom)).toBe(rom);
  });

  test('finds the ROM in an archive', async () => {
    const rom = buildRom();
    expect(await extractRom(zip('Game.NES', rom))).toEqual(rom);
  });

  test('rejects archives without a ROM, damaged ones and ones that lie about the size', async () => {
    const archive = zip('game.nes', buildRom());
    await expect(extractRom(zip('readme.txt', new Uint8Array(4)))).rejects.toThrow('no .nes file');
    await expect(extractRom(archive.slice(0, 40))).rejects.toThrow('damaged');
    await expect(extractRom(zip('game.nes', buildRom(), 100))).rejects.toThrow('damaged');
  });
});

interface Options {
  mapper?: number;
  submapper?: number;
  prgBanks?: number;
  nes2?: boolean;
}

/** An image with a zero-filled PRG and CHR-RAM. */
export function buildRom({ mapper = 0, submapper = 0, prgBanks = 1, nes2 = false }: Options = {}): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(16 + prgBanks * 0x4000);
  file.set([0x4e, 0x45, 0x53, 0x1a, prgBanks, 0, (mapper & 0x0f) << 4, (mapper & 0xf0) | (nes2 ? 0x08 : 0)]);
  if (nes2) file.set([(submapper << 4) | (mapper >> 8), 0, 0, 0x07], 8);
  return file;
}

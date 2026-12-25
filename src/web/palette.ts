/** The 64 colours of the NTSC PPU as RGB, 16 per row. */
const COLORS = [
  0x626262, 0x001fb2, 0x2404c8, 0x5200b2, 0x730076, 0x800024, 0x730b00, 0x522800,
  0x244400, 0x005700, 0x005c00, 0x005324, 0x003c76, 0x000000, 0x000000, 0x000000,
  0xababab, 0x0d57ff, 0x4b30ff, 0x8a13ff, 0xbc08d6, 0xd21269, 0xc72e00, 0x9d5400,
  0x607b00, 0x209800, 0x00a300, 0x009942, 0x007db4, 0x000000, 0x000000, 0x000000,
  0xffffff, 0x53aeff, 0x9085ff, 0xd365ff, 0xff57ff, 0xff5dcf, 0xff7757, 0xfa9e00,
  0xbdc700, 0x7ae700, 0x43f611, 0x26ef7e, 0x2cd5f6, 0x4e4e4e, 0x000000, 0x000000,
  0xffffff, 0xb6e1ff, 0xced1ff, 0xe9c3ff, 0xffbcff, 0xffbdf4, 0xffc6c3, 0xffd59a,
  0xe9e681, 0xcef481, 0xb6fb9a, 0xa9fac3, 0xa9f0f4, 0xb8b8b8, 0x000000, 0x000000,
];

const DIMMED = 0.75;

/** RGBA bytes for every value of `Ppu.frame`: 6 colour bits, then emphasis of red, green and blue. */
export const RGBA = new Uint8ClampedArray(512 * 4);

for (let pixel = 0; pixel < 512; pixel++) {
  const color = COLORS[pixel & 0x3f];
  const emphasis = pixel >> 6;
  for (let channel = 0; channel < 3; channel++) {
    const level = (color >> (16 - channel * 8)) & 0xff;
    // Emphasising a colour really means dimming the other ones.
    const dimmed = (emphasis & ~(1 << channel)) !== 0;
    RGBA[pixel * 4 + channel] = dimmed ? level * DIMMED : level;
  }
  RGBA[pixel * 4 + 3] = 0xff;
}

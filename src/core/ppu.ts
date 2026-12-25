import type { Mapper } from './mapper.ts';
import type { Timing } from './region.ts';

export const SCREEN_WIDTH = 256;
export const SCREEN_HEIGHT = 240;

const LAST_DOT = 340;

// PPUCTRL
const CTRL_INCREMENT_32 = 0x04;
const CTRL_SPRITE_TABLE = 0x08;
const CTRL_BACKGROUND_TABLE = 0x10;
const CTRL_TALL_SPRITES = 0x20;
const CTRL_NMI = 0x80;

// PPUMASK
const MASK_GREYSCALE = 0x01;
const MASK_BACKGROUND_LEFT = 0x02;
const MASK_SPRITES_LEFT = 0x04;
const MASK_BACKGROUND = 0x08;
const MASK_SPRITES = 0x10;

// PPUSTATUS
const STATUS_OVERFLOW = 0x20;
const STATUS_SPRITE0_HIT = 0x40;
const STATUS_VBLANK = 0x80;

// Scroll bits of `v` and `t`: yyy NN YYYYY XXXXX
const SCROLL_X_BITS = 0x041f;
const SCROLL_Y_BITS = 0x7be0;

// Pixels in `spriteLine`: bits 0-3 are the palette entry
const SPRITE_BEHIND = 0x20;
const SPRITE_ZERO = 0x40;

/** Spreads the bits of a pattern byte over eight nibbles, the leftmost pixel in the top one. */
const SPREAD = Int32Array.from({ length: 256 }, (_, byte) => {
  let nibbles = 0;
  for (let bit = 0; bit < 8; bit++) if (byte & (1 << bit)) nibbles |= 1 << (bit * 4);
  return nibbles;
});

/** Ricoh 2C02, emulated dot by dot. */
export class Ppu {
  /** 6 bits of colour with the 3 emphasis bits above them. */
  readonly frame = new Uint16Array(SCREEN_WIDTH * SCREEN_HEIGHT);
  /** Frames finished so far; grows by one at the start of vblank. */
  frameCount = 0;
  nmiLine = false;
  /** Turns off drawing to `frame`. Everything a game can observe still happens. */
  videoEnabled = true;

  /** The next dot to run. */
  line = 0;
  dot = 0;

  private readonly vram = new Uint8Array(0x1000);
  private readonly palette = new Uint8Array(0x20);
  private readonly oam = new Uint8Array(0x100);

  private ctrl = 0;
  private mask = 0;
  private status = 0;
  private oamAddr = 0;
  /** The last value on the PPU's own data bus, seen in unused register bits. */
  private latch = 0;
  private readBuffer = 0;
  private rendering = false;
  private suppressVblank = false;
  private oddFrame = false;

  // Scroll registers, in the usual "loopy" naming
  private v = 0;
  private t = 0;
  private fineX = 0;
  private secondWrite = false;

  // Background pipeline: the tile under the beam, the one after it, and the one being fetched
  private currentTile = 0;
  private nextTile = 0;
  private fetchedName = 0;
  private fetchedAttribute = 0;
  private fetchedLow = 0;

  // Sprites found on this line, to be drawn on the next one
  private readonly found = new Uint8Array(8);
  private foundCount = 0;
  private overflowDot = 0;
  // Sprites on the line being drawn
  private readonly spriteLine = new Uint8Array(SCREEN_WIDTH);
  private hasSprites = false;
  private hasSpriteZero = false;

  private readonly mapper: Mapper;
  private readonly timing: Timing;
  private readonly preRenderLine: number;

  constructor(mapper: Mapper, timing: Timing) {
    this.mapper = mapper;
    this.timing = timing;
    this.preRenderLine = timing.scanlines - 1;
  }

  run(dots: number): void {
    // Nothing happens between the end of the picture and the pre-render line, except at the start of a line.
    if (this.line >= SCREEN_HEIGHT && this.line !== this.preRenderLine && this.dot > 1 && this.dot + dots <= LAST_DOT) {
      this.dot += dots;
      return;
    }
    for (let i = 0; i < dots; i++) this.step();
  }

  private step(): void {
    const { line, dot } = this;
    if (line < SCREEN_HEIGHT) {
      if (this.rendering) this.renderDot(line, dot);
      else if (this.videoEnabled && dot >= 1 && dot <= SCREEN_WIDTH) this.drawBackdrop(line, dot - 1);
    } else if (line === this.preRenderLine) {
      if (dot === 1) {
        this.status = 0;
        this.updateNmi();
      }
      if (this.rendering) this.renderDot(line, dot);
      // Whether to drop a dot is decided slightly before the end of the line.
      if (dot === LAST_DOT - 2 && this.oddFrame && this.rendering && this.timing.skipsOddDot) this.dot++;
    } else if (dot === 1 && line === this.timing.vblankLine) {
      this.startVblank();
    }

    if (this.dot < LAST_DOT) {
      this.dot++;
    } else {
      this.dot = 0;
      this.line = line === this.preRenderLine ? 0 : line + 1;
    }
  }

  private startVblank(): void {
    if (!this.suppressVblank) this.status |= STATUS_VBLANK;
    this.suppressVblank = false;
    this.updateNmi();
    this.oddFrame = !this.oddFrame;
    this.frameCount++;
    // Leave nothing of this picture behind for the next one.
    this.foundCount = 0;
    this.overflowDot = 0;
    this.clearSpriteLine();
  }

  private updateNmi(): void {
    this.nmiLine = (this.status & this.ctrl & CTRL_NMI) !== 0;
  }

  // --- Registers ---

  readRegister(register: number): number {
    switch (register) {
      case 2:
        this.latch = this.readStatus() | (this.latch & 0x1f);
        break;
      case 4:
        this.latch = this.readOam();
        break;
      case 7:
        this.latch = this.readData();
        break;
    }
    return this.latch;
  }

  writeRegister(register: number, value: number): void {
    this.latch = value;
    switch (register) {
      case 0:
        this.ctrl = value;
        this.t = (this.t & ~0x0c00) | ((value & 0x03) << 10);
        this.updateNmi();
        break;
      case 1:
        this.mask = value;
        this.rendering = (value & (MASK_BACKGROUND | MASK_SPRITES)) !== 0;
        break;
      case 3:
        this.oamAddr = value;
        break;
      case 4:
        this.writeOam(value);
        break;
      case 5:
        if (this.secondWrite) {
          this.t = (this.t & ~0x73e0) | ((value & 0x07) << 12) | ((value & 0xf8) << 2);
        } else {
          this.t = (this.t & ~0x001f) | (value >> 3);
          this.fineX = value & 0x07;
        }
        this.secondWrite = !this.secondWrite;
        break;
      case 6:
        if (this.secondWrite) {
          this.t = (this.t & 0x7f00) | value;
          this.v = this.t;
        } else {
          this.t = (this.t & 0x00ff) | ((value & 0x3f) << 8);
        }
        this.secondWrite = !this.secondWrite;
        break;
      case 7:
        this.writeVram(this.v & 0x3fff, value);
        this.advanceAddress();
        break;
    }
  }

  private readStatus(): number {
    const { status } = this;
    this.status &= ~STATUS_VBLANK;
    this.updateNmi();
    this.secondWrite = false;
    // Reading right before the flag would rise keeps it down for the whole frame.
    if (this.line === this.timing.vblankLine && this.dot === 1) this.suppressVblank = true;
    return status;
  }

  private get isFetching(): boolean {
    return this.rendering && (this.line < SCREEN_HEIGHT || this.line === this.preRenderLine);
  }

  private readOam(): number {
    // Sprite evaluation starts by filling its buffer with $FF, which shows up here.
    if (this.isFetching && this.dot >= 1 && this.dot <= 64) return 0xff;
    return this.oam[this.oamAddr];
  }

  private writeOam(value: number): void {
    if (this.isFetching) {
      this.oamAddr = (this.oamAddr + 4) & 0xfc;
      return;
    }
    // Attribute bytes have three bits with no memory behind them.
    this.oam[this.oamAddr] = (this.oamAddr & 3) === 2 ? value & 0xe3 : value;
    this.oamAddr = (this.oamAddr + 1) & 0xff;
  }

  private readData(): number {
    const addr = this.v & 0x3fff;
    let value = this.readBuffer;
    // Palette reads are immediate, while the buffer gets the nametable byte underneath.
    if (addr >= 0x3f00) value = (this.latch & 0xc0) | this.paletteColor(addr & 0x1f);
    this.readBuffer = this.readVram(addr);
    this.advanceAddress();
    return value;
  }

  private advanceAddress(): void {
    if (this.isFetching) {
      // The address is in use by the background, so both of its counters move instead.
      this.incrementX();
      this.incrementY();
    } else {
      this.v = (this.v + (this.ctrl & CTRL_INCREMENT_32 ? 32 : 1)) & 0x7fff;
    }
  }

  // --- Memory ---

  private readVram(addr: number): number {
    return addr < 0x2000 ? this.readPattern(addr) : this.readNametable(addr);
  }

  private readPattern(addr: number): number {
    return this.mapper.chr[this.mapper.chrBanks[addr >> 10] + (addr & 0x3ff)];
  }

  private readNametable(addr: number): number {
    return this.vram[this.mapper.nametables[(addr >> 10) & 3] + (addr & 0x3ff)];
  }

  private writeVram(addr: number, value: number): void {
    if (addr < 0x2000) {
      if (this.mapper.chrWritable) this.mapper.chr[this.mapper.chrBanks[addr >> 10] + (addr & 0x3ff)] = value;
    } else if (addr < 0x3f00) {
      this.vram[this.mapper.nametables[(addr >> 10) & 3] + (addr & 0x3ff)] = value;
    } else {
      this.palette[paletteIndex(addr & 0x1f)] = value & 0x3f;
    }
  }

  private paletteColor(entry: number): number {
    const color = this.palette[paletteIndex(entry)];
    return this.mask & MASK_GREYSCALE ? color & 0x30 : color;
  }

  // --- Rendering ---

  private renderDot(line: number, dot: number): void {
    if (dot === 0) return;
    if (dot <= 256) {
      if (line !== this.preRenderLine) {
        if (this.videoEnabled || (this.hasSpriteZero && (this.status & STATUS_SPRITE0_HIT) === 0)) {
          this.drawPixel(line, dot - 1);
        }
        if (dot === 65) this.findSprites(line);
        if (dot === this.overflowDot) this.status |= STATUS_OVERFLOW;
      }
      this.fetchBackground(dot);
      if (dot === 256) this.incrementY();
    } else if (dot <= 320) {
      if (dot === 257) {
        this.v = (this.v & ~SCROLL_X_BITS) | (this.t & SCROLL_X_BITS);
        this.clearSpriteLine();
      }
      this.oamAddr = 0;
      if ((dot & 7) === 0) this.fetchSprite((dot - 264) >> 3, line);
      if (line === this.preRenderLine && dot >= 280 && dot <= 304) {
        this.v = (this.v & ~SCROLL_Y_BITS) | (this.t & SCROLL_Y_BITS);
      }
    } else if (dot <= 336) {
      this.fetchBackground(dot);
    }
  }

  /** Each tile takes 8 dots: name, attribute and two pattern bytes, 2 dots each. */
  private fetchBackground(dot: number): void {
    const { v } = this;
    switch (dot & 7) {
      case 2:
        this.fetchedName = this.readNametable(v);
        break;
      case 4: {
        const byte = this.readNametable((v & 0x0c00) | 0x03c0 | ((v >> 4) & 0x38) | ((v >> 2) & 0x07));
        this.fetchedAttribute = (byte >> (((v >> 4) & 4) | (v & 2))) & 3;
        break;
      }
      case 6:
        this.fetchedLow = this.readPattern(this.backgroundPatternAddress());
        break;
      case 0: {
        const high = this.readPattern(this.backgroundPatternAddress() | 8);
        this.currentTile = this.nextTile;
        this.nextTile = SPREAD[this.fetchedLow] | (SPREAD[high] << 1) | (this.fetchedAttribute * 0x44444444);
        this.incrementX();
        break;
      }
    }
  }

  private backgroundPatternAddress(): number {
    return ((this.ctrl & CTRL_BACKGROUND_TABLE) << 8) | (this.fetchedName << 4) | (this.v >> 12);
  }

  private incrementX(): void {
    if ((this.v & 0x1f) === 0x1f) this.v = (this.v & ~0x1f) ^ 0x0400;
    else this.v++;
  }

  private incrementY(): void {
    if ((this.v & 0x7000) !== 0x7000) {
      this.v += 0x1000;
      return;
    }
    this.v &= 0x0fff;
    const row = this.v & 0x03e0;
    // Row 29 is the last one on screen. Rows 30 and 31 hold attributes and wrap without switching screens.
    if (row === 0x03a0) this.v = (this.v & ~0x03e0) ^ 0x0800;
    else if (row === 0x03e0) this.v &= ~0x03e0;
    else this.v += 0x20;
  }

  private drawPixel(line: number, x: number): void {
    const { mask } = this;
    let background = 0;
    if (mask & MASK_BACKGROUND && (x >= 8 || mask & MASK_BACKGROUND_LEFT)) {
      const column = (x & 7) + this.fineX;
      background =
        column < 8 ? (this.currentTile >>> (28 - column * 4)) & 0x0f : (this.nextTile >>> (60 - column * 4)) & 0x0f;
      if ((background & 3) === 0) background = 0;
    }

    let color = background;
    if (this.hasSprites && mask & MASK_SPRITES && (x >= 8 || mask & MASK_SPRITES_LEFT)) {
      const sprite = this.spriteLine[x];
      if (sprite !== 0) {
        if (sprite & SPRITE_ZERO && background !== 0 && x !== 255) this.status |= STATUS_SPRITE0_HIT;
        if (background === 0 || (sprite & SPRITE_BEHIND) === 0) color = 0x10 | (sprite & 0x0f);
      }
    }

    if (this.videoEnabled) this.putPixel(line, x, color);
  }

  /** With rendering off the screen shows one colour, normally entry 0. */
  private drawBackdrop(line: number, x: number): void {
    this.putPixel(line, x, (this.v & 0x3f00) === 0x3f00 ? this.v & 0x1f : 0);
  }

  private putPixel(line: number, x: number, entry: number): void {
    this.frame[line * SCREEN_WIDTH + x] = this.paletteColor(entry) | ((this.mask & 0xe0) << 1);
  }

  // --- Sprites ---

  private get spriteHeight(): number {
    return this.ctrl & CTRL_TALL_SPRITES ? 16 : 8;
  }

  /**
   * Picks the first eight sprites that cover the next line.
   *
   * Real hardware spreads this over dots 65-256. Sprite memory cannot change
   * meanwhile, so only the moment of the overflow flag has to be worked out.
   */
  private findSprites(line: number): void {
    const { oam } = this;
    const height = this.spriteHeight;
    this.foundCount = 0;
    this.overflowDot = 0;

    let dot = 65;
    let sprite = 0;
    for (; sprite < 64 && this.foundCount < 8; sprite++) {
      const row = line - oam[sprite * 4];
      if (row >= 0 && row < height) {
        this.found[this.foundCount++] = sprite;
        dot += 8;
      } else {
        dot += 2;
      }
    }

    // Past eight, a hardware bug also moves to the next byte of each sprite, so
    // tiles, attributes and X positions get compared as if they were Y.
    for (let byte = 0; sprite < 64; sprite++, byte = (byte + 1) & 3) {
      const row = line - oam[sprite * 4 + byte];
      if (row >= 0 && row < height) {
        this.overflowDot = dot + 1;
        break;
      }
      dot += 2;
    }
  }

  private clearSpriteLine(): void {
    if (this.hasSprites) this.spriteLine.fill(0);
    this.hasSprites = false;
    this.hasSpriteZero = false;
  }

  private fetchSprite(slot: number, line: number): void {
    // Nothing is looked up on the pre-render line, so line 0 never has sprites.
    if (slot >= this.foundCount || line === this.preRenderLine) return;
    const sprite = this.found[slot];
    const at = sprite * 4;
    const tile = this.oam[at + 1];
    const attributes = this.oam[at + 2];
    const height = this.spriteHeight;

    let row = (line - this.oam[at]) & (height - 1);
    if (attributes & 0x80) row = height - 1 - row;
    const pattern =
      height === 16
        ? ((tile & 1) << 12) | ((tile & 0xfe) << 4) | ((row & 8) << 1) | (row & 7)
        : ((this.ctrl & CTRL_SPRITE_TABLE) << 9) | (tile << 4) | row;
    const pixels = SPREAD[this.readPattern(pattern)] | (SPREAD[this.readPattern(pattern | 8)] << 1);
    if (slot === this.foundCount - 1) this.foundCount = 0;

    this.hasSprites = true;
    if (sprite === 0) this.hasSpriteZero = true;
    if (pixels === 0) return;

    const flags = ((attributes & 3) << 2) | (attributes & SPRITE_BEHIND) | (sprite === 0 ? SPRITE_ZERO : 0);
    const flip = (attributes & 0x40) !== 0;
    const left = this.oam[at + 3];
    for (let i = 0; i < 8 && left + i < SCREEN_WIDTH; i++) {
      const color = (pixels >>> (flip ? i * 4 : 28 - i * 4)) & 3;
      // The first sprite in memory wins, even if it is behind the background.
      if (color !== 0 && this.spriteLine[left + i] === 0) this.spriteLine[left + i] = flags | color;
    }
  }
}

/** Entry 0 of each sprite palette is the same memory as in the background palette. */
function paletteIndex(entry: number): number {
  return (entry & 0x13) === 0x10 ? entry & 0x0f : entry;
}

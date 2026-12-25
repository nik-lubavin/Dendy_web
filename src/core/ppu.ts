import type { Mapper } from './mapper.ts';
import type { Timing } from './region.ts';
import type { StateVisitor } from './state.ts';

export const SCREEN_WIDTH = 256;
export const SCREEN_HEIGHT = 240;

const LAST_DOT = 340;
const DOTS_PER_LINE = LAST_DOT + 1;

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

/**
 * Ricoh 2C02.
 *
 * Time passes through `advance`, but the work is put off until `catchUp`: when the
 * CPU touches a register or an interrupt is due. By then whole lines have usually gone by with
 * nothing changing, and those are drawn in one go. The rest runs dot by dot. Both
 * ways give the same result; the dot-by-dot one is the reference.
 */
export class Ppu {
  /** 6 bits of colour with the 3 emphasis bits above them. */
  readonly frame = new Uint16Array(SCREEN_WIDTH * SCREEN_HEIGHT);
  nmiLine = false;
  /** Called when a picture is complete, at the start of vblank. */
  onFrame: () => void = () => {};
  /** Turns off drawing to `frame`. Everything a game can observe still happens. */
  videoEnabled = true;

  /** The next dot to run, as of the last `catchUp`. */
  line = 0;
  dot = 0;
  /** How many dots after `line` and `dot` the vblank flag may change next. */
  private dotsToEvent = 0;
  /** Dots that have passed but have not been run yet. */
  private debt = 0;

  private readonly vram = new Uint8Array(0x1000);
  private readonly palette = new Uint8Array(0x20);
  /** The palette as pixels of `frame`, with the greyscale and emphasis bits applied. */
  private readonly pixels = new Uint16Array(0x20);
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
  private readonly tiles = new Int32Array(2);
  private fetchedName = 0;
  private fetchedAttribute = 0;
  private fetchedLow = 0;

  // Sprites found on this line, to be drawn on the next one
  private readonly found = new Uint8Array(8);
  private foundCount = 0;
  private overflowDot = 0;
  /** Background of a whole line. Starts `fineX` pixels early, hence the extra tile. */
  private readonly backgroundLine = new Uint8Array(SCREEN_WIDTH + 8);
  // Sprites on the line being drawn
  private readonly spriteLine = new Uint8Array(SCREEN_WIDTH);
  private hasSprites = false;
  private hasSpriteZero = false;

  private readonly mapper: Mapper;
  private readonly timing: Timing;
  private readonly preRenderLine: number;
  /** Positions, counted in dots from the top of the picture, where the vblank flag rises and falls. */
  private readonly vblankStart: number;
  private readonly vblankEnd: number;

  constructor(mapper: Mapper, timing: Timing) {
    this.mapper = mapper;
    this.timing = timing;
    this.preRenderLine = timing.scanlines - 1;
    this.vblankStart = timing.vblankLine * DOTS_PER_LINE + 1;
    this.vblankEnd = this.preRenderLine * DOTS_PER_LINE + 1;
    this.scheduleEvent();
  }

  /** Lets time pass without running anything. A negative number takes some of it back. */
  advance(dots: number): void {
    this.debt += dots;
  }

  /** Catches up if the vblank flag may have changed. Returns the number of dots until the next time. */
  run(): number {
    if (this.debt >= this.dotsToEvent) this.catchUp();
    return this.dotsToEvent - this.debt;
  }

  /** Runs everything that was put off. Needed before anything the PPU can see changes. */
  catchUp(): void {
    if (this.debt <= 0) return;
    let dots = this.debt;
    this.debt = 0;
    while (dots > 0) {
      if (this.line < SCREEN_HEIGHT && this.dot === 0 && dots >= DOTS_PER_LINE) {
        if (this.rendering) this.renderLine(this.line);
        else if (this.videoEnabled) this.drawBackdropLine(this.line);
        this.line++;
        dots -= DOTS_PER_LINE;
        continue;
      }
      const idle = Math.min(dots, this.idleDots());
      if (idle > 0) {
        this.skip(idle);
        dots -= idle;
      } else {
        this.step();
        dots--;
      }
    }
    this.scheduleEvent();
  }

  /**
   * Only between frames and after `catchUp`: at that point nothing is left of the last line and its sprites.
   */
  visitState(state: StateVisitor): void {
    state.bytes(this.vram);
    state.bytes(this.palette);
    state.bytes(this.oam);
    state.ints(this.tiles);
    this.line = state.int(this.line);
    this.dot = state.int(this.dot);
    this.dotsToEvent = state.int(this.dotsToEvent);
    this.ctrl = state.int(this.ctrl);
    this.mask = state.int(this.mask);
    this.status = state.int(this.status);
    this.oamAddr = state.int(this.oamAddr);
    this.latch = state.int(this.latch);
    this.readBuffer = state.int(this.readBuffer);
    this.v = state.int(this.v);
    this.t = state.int(this.t);
    this.fineX = state.int(this.fineX);
    this.fetchedName = state.int(this.fetchedName);
    this.fetchedAttribute = state.int(this.fetchedAttribute);
    this.fetchedLow = state.int(this.fetchedLow);
    this.nmiLine = state.flag(this.nmiLine);
    this.suppressVblank = state.flag(this.suppressVblank);
    this.oddFrame = state.flag(this.oddFrame);
    this.secondWrite = state.flag(this.secondWrite);
    this.applyMask();
  }

  private get position(): number {
    return this.line * DOTS_PER_LINE + this.dot;
  }

  private scheduleEvent(): void {
    const { position } = this;
    if (position <= this.vblankStart) {
      this.dotsToEvent = this.vblankStart - position + 1;
    } else if (position <= this.vblankEnd) {
      this.dotsToEvent = this.vblankEnd - position + 1;
    } else {
      // One dot may get dropped on the way. Being early is harmless: the rest is scheduled again.
      this.dotsToEvent = this.timing.scanlines * DOTS_PER_LINE - position + this.vblankStart;
    }
  }

  /** How many dots from here on do nothing at all: most of the time between two pictures. */
  private idleDots(): number {
    if (this.line < SCREEN_HEIGHT) return 0;
    const { position } = this;
    if (position <= this.vblankStart) return this.vblankStart - position;
    return Math.max(0, this.vblankEnd - position);
  }

  private skip(dots: number): void {
    const position = this.position + dots;
    this.line = Math.floor(position / DOTS_PER_LINE);
    this.dot = position % DOTS_PER_LINE;
  }

  private step(): void {
    const { line, dot } = this;
    if (line < SCREEN_HEIGHT) {
      if (this.rendering) this.renderDot(line, dot);
      else if (this.videoEnabled && dot >= 1 && dot <= SCREEN_WIDTH) {
        this.frame[line * SCREEN_WIDTH + dot - 1] = this.pixels[this.backdropEntry];
      }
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
    // Leave nothing of this picture behind for the next one.
    this.foundCount = 0;
    this.overflowDot = 0;
    this.clearSpriteLine();
    this.onFrame();
  }

  private updateNmi(): void {
    this.nmiLine = (this.status & this.ctrl & CTRL_NMI) !== 0;
  }

  // --- Registers ---

  readRegister(register: number): number {
    this.catchUp();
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
    this.catchUp();
    this.latch = value;
    switch (register) {
      case 0:
        this.ctrl = value;
        this.t = (this.t & ~0x0c00) | ((value & 0x03) << 10);
        this.updateNmi();
        break;
      case 1:
        this.mask = value;
        this.applyMask();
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

  /** Updates what is derived from the mask and the palette. */
  private applyMask(): void {
    this.rendering = (this.mask & (MASK_BACKGROUND | MASK_SPRITES)) !== 0;
    for (let entry = 0; entry < 0x20; entry++) this.updatePixel(entry);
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
      const entry = paletteIndex(addr & 0x1f);
      this.palette[entry] = value & 0x3f;
      this.updatePixel(entry);
      // Entries 0, 4, 8 and 12 also show up 16 entries later.
      if ((entry & 0x13) === 0) this.updatePixel(entry | 0x10);
    }
  }

  private paletteColor(entry: number): number {
    const color = this.palette[paletteIndex(entry)];
    return this.mask & MASK_GREYSCALE ? color & 0x30 : color;
  }

  private updatePixel(entry: number): void {
    this.pixels[entry] = this.paletteColor(entry) | ((this.mask & 0xe0) << 1);
  }

  // --- Rendering a whole line at once ---

  /** The same as `renderDot` for dots 0-340 of a visible line. */
  private renderLine(line: number): void {
    const { mask } = this;
    const zeroMayHit =
      this.hasSpriteZero &&
      (this.status & STATUS_SPRITE0_HIT) === 0 &&
      (mask & (MASK_BACKGROUND | MASK_SPRITES)) === (MASK_BACKGROUND | MASK_SPRITES);
    // When nobody looks at the background, the end of the line is all that matters for the next one.
    if (this.videoEnabled || zeroMayHit) {
      this.fetchBackgroundLine();
      if (zeroMayHit) this.checkSpriteZero();
      if (this.videoEnabled) this.composeLine(line);
    }

    this.findSprites(line);
    if (this.overflowDot !== 0) this.status |= STATUS_OVERFLOW;
    this.incrementY();
    this.v = (this.v & ~SCROLL_X_BITS) | (this.t & SCROLL_X_BITS);
    this.oamAddr = 0;
    this.clearSpriteLine();
    for (let slot = 0, count = this.foundCount; slot < count; slot++) this.fetchSprite(slot, line);
    this.fetchTile();
    this.fetchTile();
  }

  private fetchTile(): void {
    this.fetchName();
    this.fetchAttribute();
    this.fetchPatternLow();
    this.fetchPatternHigh();
  }

  private fetchBackgroundLine(): void {
    const { tiles, backgroundLine } = this;
    for (let x = 0; x < backgroundLine.length; x += 8) {
      const tile = tiles[0];
      if (tile === 0) {
        backgroundLine.fill(0, x, x + 8);
      } else {
        for (let i = 0; i < 8; i++) backgroundLine[x + i] = (tile >>> (28 - i * 4)) & 0x0f;
      }
      this.fetchTile();
    }
    if ((this.mask & MASK_BACKGROUND) === 0) backgroundLine.fill(0);
    else if ((this.mask & MASK_BACKGROUND_LEFT) === 0) backgroundLine.fill(0, this.fineX, this.fineX + 8);
  }

  private checkSpriteZero(): void {
    const { spriteLine, backgroundLine, fineX } = this;
    for (let x = this.mask & MASK_SPRITES_LEFT ? 0 : 8; x < SCREEN_WIDTH - 1; x++) {
      if (spriteLine[x] & SPRITE_ZERO && backgroundLine[x + fineX] !== 0) {
        this.status |= STATUS_SPRITE0_HIT;
        return;
      }
    }
  }

  private composeLine(line: number): void {
    const { frame, pixels, spriteLine, backgroundLine, fineX } = this;
    const start = line * SCREEN_WIDTH;
    for (let x = 0; x < SCREEN_WIDTH; x++) frame[start + x] = pixels[backgroundLine[x + fineX]];
    if (!this.hasSprites || (this.mask & MASK_SPRITES) === 0) return;
    for (let x = this.mask & MASK_SPRITES_LEFT ? 0 : 8; x < SCREEN_WIDTH; x++) {
      const sprite = spriteLine[x];
      if (sprite !== 0 && ((sprite & SPRITE_BEHIND) === 0 || backgroundLine[x + fineX] === 0)) {
        frame[start + x] = pixels[0x10 | (sprite & 0x0f)];
      }
    }
  }

  private drawBackdropLine(line: number): void {
    const start = line * SCREEN_WIDTH;
    this.frame.fill(this.pixels[this.backdropEntry], start, start + SCREEN_WIDTH);
  }

  // --- Rendering dot by dot ---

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
    switch (dot & 7) {
      case 2: this.fetchName(); break;
      case 4: this.fetchAttribute(); break;
      case 6: this.fetchPatternLow(); break;
      case 0: this.fetchPatternHigh(); break;
    }
  }

  private fetchName(): void {
    this.fetchedName = this.readNametable(this.v);
  }

  private fetchAttribute(): void {
    const { v } = this;
    const byte = this.readNametable((v & 0x0c00) | 0x03c0 | ((v >> 4) & 0x38) | ((v >> 2) & 0x07));
    this.fetchedAttribute = (byte >> (((v >> 4) & 4) | (v & 2))) & 3;
  }

  private fetchPatternLow(): void {
    this.fetchedLow = this.readPattern(this.backgroundPatternAddress());
  }

  /** The last fetch: puts the tile together and moves on to the next one. */
  private fetchPatternHigh(): void {
    const low = SPREAD[this.fetchedLow];
    const high = SPREAD[this.readPattern(this.backgroundPatternAddress() | 8)];
    // Transparent pixels stay 0: the palette number goes only where there is something to colour.
    const opaque = low | high;
    let tile = low | (high << 1);
    if (this.fetchedAttribute & 1) tile |= opaque << 2;
    if (this.fetchedAttribute & 2) tile |= opaque << 3;
    this.tiles[0] = this.tiles[1];
    this.tiles[1] = tile;
    this.incrementX();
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
      background = (this.tiles[column >> 3] >>> (28 - (column & 7) * 4)) & 0x0f;
    }

    let color = background;
    if (this.hasSprites && mask & MASK_SPRITES && (x >= 8 || mask & MASK_SPRITES_LEFT)) {
      const sprite = this.spriteLine[x];
      if (sprite !== 0) {
        if (sprite & SPRITE_ZERO && background !== 0 && x !== 255) this.status |= STATUS_SPRITE0_HIT;
        if (background === 0 || (sprite & SPRITE_BEHIND) === 0) color = 0x10 | (sprite & 0x0f);
      }
    }

    if (this.videoEnabled) this.frame[line * SCREEN_WIDTH + x] = this.pixels[color];
  }

  /** With rendering off the screen shows one colour, normally entry 0. */
  private get backdropEntry(): number {
    return (this.v & 0x3f00) === 0x3f00 ? this.v & 0x1f : 0;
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

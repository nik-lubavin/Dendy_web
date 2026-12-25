import { expect, test } from 'vitest';
import { createMapper } from '../src/core/mapper.ts';
import { Ppu } from '../src/core/ppu.ts';
import { type Region, TIMINGS } from '../src/core/region.ts';
import { parseRom } from '../src/core/rom.ts';
import { buildRom } from './helpers/rom-builder.ts';

/** A small deterministic generator, so a failure can be repeated. */
function createRandom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

function createPpu(region: Region): Ppu {
  return new Ppu(createMapper(parseRom(buildRom())), TIMINGS[region]);
}

/** What the console does: nothing until something may happen. */
function advanceByEvent(ppu: Ppu, dots: number): void {
  while (dots > 0) {
    const span = Math.min(dots, ppu.dotsToEvent);
    ppu.advance(span);
    ppu.catchUp();
    dots -= span;
  }
}

/**
 * Fills all memory, then plays with the registers at random moments. `advance` receives
 * the time between accesses, and everything the CPU could notice is recorded.
 */
function play(ppu: Ppu, seed: number, advance: (dots: number) => void, video = true) {
  const random = createRandom(seed);
  const observed: number[] = [];
  let frames = 0;
  ppu.onFrame = () => frames++;
  const write = (register: number, value: number) => {
    advance(3);
    ppu.writeRegister(register, value);
  };
  const setAddress = (addr: number) => {
    write(6, addr >> 8);
    write(6, addr & 0xff);
  };

  // Mostly sparse graphics: sprites and background need transparent pixels to interact.
  setAddress(0);
  for (let i = 0; i < 0x3f00; i++) write(7, random(3) === 0 ? random(256) : 0);
  setAddress(0x3f00);
  for (let i = 0; i < 0x20; i++) write(7, random(64));

  for (let round = 0; round < 60; round++) {
    ppu.videoEnabled = video;
    // Sprites, crowded enough to overflow
    write(1, 0);
    write(3, 0);
    const crowded = random(240);
    for (let i = 0; i < 0x100; i++) {
      let value = random(256);
      if (i % 4 === 0 && random(3) === 0) value = crowded + random(12);
      // Sprite 0 is often at an edge of the screen, where hits have special rules.
      if (i === 0) value = random(200);
      if (i === 3 && random(2) === 0) value = random(2) === 0 ? 255 : random(8);
      write(4, value);
    }
    write(0, random(256));
    write(1, random(8) === 0 ? 0 : random(256) | (random(3) ? 0x18 : 0));
    write(5, random(256));
    write(5, random(256));

    for (let access = random(6); access >= 0; access--) {
      advance(random(random(2) ? 40_000 : 700));
      switch (random(6)) {
        case 0: write(0, random(256)); break;
        case 1: write(1, random(256)); break;
        case 2: write(5, random(256)); break;
        case 3: write(6, random(256)); break;
        case 4: observed.push(ppu.readRegister(4)); break;
        case 5: observed.push(ppu.readRegister(7)); break;
      }
      observed.push(ppu.readRegister(2), Number(ppu.nmiLine), frames, ppu.line, ppu.dot);
    }
  }
  return { observed, frame: ppu.frame };
}

const CASES = Array.from({ length: 24 }, (_, seed) => ({ seed, region: seed % 4 === 0 ? 'dendy' : 'ntsc' }) as const);

test.each(CASES)('drawing whole lines equals drawing dot by dot: seed $seed, $region', ({ seed, region }) => {
  const byLine = createPpu(region);
  const byDot = createPpu(region);
  const expected = play(byDot, seed, (dots) => {
    for (; dots > 0; dots--) {
      byDot.advance(1);
      byDot.catchUp();
    }
  });
  const actual = play(byLine, seed, (dots) => advanceByEvent(byLine, dots));
  expect(actual.observed).toEqual(expected.observed);
  expect(Buffer.from(actual.frame.buffer).equals(Buffer.from(expected.frame.buffer))).toBe(true);

  const hidden = createPpu(region);
  expect(play(hidden, seed, (dots) => advanceByEvent(hidden, dots), false).observed).toEqual(expected.observed);
});

import { expect, test } from 'vitest';
import { Nes } from '../src/core/nes.ts';
import { hashState } from '../src/core/state.ts';
import { runWithStatusByte } from './helpers/blargg.ts';
import { readTestRom } from './helpers/files.ts';
import { buildPadRom } from './helpers/pad-rom.ts';
import { createRandom } from './helpers/random.ts';

const HIDDEN = { video: false, audio: false };
const AUDIBLE = { video: false, audio: true };

function save(nes: Nes): Uint8Array {
  const state = new Uint8Array(nes.stateSize);
  nes.saveState(state);
  return state;
}

/** Fields that are left out of the state on purpose. */
const NOT_STATE = [
  // Set anew for every frame, or used only within one instruction
  /\.(videoEnabled|audioEnabled|stopping|isStopped)$/,
  // Never change
  /\.(prg|chrWritable|hasBusConflicts|timing|preRenderLine|vblankStart|vblankEnd|negateExtra)(\.|$)/,
  /^nes\.(framesPerSecond|stateSize)$/,
  // Output
  /\.(frame|samples|mixer|levelBeforeLoad)(\.|$)/,
  // Follow from other fields
  /\.(rendering|pixels)$/,
];
/** Left out because they are always empty between frames, which has a test of its own. */
const EMPTY_BETWEEN_FRAMES = /\.(debt|found|foundCount|overflowDot|spriteLine|hasSprites|hasSpriteZero)$/;
/** Written before it is read, on every line. */
const SCRATCH = /\.backgroundLine$/;

type Slot = { path: string; owner: Record<string, unknown>; key: string };

/** Finds every number, flag and block of memory in the console. */
function findFields(nes: Nes): Slot[] {
  const seen = new Set<object>();
  const slots: Slot[] = [];
  const visit = (owner: Record<string, unknown>, path: string) => {
    if (seen.has(owner)) return;
    seen.add(owner);
    for (const [key, value] of Object.entries(owner)) {
      const at = `${path}.${key}`;
      if (typeof value === 'function' || NOT_STATE.some((pattern) => pattern.test(at))) continue;
      if (typeof value === 'object' && value !== null && !ArrayBuffer.isView(value)) visit(value as typeof owner, at);
      else slots.push({ path: at, owner, key });
    }
  };
  visit(nes as unknown as Record<string, unknown>, 'nes');
  return slots;
}

test('every field of every chip is part of the state', () => {
  const [original, copy] = [new Nes(buildPadRom()), new Nes(buildPadRom())];
  const random = createRandom(1);
  const fields = findFields(original).filter(({ path }) => !EMPTY_BETWEEN_FRAMES.test(path) && !SCRATCH.test(path));
  expect(fields.length).toBeGreaterThan(130);
  for (const { path, owner, key } of fields) {
    const value = owner[key];
    if (typeof value === 'number') owner[key] = 1 + random(1 << 20);
    else if (typeof value === 'boolean') owner[key] = !value;
    else if (ArrayBuffer.isView(value)) (value as Uint8Array).forEach((_, i, memory) => (memory[i] = random(256)));
    else expect.fail(`${path} is ${value}, which a state cannot hold`);
  }
  copy.loadState(save(original));

  const copied = new Map(findFields(copy).map(({ path, owner, key }) => [path, owner[key]]));
  for (const { path, owner, key } of fields) expect(copied.get(path), path).toEqual(owner[key]);
});

test('a console that loads a state goes on with the same picture', () => {
  const rom = readTestRom('cpu_exec_space/test_cpu_exec_space_apu.nes');
  const [original, copy] = [new Nes(rom), new Nes(rom)];
  for (let frame = 0; frame < 60; frame++) original.runFrame(0, 0, HIDDEN);
  copy.loadState(save(original));
  for (const nes of [original, copy]) nes.runFrame(0, 0, { video: true, audio: false });
  expect(new Set(original.frame).size).toBeGreaterThan(1);
  expect(copy.frame).toEqual(original.frame);
});

test.each(['sprite_overflow_tests/3.Timing', 'apu_test/rom_singles/8-dmc_rates', 'oam_stress/oam_stress'])(
  'nothing else is left over between frames: %s',
  (name) => {
    const nes = new Nes(readTestRom(`${name}.nes`));
    const fields = findFields(nes).filter(({ path }) => EMPTY_BETWEEN_FRAMES.test(path));
    expect(fields).toHaveLength(8);
    for (let frame = 0; frame < 300; frame++) {
      nes.runFrame(0, 0, HIDDEN);
      for (const { path, owner, key } of fields) {
        // The list itself may hold old entries: only the first `foundCount` of them count.
        if (path.endsWith('.found')) continue;
        const value = owner[key];
        const isEmpty = value instanceof Uint8Array ? value.every((byte) => byte === 0) : !value;
        if (!isEmpty) expect.fail(`${path} is ${value} after frame ${frame}`);
      }
    }
  },
);

/** After every frame, runs a few more with random buttons and then goes back. */
test.each([
  'apu_test/rom_singles/6-irq_flag_timing',
  'apu_test/rom_singles/8-dmc_rates',
  'cpu_interrupts_v2/rom_singles/3-nmi_and_irq',
  'cpu_interrupts_v2/rom_singles/4-irq_and_dma',
  'ppu_vbl_nmi/rom_singles/07-nmi_on_timing',
  'ppu_vbl_nmi/rom_singles/10-even_odd_timing',
  'sprdma_and_dmc_dma/sprdma_and_dmc_dma',
  'oam_stress/oam_stress',
])('a test ROM does not notice that it is taken back in time: %s', (name) => {
  const random = createRandom(2);
  let state: Uint8Array | undefined;
  const { passed, details } = runWithStatusByte(readTestRom(`${name}.nes`), (nes) => {
    state ??= new Uint8Array(nes.stateSize);
    nes.saveState(state);
    for (let frames = 1 + random(2); frames > 0; frames--) nes.runFrame(random(256), random(256), HIDDEN);
    nes.loadState(state);
  });
  expect(passed, details).toBe(true);
});

test('the hash notices a single bit anywhere', () => {
  const nes = new Nes(buildPadRom());
  for (let frame = 0; frame < 30; frame++) nes.runFrame(frame, 0, HIDDEN);
  const state = save(nes);
  const hash = hashState(state);
  const hashes = new Set([hash]);
  for (let i = 0; i < state.length; i += 7) {
    state[i] ^= 0x80;
    hashes.add(hashState(state));
    state[i] ^= 0x80;
  }
  expect(hashes.size).toBe(1 + Math.ceil(state.length / 7));
  // The top bits of two words must not cancel out.
  state[3] ^= 0x80;
  state[7] ^= 0x80;
  expect(hashState(state)).not.toBe(hash);
});

test('a state of another game is refused', () => {
  const nes = new Nes(buildPadRom());
  expect(() => nes.loadState(new Uint8Array(nes.stateSize - 1))).toThrow(RangeError);
});

test('a rollback that changes nothing cannot be heard', () => {
  const [straight, jumping] = [new Nes(buildPadRom()), new Nes(buildPadRom())];
  const random = createRandom(4);
  const pads = Array.from({ length: 300 }, () => [random(256), random(256)] as const);
  const states = pads.map(() => new Uint8Array(jumping.stateSize));
  pads.forEach((pad, frame) => {
    const depth = Math.min(frame, random(9));
    if (depth > 0) jumping.loadState(states[frame - depth]);
    for (let past = frame - depth; past < frame; past++) jumping.runFrame(...pads[past], HIDDEN);
    jumping.saveState(states[frame]);
    jumping.runFrame(...pad, AUDIBLE);
    straight.runFrame(...pad, AUDIBLE);
    expect(Buffer.from(jumping.samples.slice().buffer).equals(Buffer.from(straight.samples.slice().buffer)), `frame ${frame}`).toBe(true);
  });
});

test('a sound that turns out not to have happened stops without a click', () => {
  const nes = new Nes(buildPadRom());
  const loudest = () => nes.samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
  const run = (pad2: number, options = AUDIBLE) => nes.runFrame(0, pad2, options);
  // Silence the pulse channel, to hear only the DMC, whose level is the second pad.
  const mute = () => nes.apu.writeRegister(0x4015, 0);
  for (let frame = 0; frame < 30; frame++) run(0);
  mute();
  run(0);
  const before = save(nes);

  // A guess moves the level. It is heard as a thump, and then the level stays.
  run(0xff);
  expect(loudest()).toBeGreaterThan(0.2);
  for (let frame = 0; frame < 10; frame++) run(0xff);
  expect(loudest()).toBeLessThan(0.001);

  // It was wrong: the level has never moved.
  nes.loadState(before);
  for (let frame = 0; frame < 5; frame++) run(0, HIDDEN);
  for (let frame = 0; frame < 5; frame++) {
    run(0);
    expect(loudest()).toBeLessThan(0.001);
  }
});

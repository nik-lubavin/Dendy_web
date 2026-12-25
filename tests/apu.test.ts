import { expect, test } from 'vitest';
import { Apu } from '../src/core/apu.ts';
import { TIMINGS } from '../src/core/region.ts';
import { createRandom } from './helpers/random.ts';

const CPU_HZ = TIMINGS.ntsc.cyclesPerSecond;
const CYCLES_PER_FRAME = 29_781;

function createApu(audio = true): Apu {
  const apu = new Apu(TIMINGS.ntsc);
  apu.audioEnabled = audio;
  return apu;
}

/** What the console does: nothing until something may happen. Answers sample requests like the CPU would. */
function advanceByEvent(apu: Apu, cycles: number, readSample: (addr: number) => number): void {
  while (cycles > 0) {
    const span = Math.min(cycles, apu.run());
    apu.advance(span);
    cycles -= span;
    apu.run();
    if (apu.sampleAddress >= 0) apu.receiveSample(readSample(apu.sampleAddress));
  }
}

function advanceByCycle(apu: Apu, cycles: number, readSample: (addr: number) => number): void {
  for (; cycles > 0; cycles--) {
    apu.advance(1);
    apu.catchUp();
    if (apu.sampleAddress >= 0) apu.receiveSample(readSample(apu.sampleAddress));
  }
}

/** Plays with the registers at random moments and records everything the CPU could notice, and the sound. */
function play(apu: Apu, seed: number, advance: typeof advanceByEvent) {
  const random = createRandom(seed);
  const observed: number[] = [];
  const samples: number[] = [];
  let cycle = 0;
  const readSample = (addr: number) => {
    observed.push(cycle, addr);
    return (addr * 73) & 0xff;
  };
  const wait = (cycles: number) => {
    advance(apu, cycles, readSample);
    cycle += cycles;
  };
  for (let i = 0; i < 400; i++) {
    // Mostly short waits, so that writes also land right next to the steps of the frame counter.
    wait(1 + random(random(4) === 0 ? 40_000 : 300));
    let addr = 0x4000 + random(0x18);
    if (addr === 0x4014 || addr === 0x4016) addr = 0x4015;
    let value = random(256);
    if (addr === 0x4015) value |= random(32);
    apu.writeRegister(addr, value);
    if (random(3) === 0) {
      wait(1);
      observed.push(apu.readStatus());
    }
    observed.push(Number(apu.irqLine));
    if (i % 4 === 3) {
      apu.catchUp();
      samples.push(...apu.mixer.takeSamples());
    }
  }
  return { observed, samples };
}

test.each(Array.from({ length: 12 }, (_, seed) => seed))('running late equals running every cycle: seed %i', (seed) => {
  const expected = play(createApu(), seed, advanceByCycle);
  const actual = play(createApu(), seed, advanceByEvent);
  expect(actual.observed).toEqual(expected.observed);
  expect(actual.samples.length).toBeGreaterThan(10_000);
  expect(Buffer.from(Float32Array.from(actual.samples).buffer).equals(Buffer.from(Float32Array.from(expected.samples).buffer))).toBe(true);

  // Without sound a game must not notice any difference.
  expect(play(createApu(false), seed, advanceByEvent).observed).toEqual(expected.observed);
});

/** Sets up the registers and records a second of sound, after skipping the start. */
function record(writes: [number, number][], sampleByte = 0): Float32Array {
  const apu = createApu();
  for (const [addr, value] of writes) {
    advanceByEvent(apu, 2, () => sampleByte);
    apu.writeRegister(addr, value);
  }
  const wave: number[] = [];
  while (wave.length < 60_000) {
    advanceByEvent(apu, CYCLES_PER_FRAME, () => sampleByte);
    apu.catchUp();
    wave.push(...apu.mixer.takeSamples());
  }
  return Float32Array.from(wave.slice(12_000, 60_000));
}

/** How strong one frequency is in the wave: the amplitude of that sine. */
function amplitudeAt(wave: Float32Array, hz: number): number {
  let re = 0;
  let im = 0;
  wave.forEach((sample, i) => {
    const window = 1 - Math.cos((2 * Math.PI * i) / wave.length);
    re += sample * window * Math.cos((2 * Math.PI * hz * i) / 48_000);
    im += sample * window * Math.sin((2 * Math.PI * hz * i) / 48_000);
  });
  return (2 * Math.hypot(re, im)) / wave.length;
}

const pulse = (base: number, period: number): [number, number][] => [
  [0x4015, 0x0f],
  [0x4017, 0x40],
  [base, 0xbf], // half of the period high, full volume, does not end
  [base + 1, 0x08],
  [base + 2, period & 0xff],
  [base + 3, period >> 8],
];

test.each([
  { name: 'pulse 1', hz: CPU_HZ / 16 / 254, writes: pulse(0x4000, 253) },
  { name: 'pulse 2', hz: CPU_HZ / 16 / 1001, writes: pulse(0x4004, 1000) },
  {
    name: 'triangle',
    hz: CPU_HZ / 32 / 254,
    writes: [[0x4015, 0x04], [0x4008, 0xff], [0x400a, 253], [0x400b, 0]] as [number, number][],
  },
  {
    name: 'noise in short mode',
    hz: CPU_HZ / 93 / 32,
    writes: [[0x4015, 0x08], [0x400c, 0x3f], [0x400e, 0x83], [0x400f, 0]] as [number, number][],
  },
  {
    name: 'DMC',
    hz: CPU_HZ / 8 / 54,
    sampleByte: 0x0f,
    writes: [[0x4011, 0x40], [0x4010, 0x4f], [0x4012, 0], [0x4013, 1], [0x4015, 0x10]] as [number, number][],
  },
])('$name plays the right note', ({ hz, writes, sampleByte }) => {
  const wave = record(writes, sampleByte);
  const amplitude = amplitudeAt(wave, hz);
  expect(amplitude).toBeGreaterThan(0.005);
  // A few hertz away there is nothing.
  expect(amplitudeAt(wave, hz + 6)).toBeLessThan(amplitude / 100);
  expect(amplitudeAt(wave, hz - 6)).toBeLessThan(amplitude / 100);
});

test('a pulse has the volume of a square wave, and adds no false notes', () => {
  const hz = CPU_HZ / 16 / 21;
  const wave = record(pulse(0x4000, 20));
  const height = 95.88 / (8128 / 15 + 100);
  const fundamental = (2 / Math.PI) * height;
  expect(amplitudeAt(wave, hz) / fundamental).toBeCloseTo(1, 2);
  // Treble gets quieter only near the limit of the sample rate.
  const low = record(pulse(0x4000, 41));
  expect(amplitudeAt(low, (hz / 2) * 3) / fundamental).toBeCloseTo(1 / 3, 2);
  // The seventh harmonic is too high for the sample rate. Careless sampling would reflect it to 10.7 kHz.
  expect(amplitudeAt(wave, 48_000 - hz * 7)).toBeLessThan(fundamental / 1000);
});

test('changing the sample rate slightly leaves no gap in the sound', () => {
  const apu = createApu();
  for (const [addr, value] of pulse(0x4000, 253)) apu.writeRegister(addr, value);
  const wave: number[] = [];
  let expectedLength = 0;
  for (let frame = 0; frame < 60; frame++) {
    apu.mixer.sampleRate = 48_000 * (1 + Math.sin(frame) * 0.005);
    expectedLength += (CYCLES_PER_FRAME / CPU_HZ) * apu.mixer.sampleRate;
    advanceByEvent(apu, CYCLES_PER_FRAME, () => 0);
    apu.catchUp();
    wave.push(...apu.mixer.takeSamples());
  }
  expect(Math.abs(wave.length - expectedLength)).toBeLessThanOrEqual(1);
  // Edges come every 54.5 samples. A lost or doubled piece of the wave would move one of them.
  const edges = wave.flatMap((sample, i) => (i > 1000 && sample > 0 !== wave[i - 1] > 0 ? [i] : []));
  const distances = edges.slice(1).map((edge, i) => edge - edges[i]);
  expect(Math.min(...distances)).toBeGreaterThanOrEqual(53);
  expect(Math.max(...distances)).toBeLessThanOrEqual(56);
});

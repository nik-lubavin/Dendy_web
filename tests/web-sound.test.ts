import { describe, expect, test } from 'vitest';
import { Pace } from '../src/web/pace.ts';
import { SampleQueue } from '../src/web/sample-queue.ts';
import { createRandom } from './helpers/random.ts';

const TARGET = 2400;
const BLOCK = 128;

describe('SampleQueue', () => {
  function create() {
    const queue = new SampleQueue(TARGET);
    const pull = (length: number) => {
      const output = new Float32Array(length);
      queue.pull(output);
      return output;
    };
    return { queue, pull };
  }

  const largestJump = (wave: ArrayLike<number>) =>
    Array.from(wave).reduce((largest, sample, i, all) => (i ? Math.max(largest, Math.abs(sample - all[i - 1])) : 0), 0);

  test('waits for a reserve, then fades in', () => {
    const { queue, pull } = create();
    queue.push(new Float32Array(TARGET - 1).fill(1));
    expect(Math.max(...pull(1000))).toBe(0);
    queue.push(new Float32Array(1).fill(1));
    const wave = pull(1000);
    expect(wave[999]).toBe(1);
    expect(largestJump(wave)).toBeLessThan(0.005);
  });

  test('fades out when the game stops, and back in when it goes on', () => {
    const { queue, pull } = create();
    queue.push(new Float32Array(TARGET).fill(1));
    const stopping = pull(TARGET + 1000);
    expect(stopping[TARGET - 1]).toBe(1);
    expect(stopping.at(-1)).toBe(0);
    queue.push(new Float32Array(TARGET).fill(-1));
    const resuming = pull(1000);
    expect(resuming[999]).toBe(-1);
    expect(largestJump([...stopping, ...resuming])).toBeLessThan(0.005);
  });

  test('drops what has piled up, so that the sound does not lag', () => {
    const { queue, pull } = create();
    queue.push(new Float32Array(TARGET).fill(1));
    pull(1000);
    queue.push(new Float32Array(TARGET * 3).fill(1));
    const wave = pull(1000);
    expect(queue.length).toBeLessThanOrEqual(TARGET);
    expect(largestJump(wave)).toBeLessThan(0.005);
  });
});

/** Two minutes of a sine wave on its way from the game to the sound card. */
test.each([
  { name: '60 Hz display, sound card 0.1% fast', refreshRate: 60, soundRate: 48_048, hiccup: 16 },
  { name: '60 Hz display, sound card 0.1% slow', refreshRate: 60, soundRate: 47_952, hiccup: 16 },
  { name: '30 Hz display', refreshRate: 30, soundRate: 48_000, hiccup: 5 },
  { name: '144 Hz display', refreshRate: 144, soundRate: 48_010, hiccup: 16 },
])('plays without gaps: $name', ({ refreshRate, soundRate, hiccup }) => {
  const queue = new SampleQueue(TARGET);
  const pace = new Pace(TARGET);
  const random = createRandom(refreshRate);
  const framesPerSecond = 60.0988;
  const step = (2 * Math.PI * 200) / 48_000;
  const output = new Float32Array(BLOCK);

  let phase = 0;
  let owedSamples = 0;
  let owedFrames = 0;
  let pulled = 0;
  let last = 0;
  let largestJump = 0;
  let quietBlocks = 0;
  const levels: number[] = [];

  for (let refresh = 1; refresh <= refreshRate * 120; refresh++) {
    // The page is never quite on time, and now and then it is late by a whole frame.
    const late = (random(100) === 0 ? hiccup : random(3)) / 1000;
    const now = refresh / refreshRate + late;
    for (; pulled < now * soundRate; pulled += BLOCK) {
      queue.pull(output);
      for (const sample of output) {
        largestJump = Math.max(largestJump, Math.abs(sample - last));
        last = sample;
      }
      if (refresh > refreshRate && Math.max(...output) - Math.min(...output) < 0.01) quietBlocks++;
    }
    for (owedFrames += framesPerSecond / refreshRate; owedFrames >= 1; owedFrames--) {
      owedSamples += (48_000 * pace.ratio) / framesPerSecond;
      const frame = new Float32Array(Math.floor(owedSamples));
      for (let i = 0; i < frame.length; i++) frame[i] = Math.sin((phase += step));
      owedSamples -= frame.length;
      queue.push(frame);
      pace.report(queue.length);
      if (refresh > refreshRate * 30) levels.push(queue.length);
    }
  }

  expect(quietBlocks).toBe(0);
  expect(largestJump).toBeLessThanOrEqual(step * 1.05);
  // The delay stays where it should be: around 50 ms.
  const average = levels.reduce((sum, level) => sum + level, 0) / levels.length;
  expect(Math.abs(average - TARGET)).toBeLessThan(TARGET * 0.3);
});

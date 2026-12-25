import { expect } from 'vitest';
import { Nes } from '../../src/core/nes.ts';
import { createRandom } from './random.ts';

const HIDDEN = { video: false, audio: false };

/** Plays with random buttons, going back all the time to correct a few frames, and compares that to a straight run. */
export function checkRollbacks(rom: Uint8Array, frames: number): void {
  const [straight, jumping] = [new Nes(rom), new Nes(rom)];
  const random = createRandom(3);
  // Held for a while, like real buttons.
  const pads: [number, number][] = [];
  for (let frame = 0; frame < frames; frame++) {
    const last = pads[frame - 1] ?? [0, 0];
    pads.push([random(8) ? last[0] : random(256), random(8) ? last[1] : random(256)]);
  }

  const state = new Uint8Array(jumping.stateSize);
  for (let frame = 0; frame < frames; frame++) {
    if (random(12) === 0) {
      jumping.saveState(state);
      jumping.runFrame(random(256), pads[frame][1], HIDDEN);
      for (let more = 1; more <= random(8) && frame + more < frames; more++) jumping.runFrame(...pads[frame + more], HIDDEN);
      jumping.loadState(state);
    }
    jumping.runFrame(...pads[frame], HIDDEN);
    straight.runFrame(...pads[frame], HIDDEN);
    if (frame % 500 === 0) expect(jumping.stateHash(), `frame ${frame}`).toBe(straight.stateHash());
  }
  expect(jumping.stateHash()).toBe(straight.stateHash());
}

import { describe, expect, test } from 'vitest';
import { Nes } from '../src/core/nes.ts';
import { decode, encodeInput, encodeState } from '../src/netcode/protocol.ts';
import { MAX_ROLLBACK, type Session } from '../src/netcode/session.ts';
import { INPUT_DELAY, Player, playMatch, replayLocally } from './helpers/match.ts';
import { Network } from './helpers/network.ts';
import { buildPadRom } from './helpers/pad-rom.ts';
import { createRandom } from './helpers/random.ts';

const rom = buildPadRom();
const PERFECT = { delay: 0, jitter: 0, loss: 0, seed: 1 };

function createPair(options = PERFECT) {
  const network = new Network(options);
  return { network, host: new Player(rom, network, true), guest: new Player(rom, network, false) };
}

describe('waiting', () => {
  test('stops when the other player is gone, and goes on when they are back', () => {
    const { network, host, guest } = createPair();
    let frames = 0;
    while (host.session.advance(1)) frames++;
    // Nothing came, but the first frames of the other player are known to be empty.
    expect(frames).toBe(INPUT_DELAY + MAX_ROLLBACK);
    expect(host.session.advance(1)).toBe(false);
    expect(host.session.frame).toBe(frames);

    guest.session.advance(0);
    network.advanceTo(1);
    expect(host.session.advance(1)).toBe(true);
  });

  test('a player who waits keeps repeating what may have got lost', () => {
    const { network, host, guest } = createPair();
    while (host.session.advance(1));
    // Everything the host has sent so far disappears.
    network.dropAll();
    while (guest.session.advance(0));
    network.dropAll();
    host.session.advance(1);
    network.advanceTo(1);
    expect(guest.session.advance(0)).toBe(true);
  });
});

test('a press takes effect after the input delay, in the same frame for both', () => {
  const { network, host, guest } = createPair();
  for (let frame = 0; frame < 20; frame++) {
    const pad = frame === 10 ? 0x81 : 0;
    host.session.advance(pad);
    guest.session.advance(0);
    network.advanceTo(frame);
    host.pads.push(pad);
    guest.pads.push(0);
  }
  expect(host.pads.indexOf(0x81)).toBe(10 + INPUT_DELAY);
  const expected = replayLocally(rom, host, guest, 20).stateHash();
  expect(host.nes.stateHash()).toBe(expected);
  expect(guest.nes.stateHash()).toBe(expected);
});

test.each([
  { name: 'the guest starts 200 ms late', lateStart: 200 },
  { name: 'the guest starts 200 ms early', lateStart: -200 },
  { name: 'the clock of the guest is 0.1% fast', clockError: 0.001 },
])('the players stay at the same frame: $name', (options) => {
  const leads: number[] = [];
  let hostFrame = 0;
  const { host, guest } = playMatch(rom, {
    ...{ delay: 40, jitter: 20, loss: 0.02, seed: 5, frames: 1800 },
    ...options,
    // Hardly any presses: this is about time only.
    calmness: 300,
    onTick: ({ isHost, session }) => {
      if (isHost) hostFrame = session.frame;
      else if (session.frame > 1300) leads.push(session.frame - hostFrame);
    },
  });
  const average = leads.reduce((sum, lead) => sum + lead, 0) / leads.length;
  expect(Math.abs(average)).toBeLessThan(1.5);
  expect(Math.min(host.session.speed, guest.session.speed)).toBeGreaterThanOrEqual(0.99);
});

test.each([{ broken: 'guest' }, { broken: 'host' }] as const)(
  'when the consoles differ, both go on from the state of the host: $broken breaks',
  ({ broken }) => {
    let isBroken = false;
    const { host, guest } = playMatch(rom, {
      ...{ delay: 50, jitter: 30, loss: 0.05, seed: 6, frames: 700 },
      onTick: ({ isHost, session, nes }) => {
        if (isBroken || session.frame !== 200 || isHost !== (broken === 'host')) return;
        isBroken = true;
        breakConsole(nes, session);
      },
    });
    expect(isBroken).toBe(true);
    // Found at the next comparison, and repaired before the one after.
    expect(host.desyncs).toHaveLength(1);
    expect(guest.desyncs).toEqual(host.desyncs);
    expect(guest.nes.bus.ram[0x7ff]).toBe(host.nes.bus.ram[0x7ff]);
    // The two may have stopped at different frames.
    const [behind, ahead] = [host, guest].sort((a, b) => a.session.frame - b.session.frame);
    while (behind.session.frame < ahead.session.frame) behind.session.advance(0);
    expect(behind.nes.stateHash()).toBe(ahead.nes.stateHash());
  },
);

test('pads that arrive after the state they led to do not undo it', () => {
  const { network, host, guest } = createPair();
  const step = (hostPad: number, isLost = false) => {
    expect(host.session.advance(hostPad)).toBe(true);
    if (isLost) network.dropAll();
    expect(guest.session.advance(0)).toBe(true);
    network.advanceTo(network.now + 1);
  };
  while (host.session.frame < 116) step(0);
  breakConsole(guest.nes, guest.session);
  // The guest has to guess, and guesses wrong. Meanwhile frame 120, where consoles are compared, goes by.
  while (host.session.frame < 122) step(0x55, true);

  const state = new Uint8Array(host.nes.stateSize);
  host.nes.saveState(state);
  network.ends[1].onMessage(encodeState({ frame: 122, state }));
  // Now the pads for frames before 122 arrive as well.
  while (host.session.frame < 130) step(0);
  expect(guest.nes.stateHash()).toBe(host.nes.stateHash());
  expect([...host.desyncs, ...guest.desyncs]).toEqual([]);
});

/**
 * A cosmic ray: flips a bit that nothing in the game ever writes to, so only a restored state can repair it.
 * The saved states change as well, or the next rollback would undo it.
 */
function breakConsole(nes: Nes, session: Session): void {
  nes.bus.ram[0x7ff] ^= 1;
  for (const state of (session as unknown as { states: Uint8Array[] }).states) nes.saveState(state);
}

test('late corrections add no clicks and no gaps to the sound', () => {
  const heard: Float32Array[] = [];
  const { host, guest } = playMatch(rom, {
    ...{ delay: 50, jitter: 30, loss: 0.05, seed: 7, frames: 900 },
    onTick: ({ isHost, nes }, hasRun) => {
      if (isHost && hasRun) heard.push(nes.samples.slice());
    },
  });
  expect(host.rollbacks.length).toBeGreaterThan(50);

  const local = new Nes(rom);
  const expected = heard.map((_, frame) => {
    local.runFrame(host.pads[frame] ?? 0, guest.pads[frame] ?? 0, { video: false, audio: true });
    return local.samples.slice();
  });
  const length = (frames: Float32Array[]) => frames.reduce((sum, samples) => sum + samples.length, 0);
  expect(Math.abs(length(heard) - length(expected))).toBeLessThan(20);
  expect(largestJump(heard)).toBeLessThan(largestJump(expected) * 1.05);
});

/** The biggest difference between two samples in a row, across frames as well. */
function largestJump(frames: Float32Array[]): number {
  let largest = 0;
  let last = 0;
  for (const samples of frames) {
    for (const sample of samples) {
      largest = Math.max(largest, Math.abs(sample - last));
      last = sample;
    }
  }
  return largest;
}

describe('messages', () => {
  const input = {
    frame: 70_000,
    lead: -3,
    needed: 69_990,
    checkFrame: 69_960,
    checkHash: 0xfedcba98,
    firstFrame: 69_995,
    pads: Uint8Array.of(1, 2, 255),
  };

  test('survive the trip', () => {
    expect(decode(encodeInput(input))).toEqual({ type: 'input', ...input });
    const state = { frame: 5, state: Uint8Array.of(1, 2, 3) };
    expect(decode(encodeState(state))).toEqual({ type: 'state', ...state });
  });

  test('garbage is ignored', () => {
    expect(decode(new Uint8Array(0))).toBeNull();
    expect(decode(encodeInput(input).subarray(0, 20))).toBeNull();
    expect(decode(encodeInput({ ...input, frame: 0xffffffff }))).toBeNull();
    expect(decode(encodeInput({ ...input, pads: new Uint8Array(1000) }))).toBeNull();

    const { network, host } = createPair();
    const random = createRandom(8);
    for (let i = 0; i < 2000; i++) {
      const message = Uint8Array.from({ length: random(60) }, () => random(256));
      message[0] = random(4);
      network.ends[0].onMessage(message);
    }
    while (host.session.advance(1));
    expect(host.session.frame).toBe(INPUT_DELAY + MAX_ROLLBACK);
  });
});

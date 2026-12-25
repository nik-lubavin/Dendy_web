import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { MAX_ROLLBACK } from '../src/netcode/session.ts';
import { extractRom } from '../src/web/rom-file.ts';
import { findGame } from './helpers/files.ts';
import { type MatchOptions, playMatch, replayLocally } from './helpers/match.ts';
import { buildPadRom } from './helpers/pad-rom.ts';

/** The plan: 100 ms there and back, 30 ms of jitter, 5% lost. */
const TYPICAL = { delay: 50, jitter: 30, loss: 0.05, seed: 2 };

function checkMatch(rom: Uint8Array, options: MatchOptions) {
  const { host, guest } = playMatch(rom, options);
  for (const player of [host, guest]) {
    expect(player.desyncs).toEqual([]);
    expect(player.rollbacks.length).toBeGreaterThan(10);
    expect(Math.max(...player.rollbacks)).toBeLessThanOrEqual(MAX_ROLLBACK);
    // The match ends with a moment without any buttons, so no wrong guesses are left.
    const local = replayLocally(rom, host, guest, player.session.frame);
    expect(player.nes.stateHash()).toBe(local.stateHash());
  }
  return { host, guest };
}

test('typical network: both see what a local game would show, and hardly ever wait', () => {
  const { host, guest } = checkMatch(buildPadRom(), { ...TYPICAL, frames: 1200 });
  expect(host.waits + guest.waits).toBeLessThan(12);
  // Pads change in every eighth frame or so. Only then should a guess be wrong.
  expect(host.rollbacks.length).toBeLessThan(1200 * 0.2);
  expect(guest.rollbacks.length).toBeLessThan(1200 * 0.2);
});

test('terrible network: both see what a local game would show', () => {
  checkMatch(buildPadRom(), { delay: 120, jitter: 100, loss: 0.25, seed: 3, frames: 600 });
});

const game = findGame('Contra (USA).zip');

test.skipIf(!game)('typical network: Contra', async () => {
  checkMatch(await extractRom(new Uint8Array(readFileSync(game!))), { ...TYPICAL, frames: 1200 });
});

import { describe, expect, test } from 'vitest';
import { Nes } from '../src/core/nes.ts';
import { decodeMatch, encodeHello, encodePause, encodeSession, encodeStart } from '../src/netcode/handshake.ts';
import { Match, type MatchOptions, type MatchReport } from '../src/netcode/match.ts';
import { Network } from './helpers/network.ts';
import { buildPadRom } from './helpers/pad-rom.ts';
import { createRandom } from './helpers/random.ts';

const TYPICAL = { delay: 50, jitter: 30, loss: 0.05, seed: 7 };
const FRAME = 1000 / 60.0988;
const rom = buildPadRom();

const gameOf = (id: number) => ({ hash: new Uint8Array(32).fill(id), name: `Game ${id}` });

class Player {
  readonly reports: MatchReport[] = [];
  readonly desyncs: number[] = [];
  readonly match: Match;
  nes = new Nes(rom);

  constructor(isHost: boolean, options: Partial<MatchOptions> = {}) {
    this.match = new Match({
      isHost,
      version: 1,
      onReport: (report) => this.reports.push(report),
      onDesync: (frame) => this.desyncs.push(frame),
      ...options,
    });
  }

  get status() {
    return this.reports.at(-1)?.status;
  }

  insert(id = 1): void {
    this.nes = new Nes(rom);
    this.match.setGame(this.nes, gameOf(id));
  }
}

class Table {
  readonly host: Player;
  readonly guest: Player;
  network = new Network(TYPICAL);
  private readonly random = createRandom(11);
  private readonly pads = [0, 0];

  constructor(guestOptions: Partial<MatchOptions> = {}) {
    this.host = new Player(true);
    this.guest = new Player(false, guestOptions);
  }

  connect(): void {
    // Whatever is still under way belongs to the old connection.
    this.network = new Network({ ...TYPICAL, seed: TYPICAL.seed + 1 });
    this.host.match.connect(this.network.ends[0]);
    this.guest.match.connect(this.network.ends[1]);
  }

  /** Returns how many frames each of them has really run. */
  play(ticks: number, pressing = true): number[] {
    const ran = [0, 0];
    for (let tick = 0; tick < ticks; tick++) {
      this.network.advanceTo(this.network.now + FRAME);
      [this.host, this.guest].forEach(({ match }, i) => {
        if (this.random(8) === 0) this.pads[i] = this.random(256);
        if (match.advance(pressing ? this.pads[i] : 0, { video: false })) ran[i]++;
      });
    }
    return ran;
  }

  /** Both stop pressing, so that no wrong guesses are left, and end at the same frame. */
  settle(): void {
    this.play(60, false);
    const { host, guest } = this;
    const stepsApart = 40;
    for (let i = 0; i < stepsApart && host.nes.stateHash() !== guest.nes.stateHash(); i++) {
      this.network.advanceTo(this.network.now + 500);
      const [behind, ahead] = this.countFrames(host) < this.countFrames(guest) ? [host, guest] : [guest, host];
      if (this.countFrames(behind) === this.countFrames(ahead)) break;
      behind.match.advance(0, { video: false });
    }
    expect(host.nes.stateHash()).toBe(guest.nes.stateHash());
  }

  /** The ROM counts its frames at $13, modulo 256. */
  private countFrames({ nes }: Player): number {
    return (nes.bus.ram[0x13] - this.host.nes.bus.ram[0x13] + 128) & 0xff;
  }
}

test('the host plays alone until the guest is there, and both go on from that point', () => {
  const table = new Table();
  const { host, guest } = table;
  host.insert();
  expect(table.play(100)).toEqual([100, 0]);
  const before = host.nes.stateHash();

  guest.insert();
  expect(table.play(10)[1]).toBe(0);
  table.connect();
  const [ranHost, ranGuest] = table.play(600);
  expect(host.status).toBe('playing');
  expect(guest.status).toBe('playing');
  expect(ranHost).toBeGreaterThan(560);
  expect(ranGuest).toBeGreaterThan(560);
  expect(host.nes.stateHash()).not.toBe(before);
  table.settle();
  expect([...host.desyncs, ...guest.desyncs]).toEqual([]);
});

test('says who has to choose a game, and which one', () => {
  const table = new Table();
  const { host, guest } = table;
  host.insert(1);
  table.connect();
  table.play(20);
  expect(host.reports.at(-1)).toEqual({ status: 'other-chooses', otherGame: null });
  expect(guest.reports.at(-1)).toEqual({ status: 'choose-game', otherGame: 'Game 1' });

  guest.insert(2);
  table.play(20);
  expect(host.reports.at(-1)).toEqual({ status: 'different-game', otherGame: 'Game 2' });
  expect(guest.reports.at(-1)).toEqual({ status: 'different-game', otherGame: 'Game 1' });
  expect(table.play(20)[1]).toBe(0);

  guest.insert(1);
  table.play(200);
  expect(host.status).toBe('playing');
  expect(guest.status).toBe('playing');
  table.settle();
});

test('different versions do not play', () => {
  const table = new Table({ version: 2 });
  table.host.insert();
  table.guest.insert();
  table.connect();
  table.play(50);
  expect(table.host.status).toBe('different-version');
  expect(table.guest.status).toBe('different-version');
});

describe('the pause', () => {
  function start() {
    const table = new Table();
    table.host.insert();
    table.guest.insert();
    table.connect();
    table.play(100);
    return table;
  }
  const statuses = ({ host, guest }: Table) => [host.status, guest.status];

  test('can be set by either player and ended by the other', () => {
    const table = start();
    for (const [one, two] of [[table.host, table.guest], [table.guest, table.host]]) {
      one.match.setPaused(true);
      table.play(30);
      expect(statuses(table)).toEqual(['paused', 'paused']);
      expect(table.play(30)).toEqual([0, 0]);
      two.match.setPaused(false);
      table.play(30);
      expect(statuses(table)).toEqual(['playing', 'playing']);
      expect(Math.min(...table.play(100))).toBeGreaterThan(80);
    }
    table.settle();
    expect([...table.host.desyncs, ...table.guest.desyncs]).toEqual([]);
  });

  test('ends up the same for both, whoever presses when', () => {
    const table = start();
    const random = createRandom(5);
    const paused = [false, false];
    for (let round = 0; round < 40; round++) {
      // Often within the time a message takes, and at the same moment too.
      for (let press = 0; press < 4; press++) {
        for (const [i, { match }] of [table.host, table.guest].entries()) {
          if (random(2) === 0) match.setPaused((paused[i] = !paused[i]));
        }
        table.play(random(4));
      }
      table.play(40);
      const [host, guest] = statuses(table);
      expect(guest).toBe(host);
      paused.fill(host === 'paused');
    }
    for (const { match } of [table.host, table.guest]) match.setPaused(false);
    table.play(100);
    table.settle();
  });

  test('is there for somebody who comes later, or comes back', () => {
    const table = new Table();
    const { host, guest } = table;
    host.insert();
    guest.insert();
    host.match.setPaused(true);
    expect(table.play(10)).toEqual([0, 0]);
    table.connect();
    table.play(30);
    expect(statuses(table)).toEqual(['paused', 'paused']);
    guest.match.setPaused(false);
    table.play(30);
    expect(statuses(table)).toEqual(['playing', 'playing']);
    guest.match.setPaused(true);
    table.play(30);
    table.connect();
    table.play(30);
    expect(statuses(table)).toEqual(['paused', 'paused']);
  });
});

test('after a lost connection both wait, and then go on from the state of the host', () => {
  const table = new Table();
  const { host, guest } = table;
  host.insert();
  guest.insert();
  table.connect();
  table.play(300);
  host.match.disconnect(table.network.ends[0]);
  guest.match.disconnect(table.network.ends[1]);
  expect([host.status, guest.status]).toEqual(['lost', 'lost']);
  expect(table.play(50)).toEqual([0, 0]);
  const frozen = host.nes.stateHash();

  // The guest has reloaded the page, so everything there is new.
  guest.insert();
  expect(host.nes.stateHash()).toBe(frozen);
  table.connect();
  expect(table.play(300)[1]).toBeGreaterThan(250);
  table.settle();
});

test('a new game in the middle starts over, and late messages of the old one do no harm', () => {
  const table = new Table();
  const { host, guest } = table;
  host.insert();
  guest.insert();
  table.connect();
  table.play(300);

  for (const player of [host, guest, host, host, guest]) {
    player.insert();
    table.play(player === guest ? 7 : 4);
  }
  table.play(300);
  expect([host.status, guest.status]).toEqual(['playing', 'playing']);
  table.settle();
  expect([...host.desyncs, ...guest.desyncs]).toEqual([]);
});

test('when the other one changes the game, ours stops instead of going on alone', () => {
  const table = new Table();
  const { host, guest } = table;
  host.insert();
  guest.insert();
  table.connect();
  table.play(100);
  guest.insert(2);
  table.play(20);
  expect(host.status).toBe('different-game');
  expect(table.play(20)).toEqual([0, 0]);
});

describe('messages', () => {
  const hash = new Uint8Array(32).map((_, i) => i);

  test('survive the trip', () => {
    const game = { hash, name: 'Танчики' };
    expect(decodeMatch(encodeHello({ version: 0xfedcba98, game }))).toEqual({ type: 'hello', version: 0xfedcba98, game });
    expect(decodeMatch(encodeHello({ version: 5, game: null }))).toEqual({ type: 'hello', version: 5, game: null });
    const start = { match: 200, inputDelay: 3, hash, state: Uint8Array.of(9, 8) };
    expect(decodeMatch(encodeStart(start))).toEqual({ type: 'start', ...start });
    const pause = { isPaused: true, change: 0xfedcba98 };
    expect(decodeMatch(encodePause(pause))).toEqual({ type: 'pause', ...pause });
    expect(decodeMatch(encodeSession(255, Uint8Array.of(1, 2)))).toEqual({
      ...{ type: 'session', match: 255, message: Uint8Array.of(1, 2) },
    });
  });

  test('garbage is ignored', () => {
    const table = new Table();
    table.host.insert();
    table.guest.insert();
    table.connect();
    table.play(60);
    const random = createRandom(3);
    for (let i = 0; i < 2000; i++) {
      const bytes = Uint8Array.from({ length: random(60) }, () => random(256));
      // Anything but a believable hello or pause: those are allowed to have an effect.
      if (bytes[0] === 1 || bytes[0] === 3) bytes[0] = random(2) * 5;
      for (const end of table.network.ends) end.onMessage(bytes);
    }
    table.play(200);
    expect([table.host.status, table.guest.status]).toEqual(['playing', 'playing']);
  });
});

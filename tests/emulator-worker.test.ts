import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { Button } from '../src/core/controllers.ts';
import type { Nes } from '../src/core/nes.ts';
import { decodeMatch, encodeHello, encodeSession, type HelloMessage, type StartMessage } from '../src/netcode/handshake.ts';
import type { MatchReport } from '../src/netcode/match.ts';
import type { EmulatorCommand } from '../src/web/emulator.ts';
import { SAMPLE_RATE } from '../src/web/sound-feed.ts';
import { buildPadRom } from './helpers/pad-rom.ts';

/** The worker without a browser around it: commands go in, pictures and samples come out. */
let refresh: FrameRequestCallback | null;
let now: number;
let pictures: number;
let runFrame: MockInstance<Nes['runFrame']>;
let reports: MatchReport[];
const ports: MessagePort[] = [];
const VERSION = 77;

beforeEach(async () => {
  refresh = null;
  now = 0;
  pictures = 0;
  reports = [];
  vi.stubGlobal('__SHARED_CODE_VERSION__', VERSION);
  vi.stubGlobal('postMessage', (report: MatchReport) => reports.push(report));
  vi.stubGlobal('requestAnimationFrame', (next: FrameRequestCallback) => ((refresh = next), 1));
  vi.stubGlobal('cancelAnimationFrame', () => (refresh = null));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  // The worker keeps its game in the module, so every test needs a new one.
  vi.resetModules();
  await import('../src/web/emulator-worker.ts');
  runFrame = vi.spyOn((await import('../src/core/nes.ts')).Nes.prototype, 'runFrame');
  const context = {
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: () => pictures++,
  };
  send({ type: 'start', canvas: { getContext: () => context } as unknown as OffscreenCanvas });
});

afterEach(() => {
  for (const port of ports.splice(0)) port.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function send(command: EmulatorCommand): void {
  (globalThis.onmessage as (event: MessageEvent) => void)(new MessageEvent('message', { data: command }));
}

function openChannel(): MessageChannel {
  const channel = new MessageChannel();
  ports.push(channel.port1, channel.port2);
  return channel;
}

function load(file: Uint8Array<ArrayBuffer>): Promise<string | null> {
  const { port1, port2 } = openChannel();
  return new Promise((resolve) => {
    port1.onmessage = ({ data }) => resolve(data);
    send({ type: 'load', file, name: 'Game', reply: port2 });
  });
}

function runDisplay(refreshes: number): void {
  for (let i = 0; i < refreshes; i++) refresh?.((now += 1000 / 60));
}

test('runs a game only when told to', async () => {
  expect(await load(buildPadRom())).toBeNull();
  runDisplay(10);
  expect(pictures).toBe(0);
  send({ type: 'run', isRunning: true });
  runDisplay(10);
  expect(pictures).toBe(10);
  send({ type: 'run', isRunning: false });
  runDisplay(10);
  expect(pictures).toBe(10);
});

test('the game gets the buttons', async () => {
  await load(buildPadRom());
  send({ type: 'run', isRunning: true });
  send({ type: 'pad', pad: Button.A });
  runDisplay(1);
  send({ type: 'pad', pad: 0 });
  runDisplay(1);
  expect(runFrame.mock.calls.map(([pad]) => pad)).toEqual([Button.A, 0]);
});

test('a file that is not a game is refused, and the old game goes on', async () => {
  await load(buildPadRom());
  send({ type: 'run', isRunning: true });
  expect(await load(new Uint8Array(100))).toMatch(/./);
  runDisplay(5);
  expect(pictures).toBe(5);
});

test('a new game replaces the old one and waits for its start', async () => {
  await load(buildPadRom());
  send({ type: 'run', isRunning: true });
  runDisplay(3);
  await load(buildPadRom());
  runDisplay(3);
  expect(pictures).toBe(3);
  send({ type: 'run', isRunning: true });
  runDisplay(3);
  expect(new Set(runFrame.mock.contexts).size).toBe(2);
  expect(pictures).toBe(6);
});

test('samples go to the sound card only while it can play them, and at the rate it needs', async () => {
  const { port1: card, port2 } = openChannel();
  const received: number[] = [];
  card.onmessage = ({ data }) => received.push(data.length);
  await load(buildPadRom());
  send({ type: 'sound', port: port2 });
  send({ type: 'run', isRunning: true });
  runDisplay(5);
  send({ type: 'audible', isAudible: true });
  runDisplay(10);
  await vi.waitFor(() => expect(received).toHaveLength(10));
  const usual = SAMPLE_RATE / 60.0988;
  for (const length of received) expect(Math.abs(length - usual)).toBeLessThan(2);

  // The card is running out, so it should get slightly more.
  for (let i = 0; i < 200; i++) card.postMessage(0);
  await vi.waitFor(() => {
    runDisplay(1);
    expect((runFrame.mock.contexts.at(-1) as Nes).sampleRate).toBeGreaterThan(SAMPLE_RATE * 1.004);
  });
});

/** Our end of a data channel. What the worker sends is kept in `sent`. */
class FakeChannel {
  readyState = 'connecting';
  bufferedAmount = 0;
  sent: Uint8Array[] = [];
  onopen = () => {};
  onclose = () => {};
  onmessage: (event: { data: ArrayBuffer }) => void = () => {};

  open(): void {
    this.readyState = 'open';
    this.onopen();
  }

  close(): void {
    this.readyState = 'closed';
    this.onclose();
  }

  send(message: Uint8Array): void {
    this.sent.push(message.slice());
  }

  receive(message: Uint8Array): void {
    this.onmessage({ data: message.slice().buffer as ArrayBuffer });
  }

  /** The last message of a type. */
  last<T>(type: string): T | undefined {
    return this.sent.map(decodeMatch).filter((message) => message?.type === type).at(-1) as T | undefined;
  }
}

function connect(): { fast: FakeChannel; reliable: FakeChannel } {
  const [fast, reliable] = [new FakeChannel(), new FakeChannel()];
  send({ type: 'connect', fast, reliable } as unknown as EmulatorCommand);
  return { fast, reliable };
}

/** The host with a game that has been running for a while, and a guest with the same one. */
async function startMatch() {
  await load(buildPadRom());
  send({ type: 'run', isRunning: true });
  send({ type: 'join', isHost: true });
  // The hash of the game takes a moment. Then the host goes on alone.
  await vi.waitFor(() => {
    runDisplay(1);
    expect(pictures).toBe(5);
  });
  const channels = connect();
  channels.fast.open();
  expect(channels.reliable.sent).toEqual([]);
  channels.reliable.open();
  const hello = channels.reliable.last<HelloMessage>('hello')!;
  channels.reliable.receive(encodeHello(hello));
  return { ...channels, hello };
}

test('the host plays alone until there is a guest with the same game', async () => {
  const { fast, reliable, hello } = await startMatch();
  expect(hello).toMatchObject({ version: VERSION, game: { name: 'Game' } });
  expect(reports.at(-1)).toEqual({ status: 'playing', otherGame: 'Game' });
  expect(reliable.last<StartMessage>('start')!.state.length).toBeGreaterThan(2048);

  // Nothing comes from the guest, so we can go only a few frames ahead. Then the picture stands still.
  runFrame.mockClear();
  runDisplay(30);
  expect(runFrame.mock.calls.length).toBeGreaterThan(0);
  expect(runFrame.mock.calls.length).toBeLessThan(15);
  expect(fast.last('session')).toBeTruthy();
});

test('when the network does not keep up, input is not piled up', async () => {
  const { fast } = await startMatch();
  fast.bufferedAmount = 1e6;
  fast.sent = [];
  runDisplay(5);
  expect(fast.sent).toEqual([]);
});

test('a lost connection stops the game, and leaving the room lets it go on for one', async () => {
  const { reliable } = await startMatch();
  runDisplay(2);
  reliable.close();
  expect(reports.at(-1)!.status).toBe('lost');
  runFrame.mockClear();
  runDisplay(5);
  expect(runFrame).not.toHaveBeenCalled();
  send({ type: 'leave' });
  runDisplay(5);
  expect(runFrame).toHaveBeenCalledTimes(5);
});

test('the end of an old connection does not disturb the new one', async () => {
  const old = await startMatch();
  const { fast, reliable } = connect();
  fast.open();
  reliable.open();
  reliable.receive(encodeHello(old.hello));
  old.fast.close();
  old.reliable.close();
  old.fast.receive(encodeSession(1, new Uint8Array(4)));
  expect(reports.at(-1)!.status).toBe('playing');
});

test('nothing is lost when the first message comes before the news that the channels are open', async () => {
  const { hello } = await startMatch();
  const { fast, reliable } = connect();
  // This is what Chrome does now and then.
  fast.readyState = reliable.readyState = 'open';
  reliable.receive(encodeHello(hello));
  reliable.onopen();
  fast.onopen();
  expect(reports.at(-1)!.status).toBe('playing');
  expect(reliable.sent.filter((message) => decodeMatch(message)?.type === 'hello')).toHaveLength(1);
});

test('the other player hears about a pause', async () => {
  const { reliable } = await startMatch();
  send({ type: 'run', isRunning: false });
  expect(reliable.last('pause')).toMatchObject({ isPaused: true });
  send({ type: 'run', isRunning: true });
  expect(reliable.last('pause')).toMatchObject({ isPaused: false });
});

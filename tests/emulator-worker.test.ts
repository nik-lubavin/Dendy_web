import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { Button } from '../src/core/controllers.ts';
import type { Nes } from '../src/core/nes.ts';
import type { EmulatorCommand } from '../src/web/emulator.ts';
import { SAMPLE_RATE } from '../src/web/sound-feed.ts';
import { buildPadRom } from './helpers/pad-rom.ts';

/** The worker without a browser around it: commands go in, pictures and samples come out. */
let refresh: FrameRequestCallback | null;
let now: number;
let pictures: number;
let runFrame: MockInstance<Nes['runFrame']>;
const ports: MessagePort[] = [];

beforeEach(async () => {
  refresh = null;
  now = 0;
  pictures = 0;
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
    send({ type: 'load', file, reply: port2 });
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

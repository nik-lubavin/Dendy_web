import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestHarness } from 'wrangler';
import {
  CODE,
  createCode,
  MAX_SIGNAL,
  PING,
  PONG,
  type Role,
  ROOM_IS_FULL,
  type RoomMessage,
  SIGNAL_TOO_LONG,
} from '../src/netcode/signaling.ts';

const ICE_SERVERS = [{ urls: 'stun:stun.example.com' }];

const server = createTestHarness({
  workers: [{ configPath: join(import.meta.dirname, '../wrangler.jsonc'), vars: { ICE_SERVERS } }],
});
let address: URL;
let code = '';
let codeCount = 0;
const pages: Page[] = [];

/** What a player's browser does with a room. */
class Page {
  readonly closed: Promise<number>;
  readonly id: string;
  private readonly socket: WebSocket;
  private readonly received: string[] = [];
  private wake = () => {};

  constructor(role: Role, { room = code, id = createCode() } = {}) {
    this.id = id;
    this.socket = new WebSocket(new URL(`/room/${room}?role=${role}&page=${id}`, address));
    this.socket.onmessage = ({ data }) => {
      this.received.push(data);
      this.wake();
    };
    this.closed = new Promise((resolve) => {
      this.socket.onclose = (event) => resolve(event.code);
    });
    pages.push(this);
  }

  async nextText(): Promise<string> {
    while (this.received.length === 0) await new Promise<void>((resolve) => (this.wake = resolve));
    return this.received.shift()!;
  }

  async next(): Promise<RoomMessage> {
    return JSON.parse(await this.nextText());
  }

  get isSilent(): boolean {
    return this.received.length === 0;
  }

  send(message: string | Uint8Array<ArrayBuffer>): void {
    this.socket.send(message);
  }

  leave(): Promise<number> {
    this.socket.close();
    return this.closed;
  }
}

async function enterBoth(): Promise<{ host: Page; guest: Page }> {
  const host = new Page('host');
  await host.next();
  const guest = new Page('guest');
  await guest.next();
  await host.next();
  return { host, guest };
}

beforeAll(async () => {
  address = (await server.listen()).url;
}, 30_000);

afterAll(() => server.close());

beforeEach(() => {
  code = `testroom${100 + codeCount++}`;
});

afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.leave()));
});

test('both get the roles they want and hear of each other', async () => {
  const host = new Page('host');
  expect(await host.next()).toEqual({ type: 'joined', role: 'host', other: null, iceServers: ICE_SERVERS });
  const guest = new Page('guest');
  expect(await guest.next()).toEqual({ type: 'joined', role: 'guest', other: host.id, iceServers: ICE_SERVERS });
  expect(await host.next()).toEqual({ type: 'other-joined', other: guest.id });
});

test('whoever comes second gets the role that is left', async () => {
  await new Page('guest').next();
  expect(await new Page('guest').next()).toMatchObject({ role: 'host' });
});

test('signals reach the other page unchanged and in order', async () => {
  const { host, guest } = await enterBoth();
  const signals = ['{"type":"offer"}', 'not JSON, "quotes" и кириллица', 'x'.repeat(MAX_SIGNAL)];
  for (const signal of signals) host.send(signal);
  for (const signal of signals) expect(await guest.next()).toEqual({ type: 'signal', signal });
  guest.send('answer');
  expect(await host.next()).toEqual({ type: 'signal', signal: 'answer' });
});

test('a third page is turned away and does not disturb the other two', async () => {
  const { host, guest } = await enterBoth();
  expect(await new Page('guest').closed).toBe(ROOM_IS_FULL);
  host.send('still here');
  expect(await guest.next()).toEqual({ type: 'signal', signal: 'still here' });
});

test('who leaves can come back in the same role', async () => {
  const { host, guest } = await enterBoth();
  await host.leave();
  expect(await guest.next()).toEqual({ type: 'other-left' });
  // From the link, which is meant for guests.
  const again = new Page('guest');
  expect(await again.next()).toMatchObject({ role: 'host', other: guest.id });
  expect(await guest.next()).toEqual({ type: 'other-joined', other: again.id });
});

test('a page that is back before anyone noticed takes its own place', async () => {
  const { host, guest } = await enterBoth();
  const again = new Page('guest', { id: guest.id });
  expect(await again.next()).toMatchObject({ role: 'guest', other: host.id });
  expect(await host.next()).toEqual({ type: 'other-joined', other: guest.id });
  // Nobody has left, and the old connection is out of the game.
  again.send('hello');
  expect(await host.next()).toEqual({ type: 'signal', signal: 'hello' });
  host.send('welcome back');
  expect(await again.next()).toEqual({ type: 'signal', signal: 'welcome back' });
  expect(guest.isSilent).toBe(true);
  // The room does not wait for its end, and neither can we.
  pages.splice(pages.indexOf(guest), 1);
});

test('a page that disappears without a goodbye is noticed too', async () => {
  const host = new Page('host');
  await host.next();
  const id = createCode();
  const upgrade = request(new URL(`/room/${code}?role=guest&page=${id}`, address), {
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': Buffer.from('sixteen bytes ok').toString('base64'),
    },
  });
  upgrade.on('upgrade', (_, socket) => socket.destroy());
  upgrade.end();
  expect(await host.next()).toEqual({ type: 'other-joined', other: id });
  expect(await host.next()).toEqual({ type: 'other-left' });
});

test('rooms do not hear each other', async () => {
  await new Page('host').next();
  expect(await new Page('host', { room: 'anotherroom' }).next()).toMatchObject({ role: 'host', other: null });
});

test('the room remembers the players after it was dropped from memory', async () => {
  const host = new Page('host');
  await host.next();
  await server.getWorker().evictDurableObject('Room', { name: code, webSockets: 'hibernate' });
  const guest = new Page('host');
  expect(await guest.next()).toMatchObject({ role: 'guest', other: host.id });
  expect(await host.next()).toEqual({ type: 'other-joined', other: guest.id });

  await server.getWorker().evictDurableObject('Room', { name: code, webSockets: 'hibernate' });
  guest.send('awake');
  expect(await host.next()).toEqual({ type: 'signal', signal: 'awake' });
});

test('a ping is answered by the room and not passed on', async () => {
  const { host, guest } = await enterBoth();
  host.send(PING);
  expect(await host.nextText()).toBe(PONG);
  host.send('after the ping');
  expect(await guest.next()).toEqual({ type: 'signal', signal: 'after the ping' });
});

test('a page that sends too much is disconnected', async () => {
  const { host, guest } = await enterBoth();
  host.send(new Uint8Array(10));
  host.send('x'.repeat(MAX_SIGNAL + 1));
  expect(await host.closed).toBe(SIGNAL_TOO_LONG);
  // The binary message was ignored.
  expect(await guest.next()).toEqual({ type: 'other-left' });
  const again = new Page('host');
  expect(await again.next()).toMatchObject({ role: 'host', other: guest.id });
  // Leaving is reported once.
  expect(await guest.next()).toEqual({ type: 'other-joined', other: again.id });
});

test.each([
  ['/room/short', 404],
  ['/room/UPPERCASE00', 404],
  ['/room/testroom100/more', 404],
  ['/nothing', 404],
  ['/room/testroom100?page=testpage100', 426],
])('GET %s is refused with %i', async (path, status) => {
  const response = await server.fetch(path);
  await response.text();
  expect(response.status).toBe(status);
});

test('a page without an id is refused', async () => {
  const response = await server.fetch('/room/testroom100?role=host', { headers: { Upgrade: 'websocket' } });
  await response.text();
  expect(response.status).toBe(400);
});

test('codes are valid and do not repeat', () => {
  const codes = Array.from({ length: 100 }, createCode);
  for (const code of codes) expect(code).toMatch(CODE);
  expect(new Set(codes).size).toBe(100);
});

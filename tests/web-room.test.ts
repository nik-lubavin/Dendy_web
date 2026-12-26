import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MatchStatus } from '../src/netcode/match.ts';
import { PING, PONG, type Role, ROOM_IS_FULL, type RoomMessage } from '../src/netcode/signaling.ts';
import { Room, type RoomStatus } from '../src/web/room.ts';
import { cleanName } from '../src/web/player-name.ts';
import { describeOther, describeRoom } from '../src/web/room-text.ts';

/** `Room` with the server and the direct connection played by the test. */
class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onmessage: (event: { data: string }) => void = () => {};
  onclose: (event: { code: number }) => void = () => {};
  readonly url: URL;

  constructor(url: URL) {
    this.url = url;
    FakeSocket.all.push(this);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.readyState = 3;
  }

  receive(message: RoomMessage): void {
    this.onmessage({ data: JSON.stringify(message) });
  }

  /** The connection breaks, or the server ends it. */
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose({ code });
  }

  /** About the direct connection. */
  get signals() {
    return this.sent.filter((text) => text !== PING && !text.includes('"name"')).map((text) => JSON.parse(text));
  }

  get names(): string[] {
    return this.sent.filter((text) => text.includes('"name"')).map((text) => JSON.parse(text).name);
  }
}

class FakePeer {
  static all: FakePeer[] = [];
  connectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  candidates: RTCIceCandidateInit[] = [];
  onicecandidate: (event: { candidate: { toJSON(): RTCIceCandidateInit } | null }) => void = () => {};
  onconnectionstatechange = () => {};
  readonly config: RTCConfiguration;

  constructor(config: RTCConfiguration) {
    this.config = config;
    FakePeer.all.push(this);
  }

  createDataChannel(label: string) {
    return { label };
  }

  async setLocalDescription(): Promise<void> {
    this.localDescription = { type: this.remoteDescription ? 'answer' : 'offer', sdp: 'ours' };
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = description;
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.remoteDescription) throw new Error('A candidate came before the description');
    this.candidates.push(candidate);
  }

  close(): void {
    this.connectionState = 'closed';
  }

  become(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange();
  }
}

const iceServers = [{ urls: 'stun:example.test' }];
let statuses: RoomStatus[];
let roles: Role[];
let channels: string[][];
let others: [isPresent: boolean, name: string | null][];
let room: Room;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('location', { href: 'https://example.test/#room=abc' });
  FakeSocket.all = [];
  FakePeer.all = [];
});

afterEach(() => {
  room.leave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function enter(role: Role, other: string | null = null): FakeSocket {
  [statuses, roles, channels, others] = [[], [], [], []];
  room = new Room('abcdefghij', role, 'Коля', {
    onStatus: (status) => statuses.push(status),
    onOther: (isPresent, name) => others.push([isPresent, name]),
    onRole: (next) => roles.push(next),
    onChannels: (fast, reliable) => channels.push([fast.label, reliable.label]),
  });
  socket().receive({ type: 'joined', role, other, iceServers });
  return socket();
}

const socket = () => FakeSocket.all.at(-1)!;
const peer = () => FakePeer.all.at(-1)!;
/** Lets the promises inside of the room finish. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const signal = (content: object): RoomMessage => ({ type: 'signal', signal: JSON.stringify(content) });

/** The host with a working connection to the page `one`. */
async function connectHost(): Promise<FakeSocket> {
  const server = enter('host', 'one');
  await settle();
  peer().become('connected');
  return server;
}

test('the host waits for the guest and makes the offer', async () => {
  const server = enter('host');
  expect(server.url.href).toMatch(/^https:\/\/example\.test\/room\/abcdefghij\?role=host&page=[a-z0-9]{16}$/);
  expect(roles).toEqual(['host']);
  expect(FakePeer.all).toHaveLength(0);
  server.receive({ type: 'other-joined', other: 'one' });
  await settle();
  expect(peer().config).toEqual({ iceServers });
  expect(channels).toEqual([['fast', 'reliable']]);
  peer().onicecandidate({ candidate: { toJSON: () => ({ candidate: 'mine' }) } });
  peer().onicecandidate({ candidate: null });
  const [offer, candidate, ...rest] = server.signals;
  expect(offer).toEqual({ connection: expect.any(String), description: { type: 'offer', sdp: 'ours' } });
  expect(candidate).toEqual({ connection: offer.connection, candidate: { candidate: 'mine' } });
  expect(rest).toEqual([]);

  server.receive(signal({ connection: offer.connection, description: { type: 'answer', sdp: 'theirs' } }));
  server.receive(signal({ connection: offer.connection, candidate: { candidate: 'theirs' } }));
  await settle();
  expect(peer().candidates).toEqual([{ candidate: 'theirs' }]);
  peer().become('connected');
  expect(statuses).toEqual(['alone', 'connecting', 'connected']);
});

test('the guest answers, and signals of an earlier connection are ignored', async () => {
  const server = enter('guest', 'one');
  await settle();
  expect(FakePeer.all).toHaveLength(0);
  server.receive(signal({ connection: 'a', description: { type: 'offer', sdp: 'first' } }));
  server.receive(signal({ connection: 'b', description: { type: 'offer', sdp: 'second' } }));
  server.receive(signal({ connection: 'a', candidate: { candidate: 'late' } }));
  server.receive(signal({ connection: 'b', candidate: { candidate: 'good' } }));
  await settle();
  expect(FakePeer.all.map(({ connectionState }) => connectionState)).toEqual(['closed', 'new']);
  expect(peer().candidates).toEqual([{ candidate: 'good' }]);
  expect(server.signals.at(-1)).toEqual({ connection: 'b', description: { type: 'answer', sdp: 'ours' } });
});

test('losing only the server does not disturb the game', async () => {
  const server = await connectHost();
  server.drop();
  await vi.advanceTimersByTimeAsync(500);
  expect(FakeSocket.all).toHaveLength(2);
  expect(socket().url.href).toBe(server.url.href);
  socket().receive({ type: 'joined', role: 'host', other: 'one', iceServers });
  await settle();
  expect(FakePeer.all).toHaveLength(1);
  expect(statuses).toEqual(['connecting', 'connected']);
  expect(roles).toEqual(['host']);
});

test('a reloaded page of the other player gets a new connection', async () => {
  const server = await connectHost();
  server.receive({ type: 'other-left' });
  server.receive({ type: 'other-joined', other: 'two' });
  await settle();
  expect(FakePeer.all.map(({ connectionState }) => connectionState)).toEqual(['closed', 'new']);
  expect(statuses.at(-1)).toBe('connecting');
});

test('tells a player who has left from a bad network', async () => {
  const server = await connectHost();
  peer().become('disconnected');
  expect(statuses.at(-1)).toBe('unstable');
  server.receive({ type: 'other-left' });
  expect(statuses.at(-1)).toBe('alone');
  peer().become('failed');
  await settle();
  expect(FakePeer.all).toHaveLength(1);
  expect(statuses.at(-1)).toBe('alone');
});

test('a connection that has worked is made again, one that never has is not', async () => {
  await connectHost();
  peer().become('disconnected');
  expect(statuses.at(-1)).toBe('unstable');
  peer().become('failed');
  await settle();
  expect(FakePeer.all).toHaveLength(2);
  expect(statuses.at(-1)).toBe('connecting');
  peer().become('failed');
  await settle();
  expect(FakePeer.all).toHaveLength(2);
  expect(statuses.at(-1)).toBe('unreachable');
});

test('a new role means a new connection', async () => {
  const server = await connectHost();
  server.drop();
  await vi.advanceTimersByTimeAsync(500);
  socket().receive({ type: 'joined', role: 'guest', other: 'one', iceServers });
  expect(roles).toEqual(['host', 'guest']);
  expect(peer().connectionState).toBe('closed');
  expect(statuses.at(-1)).toBe('connecting');
});

test('keeps trying to enter, less and less often', async () => {
  enter('guest').drop(ROOM_IS_FULL);
  expect(statuses.at(-1)).toBe('full');
  for (const delay of [500, 1000, 2000, 5000, 10_000, 10_000]) {
    const { length } = FakeSocket.all;
    if (length > 1) socket().drop();
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(FakeSocket.all).toHaveLength(length);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.all).toHaveLength(length + 1);
  }
  expect(statuses.at(-1)).toBe('offline');
});

test('notices a server that has silently gone', async () => {
  const server = enter('host');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(server.sent).toEqual([PING]);
  server.onmessage({ data: PONG });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(FakeSocket.all).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(30_500);
  expect(FakeSocket.all).toHaveLength(2);
});

test('after leaving nothing happens any more', async () => {
  const server = await connectHost();
  const before = statuses.length;
  room.leave();
  expect(peer().connectionState).toBe('closed');
  server.drop();
  peer().onconnectionstatechange();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(FakeSocket.all).toHaveLength(1);
  expect(statuses).toHaveLength(before);
});

test('the players know each other by name, before they are connected', async () => {
  const server = enter('host');
  expect(server.names).toEqual([]);
  server.receive({ type: 'other-joined', other: 'one' });
  expect(server.names).toEqual(['Коля']);
  server.receive(signal({ name: '  Петя \n' }));
  room.setName('Николай');
  expect(server.names).toEqual(['Коля', 'Николай']);
  server.receive(signal({ name: 'Пётр' }));
  server.receive({ type: 'other-left' });
  // The page of the friend is loaded again, and does not know us yet.
  server.receive({ type: 'other-joined', other: 'two' });
  expect(server.names.at(-1)).toBe('Николай');
  expect(others).toEqual([[true, null], [true, 'Петя'], [true, 'Пётр'], [false, 'Пётр'], [true, 'Пётр']]);
});

test('without the server the other one is there as long as the connection is', async () => {
  const server = await connectHost();
  server.drop();
  expect(others).toEqual([[true, null]]);
  peer().become('disconnected');
  expect(others.at(-1)).toEqual([false, null]);
});

test('any name can be shown', () => {
  expect(cleanName('  Коля\t Л. ')).toBe('Коля Л.');
  for (const nothing of [null, undefined, 7, {}, '', ' \n ']) expect(cleanName(nothing)).toBe('Игрок');
  expect(cleanName('🎮'.repeat(50))).toBe('🎮'.repeat(20));
});

test('describes the other player', () => {
  expect(describeOther('alone', false, null)).toEqual({ presence: 'away', text: 'Ждём второго игрока…' });
  expect(describeOther('alone', false, 'Петя')).toEqual({ presence: 'away', text: 'Петя: нет в комнате' });
  expect(describeOther('connecting', true, 'Петя')).toEqual({ presence: 'present', text: 'Петя: соединяемся…' });
  expect(describeOther('unreachable', true, 'Петя')).toEqual({ presence: 'present', text: 'Петя: нет связи' });
  expect(describeOther('connected', true, 'Петя')).toEqual({ presence: 'connected', text: 'Петя: на связи' });
});

test('tells when the friend has left in the middle of a match', () => {
  const describe = (room: RoomStatus, isPresent: boolean, status: MatchStatus) =>
    describeRoom(room, isPresent, { status, otherGame: null }, true);
  expect(describe('alone', false, 'alone')).toBe('');
  for (const status of ['lost', 'playing', 'other-paused'] as const) {
    expect(describe('alone', false, status)).toMatch('Друг вышел');
  }
  // The connection has not noticed yet.
  expect(describe('connected', false, 'other-paused')).toMatch('Друг вышел');
  expect(describe('connected', true, 'other-paused')).toMatch('на паузу');
});

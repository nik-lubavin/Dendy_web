/** What a player has put into the console. */
export interface Game {
  /** SHA-256 of the ROM. */
  hash: Uint8Array;
  /** Only for people to read. */
  name: string;
}

/** Sent on connecting and with every new game. */
export interface HelloMessage {
  type: 'hello';
  /** Consoles of different versions could play the same game differently. */
  version: number;
  game: Game | null;
}

/** From the host: both go on from this state now, as frame 0 of a new session. */
export interface StartMessage {
  type: 'start';
  /** Tells messages of this session from late ones of the session before. */
  match: number;
  inputDelay: number;
  /** The game the state belongs to. */
  hash: Uint8Array;
  state: Uint8Array;
}

/** Sent on connecting and with every change. The pause is shared, so both have to come to the same state. */
export interface PauseMessage {
  type: 'pause';
  isPaused: boolean;
  /** How many times the state has changed. The higher number is the newer state. */
  change: number;
}

/** Wraps what the two sessions say to each other. */
export interface SessionMessage {
  type: 'session';
  match: number;
  message: Uint8Array;
}

export type MatchMessage = HelloMessage | StartMessage | PauseMessage | SessionMessage;

const HELLO = 1;
const START = 2;
const PAUSE = 3;
const SESSION = 4;

export const HASH_LENGTH = 32;
const HELLO_HEADER = 5;
const START_HEADER = 3 + HASH_LENGTH;
const PAUSE_LENGTH = 6;
const SESSION_HEADER = 2;
/** In bytes. */
const MAX_NAME = 200;

export function encodeHello({ version, game }: Omit<HelloMessage, 'type'>): Uint8Array {
  const name = new TextEncoder().encode(game?.name).subarray(0, MAX_NAME);
  const bytes = new Uint8Array(HELLO_HEADER + (game ? HASH_LENGTH + name.length : 0));
  bytes[0] = HELLO;
  new DataView(bytes.buffer).setUint32(1, version);
  if (game) {
    bytes.set(game.hash, HELLO_HEADER);
    bytes.set(name, HELLO_HEADER + HASH_LENGTH);
  }
  return bytes;
}

export function encodeStart({ match, inputDelay, hash, state }: Omit<StartMessage, 'type'>): Uint8Array {
  const bytes = new Uint8Array(START_HEADER + state.length);
  bytes.set([START, match, inputDelay]);
  bytes.set(hash, 3);
  bytes.set(state, START_HEADER);
  return bytes;
}

export function encodePause({ isPaused, change }: Omit<PauseMessage, 'type'>): Uint8Array {
  const bytes = new Uint8Array(PAUSE_LENGTH);
  bytes.set([PAUSE, isPaused ? 1 : 0]);
  new DataView(bytes.buffer).setUint32(2, change);
  return bytes;
}

export function encodeSession(match: number, message: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(SESSION_HEADER + message.length);
  bytes.set([SESSION, match]);
  bytes.set(message, SESSION_HEADER);
  return bytes;
}

/** Returns null for anything that is not a valid message. */
export function decodeMatch(bytes: Uint8Array): MatchMessage | null {
  switch (bytes[0]) {
    case HELLO: {
      const hasGame = bytes.length >= HELLO_HEADER + HASH_LENGTH;
      if (!hasGame && bytes.length !== HELLO_HEADER) return null;
      const version = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
      if (!hasGame) return { type: 'hello', version, game: null };
      const nameStart = HELLO_HEADER + HASH_LENGTH;
      const hash = bytes.slice(HELLO_HEADER, nameStart);
      const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + MAX_NAME));
      return { type: 'hello', version, game: { hash, name } };
    }
    case START:
      if (bytes.length <= START_HEADER) return null;
      return {
        type: 'start',
        match: bytes[1],
        inputDelay: bytes[2],
        hash: bytes.slice(3, START_HEADER),
        state: bytes.slice(START_HEADER),
      };
    case PAUSE:
      if (bytes.length !== PAUSE_LENGTH) return null;
      return {
        type: 'pause',
        isPaused: bytes[1] !== 0,
        change: new DataView(bytes.buffer, bytes.byteOffset).getUint32(2),
      };
    case SESSION:
      if (bytes.length <= SESSION_HEADER) return null;
      return { type: 'session', match: bytes[1], message: bytes.subarray(SESSION_HEADER) };
    default:
      return null;
  }
}

/**
 * What two pages and their room say to each other until the pages are connected directly.
 *
 * A page opens a WebSocket to `/room/<code>?role=<role>&page=<id>`. The role is a wish: if it is taken,
 * the page gets the other one. The id is new for every page load. If it is already there, the page has lost
 * its connection and is back before the room has noticed, so it gets its own place again.
 *
 * Any text a page sends goes to the other one as a `signal`; the room does not look inside.
 */

export type Role = 'host' | 'guest';

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type RoomMessage =
  /** Always the first message. */
  | { type: 'joined'; role: Role; other: string | null; iceServers: IceServer[] }
  /** Also when it was there before and is back. `other` is the id of the page. */
  | { type: 'other-joined'; other: string }
  | { type: 'other-left' }
  | { type: 'signal'; signal: string };

/** For rooms and pages. The code of a room is all it takes to get in, so it has to be too long to guess. */
export const CODE = /^[a-z0-9]{10,32}$/;

export function createCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => (byte % 32).toString(32)).join('');
}

/** Sent now and then, so that nothing on the way closes a connection for being idle. */
export const PING = 'ping';
export const PONG = 'pong';

/** Longest signal, in characters. Real ones take about a thousand. */
export const MAX_SIGNAL = 16 * 1024;

/** Reasons for the room to close the connection. */
export const ROOM_IS_FULL = 4000;
export const SIGNAL_TOO_LONG = 4001;
export const PAGE_IS_BACK = 4002;

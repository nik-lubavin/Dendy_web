/**
 * What two pages and their room say to each other until the pages are connected directly.
 *
 * A page opens a WebSocket to `/room/<code>`. The first one in is the host. Any text it sends goes to
 * the other page as a `signal`; the room does not look inside.
 */

export type Role = 'host' | 'guest';

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type RoomMessage =
  /** Always the first message. */
  | { type: 'joined'; role: Role; otherIsHere: boolean; iceServers: IceServer[] }
  | { type: 'other-joined' }
  | { type: 'other-left' }
  | { type: 'signal'; signal: string };

/** The code is all it takes to get in, so it has to be too long to guess. */
export const ROOM_PATH = /^\/room\/([a-z0-9]{10,32})$/;

/** Sent now and then, so that nothing on the way closes a connection for being idle. */
export const PING = 'ping';
export const PONG = 'pong';

/** Longest signal, in characters. Real ones take about a thousand. */
export const MAX_SIGNAL = 16 * 1024;

/** Reasons for the room to close the connection. */
export const ROOM_IS_FULL = 4000;
export const SIGNAL_TOO_LONG = 4001;

import { DurableObject } from 'cloudflare:workers';
import {
  CODE,
  type IceServer,
  MAX_SIGNAL,
  PAGE_IS_BACK,
  PING,
  PONG,
  type Role,
  ROOM_IS_FULL,
  type RoomMessage,
  SIGNAL_TOO_LONG,
} from '../src/netcode/signaling.ts';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  ICE_SERVERS: IceServer[];
}

/** Gets only the requests for which there is no file in the built page. */
export default {
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    const code = pathname.startsWith('/room/') ? pathname.slice('/room/'.length) : '';
    if (!CODE.test(code)) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!CODE.test(searchParams.get('page') ?? '')) return new Response('Expected the id of the page', { status: 400 });
    return env.ROOMS.getByName(code).fetch(request);
  },
} satisfies ExportedHandler<Env>;

interface Player {
  role: Role;
  page: string;
}

/**
 * Introduces two players to each other. The game itself does not go through here.
 *
 * Cloudflare drops the object from memory while nobody talks, but keeps the connections. So everything
 * there is to know about a player is attached to the connection, and there are no fields.
 */
export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answers without waking the object up.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  override fetch(request: Request): Response {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('page')!;
    const wish: Role = searchParams.get('role') === 'host' ? 'host' : 'guest';
    const { 0: page, 1: socket } = new WebSocketPair();

    const present = this.ctx.getWebSockets().filter(isOpen);
    const old = present.find((other) => playerAt(other).page === id);
    const [other, third] = present.filter((socket) => socket !== old);
    if (other && third) {
      // A page cannot see why a connection was refused, only why it was closed.
      socket.accept();
      socket.close(ROOM_IS_FULL, 'The room is full');
      return new Response(null, { status: 101, webSocket: page });
    }
    old?.close(PAGE_IS_BACK, 'The page has connected again');

    const isTaken = other && playerAt(other).role === wish;
    const role = isTaken ? (wish === 'host' ? 'guest' : 'host') : wish;
    this.ctx.acceptWebSocket(socket);
    socket.serializeAttachment({ role, page: id } satisfies Player);
    send(socket, { type: 'joined', role, other: other ? playerAt(other).page : null, iceServers: this.env.ICE_SERVERS });
    if (other) send(other, { type: 'other-joined', other: id });
    return new Response(null, { status: 101, webSocket: page });
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string') return;
    if (message.length > MAX_SIGNAL) socket.close(SIGNAL_TOO_LONG, 'The signal is too long');
    else this.sendToOther(socket, { type: 'signal', signal: message });
  }

  override webSocketClose(socket: WebSocket): void {
    // Without an answer the page would wait for the connection to close.
    socket.close();
    this.announceLeaving(socket);
  }

  override webSocketError(socket: WebSocket): void {
    this.announceLeaving(socket);
  }

  private announceLeaving(socket: WebSocket): void {
    const others = this.ctx.getWebSockets().filter((other) => other !== socket && isOpen(other));
    // If both are there, this was the old connection of a page that is back.
    if (others.length < 2) this.sendToOther(socket, { type: 'other-left' });
  }

  private sendToOther(socket: WebSocket, message: RoomMessage): void {
    for (const other of this.ctx.getWebSockets()) if (other !== socket && isOpen(other)) send(other, message);
  }
}

function playerAt(socket: WebSocket): Player {
  return socket.deserializeAttachment();
}

function isOpen(socket: WebSocket): boolean {
  return socket.readyState === WebSocket.OPEN;
}

function send(socket: WebSocket, message: RoomMessage): void {
  socket.send(JSON.stringify(message));
}

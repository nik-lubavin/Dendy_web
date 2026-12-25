import { DurableObject } from 'cloudflare:workers';
import {
  type IceServer,
  MAX_SIGNAL,
  PING,
  PONG,
  type Role,
  ROOM_IS_FULL,
  ROOM_PATH,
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
    const code = ROOM_PATH.exec(new URL(request.url).pathname)?.[1];
    if (!code) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    return env.ROOMS.getByName(code).fetch(request);
  },
} satisfies ExportedHandler<Env>;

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

  override fetch(): Response {
    const { 0: page, 1: socket } = new WebSocketPair();
    const others = this.ctx.getWebSockets().filter(isOpen);
    if (others.length >= 2) {
      // A page cannot see why a connection was refused, only why it was closed.
      socket.accept();
      socket.close(ROOM_IS_FULL, 'The room is full');
      return new Response(null, { status: 101, webSocket: page });
    }

    const role: Role = others.some((other) => other.deserializeAttachment() === 'host') ? 'guest' : 'host';
    this.ctx.acceptWebSocket(socket);
    socket.serializeAttachment(role);
    send(socket, { type: 'joined', role, otherIsHere: others.length > 0, iceServers: this.env.ICE_SERVERS });
    this.sendToOther(socket, { type: 'other-joined' });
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
    this.sendToOther(socket, { type: 'other-left' });
  }

  override webSocketError(socket: WebSocket): void {
    this.sendToOther(socket, { type: 'other-left' });
  }

  private sendToOther(socket: WebSocket, message: RoomMessage): void {
    for (const other of this.ctx.getWebSockets()) if (other !== socket && isOpen(other)) send(other, message);
  }
}

function isOpen(socket: WebSocket): boolean {
  return socket.readyState === WebSocket.OPEN;
}

function send(socket: WebSocket, message: RoomMessage): void {
  socket.send(JSON.stringify(message));
}

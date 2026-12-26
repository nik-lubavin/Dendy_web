import { createCode, type IceServer, PING, PONG, type Role, ROOM_IS_FULL, type RoomMessage } from '../netcode/signaling.ts';
import { cleanName } from './player-name.ts';

const PING_INTERVAL = 30_000;
/** Milliseconds before each next try to enter the room. The last one repeats. */
const RETRY_DELAYS = [500, 1000, 2000, 5000, 10_000];

export type RoomStatus =
  | 'entering'
  /** The room server does not answer. */
  | 'offline'
  | 'full'
  /** We are in the room, and the other player is not. */
  | 'alone'
  | 'connecting'
  /** The networks of the two do not let a direct connection through. */
  | 'unreachable'
  | 'connected'
  /** Nothing comes through at the moment, but it may recover. */
  | 'unstable';

export interface RoomEvents {
  onStatus(status: RoomStatus): void;
  /** The other player has come, left or changed the name. The name stays after they leave, and is null before they come. */
  onOther(isPresent: boolean, name: string | null): void;
  /** Always before the first `onChannels`. */
  onRole(role: Role): void;
  /** A new connection is being made. Its channels are not open yet. */
  onChannels(fast: RTCDataChannel, reliable: RTCDataChannel): void;
}

interface Connection {
  /** Chosen by the host. Tells signals from those of earlier connections. */
  id: string;
  /** The page at the other end. */
  other: string;
  peer: RTCPeerConnection;
  wasUp: boolean;
}

interface ConnectionSignal {
  connection: string;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

/** What the two pages tell each other through the room. */
type Signal = ConnectionSignal | { name: string };

/**
 * Finds the other player through the room server and keeps a direct connection to them.
 *
 * We stay in the room during the game: if the other one reloads the page or changes the network, the
 * host makes a new connection. Losing the server alone does not disturb the game.
 */
export class Room {
  private readonly code: string;
  private readonly events: RoomEvents;
  private readonly page = createCode();
  private role: Role;
  private hasRole = false;
  private iceServers: IceServer[] = [];

  private socket: WebSocket | null = null;
  private problem: 'entering' | 'offline' | 'full' | null = 'entering';
  private failures = 0;
  private isPongDue = false;
  private readonly pinger: ReturnType<typeof setInterval>;
  private retry: ReturnType<typeof setTimeout> | undefined;

  /** The page of the other player, while it is in the room. */
  private other: string | null = null;
  private name: string;
  private otherName: string | null = null;
  private connection: Connection | null = null;
  /** Signals have to be handled one after another, and that takes time. */
  private signals = Promise.resolve();
  private lastStatus: RoomStatus = 'entering';
  private lastOther: { isPresent: boolean; name: string | null } = { isPresent: false, name: null };

  constructor(code: string, wish: Role, name: string, events: RoomEvents) {
    this.code = code;
    this.role = wish;
    this.name = name;
    this.events = events;
    this.pinger = setInterval(() => this.ping(), PING_INTERVAL);
    this.enter();
  }

  /** The other player sees it at once. */
  setName(name: string): void {
    this.name = name;
    this.send({ name });
  }

  leave(): void {
    clearInterval(this.pinger);
    clearTimeout(this.retry);
    const { socket, connection } = this;
    this.socket = null;
    this.connection = null;
    socket?.close();
    connection?.peer.close();
  }

  // --- The room ---

  private enter(): void {
    const url = new URL(`/room/${this.code}`, location.href);
    url.search = new URLSearchParams({ role: this.role, page: this.page }).toString();
    const socket = new WebSocket(url);
    this.socket = socket;
    this.isPongDue = false;
    socket.onmessage = ({ data }: MessageEvent<string>) => {
      if (socket !== this.socket) return;
      if (data === PONG) this.isPongDue = false;
      else this.receive(JSON.parse(data));
    };
    socket.onclose = ({ code }) => {
      if (socket === this.socket) this.enterLater(code === ROOM_IS_FULL ? 'full' : 'offline');
    };
  }

  private enterLater(problem: 'offline' | 'full'): void {
    this.socket?.close();
    this.socket = null;
    this.other = null;
    this.problem = problem;
    const delay = RETRY_DELAYS[Math.min(this.failures++, RETRY_DELAYS.length - 1)];
    this.retry = setTimeout(() => this.enter(), delay);
    this.report();
  }

  private ping(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.isPongDue) {
      // After sleep or a change of the network a connection can be dead without knowing it.
      this.enterLater('offline');
      return;
    }
    this.isPongDue = true;
    this.socket.send(PING);
  }

  private receive(message: RoomMessage): void {
    switch (message.type) {
      case 'joined':
        this.problem = null;
        this.failures = 0;
        this.iceServers = message.iceServers;
        if (!this.hasRole || message.role !== this.role) {
          this.hasRole = true;
          this.role = message.role;
          // A connection belongs to the role it was made in.
          this.connection?.peer.close();
          this.connection = null;
          this.events.onRole(message.role);
        }
        if (message.other !== null) this.meet(message.other);
        break;
      case 'other-joined':
        this.meet(message.other);
        break;
      case 'other-left':
        this.other = null;
        break;
      case 'signal': {
        const signal: Signal = JSON.parse(message.signal);
        if ('name' in signal) this.otherName = cleanName(signal.name);
        else this.signals = this.signals.then(() => this.handle(signal)).catch((error: unknown) => console.error(error));
        break;
      }
    }
    this.report();
  }

  // --- The direct connection ---

  private meet(other: string): void {
    this.other = other;
    this.send({ name: this.name });
    const { connection } = this;
    // They or we may have lost only the server.
    if (connection?.other === other && connection.peer.connectionState === 'connected') return;
    if (this.role === 'host') this.offer(other);
  }

  private offer(other: string): void {
    const connection = this.connect(createCode(), other);
    connection.peer
      .setLocalDescription()
      .then(() => this.signal(connection, { description: connection.peer.localDescription! }))
      .catch((error: unknown) => {
        // Closing a connection that is still being made is not a mistake.
        if (connection === this.connection) console.error(error);
      });
  }

  private connect(id: string, other: string): Connection {
    this.connection?.peer.close();
    const peer = new RTCPeerConnection({ iceServers: this.iceServers });
    const connection: Connection = { id, other, peer, wasUp: false };
    this.connection = connection;
    peer.onicecandidate = ({ candidate }) => {
      if (candidate) this.signal(connection, { candidate: candidate.toJSON() });
    };
    peer.onconnectionstatechange = () => {
      if (connection === this.connection) this.onConnectionState(connection);
    };
    this.events.onChannels(
      peer.createDataChannel('fast', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 }),
      peer.createDataChannel('reliable', { negotiated: true, id: 1 }),
    );
    return connection;
  }

  private onConnectionState(connection: Connection): void {
    const state = connection.peer.connectionState;
    if (state === 'connected') connection.wasUp = true;
    // If it has worked before, it is worth another try. If not, it would fail again.
    if (state === 'failed' && connection.wasUp && this.role === 'host' && this.other !== null) this.offer(this.other);
    this.report();
  }

  private signal({ id }: Connection, content: Omit<ConnectionSignal, 'connection'>): void {
    this.send({ connection: id, ...content });
  }

  private send(signal: Signal): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(signal));
  }

  private async handle({ connection: id, description, candidate }: ConnectionSignal): Promise<void> {
    if (description?.type === 'offer' && this.role === 'guest' && this.other !== null) {
      const connection = this.connect(id, this.other);
      this.report();
      await connection.peer.setRemoteDescription(description);
      await connection.peer.setLocalDescription();
      this.signal(connection, { description: connection.peer.localDescription! });
      return;
    }
    const { connection } = this;
    if (connection?.id !== id) return;
    if (description) await connection.peer.setRemoteDescription(description);
    if (candidate) await connection.peer.addIceCandidate(candidate);
  }

  // --- Status ---

  private get status(): RoomStatus {
    const state = this.connection?.peer.connectionState;
    if (state === 'connected') return 'connected';
    // While we are in the room ourselves, we know if the other one has left. Then it is not the network.
    if (!this.problem && this.other === null) return 'alone';
    if (state === 'disconnected') return 'unstable';
    if (this.problem) return this.problem;
    return state === 'failed' ? 'unreachable' : 'connecting';
  }

  private report(): void {
    const { status, otherName: name } = this;
    // Without the server we do not know who is in the room, but we still hear the other one directly.
    const isPresent = this.other !== null || (this.problem !== null && status === 'connected');
    if (isPresent !== this.lastOther.isPresent || name !== this.lastOther.name) {
      this.lastOther = { isPresent, name };
      this.events.onOther(isPresent, name);
    }
    if (status !== this.lastStatus) {
      this.lastStatus = status;
      this.events.onStatus(status);
    }
  }
}

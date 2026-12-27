import type { Nes } from '../core/nes.ts';
import {
  decodeMatch,
  encodeHello,
  encodePause,
  encodeSession,
  encodeStart,
  type Game,
  type HelloMessage,
  type StartMessage,
} from './handshake.ts';
import { Session } from './session.ts';
import type { Transport } from './transport.ts';

/** Longer than any network needs. Protects from nonsense in a message. */
const MAX_INPUT_DELAY = 16;

export type MatchStatus =
  /** Nobody has been there yet. */
  | 'alone'
  /** The connection is gone in the middle of a match. */
  | 'lost'
  /** Connected, and it is a matter of moments. */
  | 'starting'
  | 'different-version'
  /** We have to put in a game. */
  | 'choose-game'
  /** The other one has to. */
  | 'other-chooses'
  | 'different-game'
  /** By either of the two. */
  | 'paused'
  | 'playing';

export interface MatchReport {
  status: MatchStatus;
  /** The name of the other player's game, once known. */
  otherGame: string | null;
}

export interface MatchOptions {
  /** The host is player 1, and the match starts from the state of its console. */
  isHost: boolean;
  /** Must be the same for both. */
  version: number;
  /** Frames between a press and its effect. The host decides for both. */
  inputDelay?: number;
  isPaused?: boolean;
  /** Either of the two has set or ended the pause. */
  onPause?: (isPaused: boolean) => void;
  onReport?: (report: MatchReport) => void;
  onDesync?: (frame: number) => void;
}

/**
 * Everything around a session: checks that both have the same game, starts together, and starts again
 * after a lost connection or a change of the game.
 *
 * The host can play alone until the other one is there; the match goes on from that point.
 *
 * There is one pause for both: either of them can set it, and either can end it.
 */
export class Match {
  private readonly options: MatchOptions;
  private transport: Transport | null = null;
  private nes: Nes | null = null;
  private game: Game | null = null;
  /** The last hello of the other player. */
  private other: HelloMessage | null = null;
  private session: Session | null = null;
  /** Gets the messages meant for the session. */
  private inbox: Transport | null = null;
  /** The number of the session, up to 255 and then from 0 again. */
  private number = 0;
  /** Whether this game was played by two. Then nobody goes on alone. */
  private wasShared = false;
  private isPaused: boolean;
  /** Tells which of two states is newer. See `PauseMessage`. */
  private pauseChange: number;
  private lastReport: MatchReport = { status: 'alone', otherGame: null };

  constructor(options: MatchOptions) {
    this.options = options;
    this.isPaused = options.isPaused ?? false;
    this.pauseChange = this.isPaused ? 1 : 0;
  }

  /** The speed to play at: 1, or slightly less while we are ahead of the other player. */
  get speed(): number {
    return this.session?.speed ?? 1;
  }

  /** Runs one frame, if possible. See `Session.advance`. */
  advance(pad: number, { video }: { video: boolean }): boolean {
    if (this.isPaused) return false;
    if (this.session) return this.session.advance(pad, { video });
    if (!this.nes || !this.options.isHost || this.wasShared) return false;
    this.nes.runFrame(pad, 0, { video, audio: true });
    return true;
  }

  /** Puts in a new game. */
  setGame(nes: Nes, game: Game): void {
    this.nes = nes;
    this.game = game;
    this.session = null;
    this.wasShared = false;
    this.sendHello();
    this.startIfReady();
    this.report();
  }

  /** Takes a connection that is ready to send. Replaces the one before. */
  connect(transport: Transport): void {
    this.transport = transport;
    this.session = null;
    this.other = null;
    transport.onMessage = (bytes) => {
      if (transport === this.transport) this.receive(bytes);
    };
    this.sendHello();
    this.sendPause();
    this.report();
  }

  /** Does nothing if another connection has already taken its place. */
  disconnect(transport: Transport): void {
    if (transport !== this.transport) return;
    this.transport = null;
    this.session = null;
    this.report();
  }

  /** For both players. */
  setPaused(isPaused: boolean): void {
    if (isPaused === this.isPaused) return;
    this.applyPause(isPaused, this.pauseChange + 1);
    this.sendPause();
    this.report();
  }

  private applyPause(isPaused: boolean, change: number): void {
    this.pauseChange = change;
    if (isPaused === this.isPaused) return;
    this.isPaused = isPaused;
    this.options.onPause?.(isPaused);
  }

  private sendPause(): void {
    this.transport?.sendReliable(encodePause({ isPaused: this.isPaused, change: this.pauseChange }));
  }

  private sendHello(): void {
    this.transport?.sendReliable(encodeHello({ version: this.options.version, game: this.game }));
  }

  private receive(bytes: Uint8Array): void {
    const message = decodeMatch(bytes);
    switch (message?.type) {
      case 'hello':
        // Also means that the other one has a new game, or the same one from the beginning.
        this.session = null;
        this.other = message;
        this.startIfReady();
        break;
      case 'start':
        if (!this.options.isHost) this.follow(message);
        break;
      case 'pause': {
        const { isPaused, change } = message;
        // If both have changed it at the same moment, the host is right.
        const isNewer = change > this.pauseChange || (change === this.pauseChange && !this.options.isHost);
        if (isNewer) this.applyPause(isPaused, change);
        break;
      }
      case 'session':
        if (this.session && message.match === this.number) this.inbox?.onMessage(message.message);
        return;
    }
    this.report();
  }

  private get canPlay(): boolean {
    const { game, other } = this;
    return other?.version === this.options.version && !!game && !!other.game && isSame(game.hash, other.game.hash);
  }

  private startIfReady(): void {
    const { transport, nes, game } = this;
    if (!this.options.isHost || !transport || !nes || !game || !this.canPlay) return;
    this.number = (this.number + 1) & 0xff;
    const inputDelay = this.options.inputDelay ?? 2;
    const state = new Uint8Array(nes.stateSize);
    nes.saveState(state);
    transport.sendReliable(encodeStart({ match: this.number, inputDelay, hash: game.hash, state }));
    this.startSession(nes, transport, inputDelay);
  }

  private follow({ match, inputDelay, hash, state }: StartMessage): void {
    const { transport, nes, game } = this;
    // We may have changed the game while the message was on its way. The host will hear about it.
    if (!transport || !nes || !game || !isSame(hash, game.hash)) return;
    if (state.length !== nes.stateSize || inputDelay > MAX_INPUT_DELAY) return;
    this.number = match;
    nes.loadState(state);
    this.startSession(nes, transport, inputDelay);
  }

  private startSession(nes: Nes, transport: Transport, inputDelay: number): void {
    const { number } = this;
    this.inbox = {
      send: (message) => transport.send(encodeSession(number, message)),
      sendReliable: (message) => transport.sendReliable(encodeSession(number, message)),
      onMessage: () => {},
    };
    const { isHost, onDesync } = this.options;
    this.session = new Session(nes, this.inbox, { isHost, inputDelay, onDesync });
    this.wasShared = true;
  }

  private get status(): MatchStatus {
    const { transport, game, other } = this;
    if (!transport) return this.wasShared ? 'lost' : 'alone';
    if (!other) return 'starting';
    if (other.version !== this.options.version) return 'different-version';
    if (!game) return 'choose-game';
    if (!other.game) return 'other-chooses';
    if (!this.canPlay) return 'different-game';
    if (!this.session) return 'starting';
    return this.isPaused ? 'paused' : 'playing';
  }

  private report(): void {
    const report = { status: this.status, otherGame: this.other?.game?.name ?? null };
    if (report.status === this.lastReport.status && report.otherGame === this.lastReport.otherGame) return;
    this.lastReport = report;
    this.options.onReport?.(report);
  }
}

function isSame(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

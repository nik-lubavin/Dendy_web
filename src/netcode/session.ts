import type { Nes } from '../core/nes.ts';
import { hashState } from '../core/state.ts';
import { LOG_LENGTH, PadLog } from './pad-log.ts';
import { decode, encodeInput, encodeState, type InputMessage, type StateMessage } from './protocol.ts';
import { Tempo } from './tempo.ts';
import type { Transport } from './transport.ts';

const DEFAULT_INPUT_DELAY = 2;
/** Frames to run on guesses before waiting for the other player. */
export const MAX_ROLLBACK = 8;
/** Saved states to keep. More than `MAX_ROLLBACK`, and a power of two. */
const STATE_COUNT = 16;
/** Frames between comparisons of the two consoles. */
const CHECK_INTERVAL = 60;
/** Hashes to remember until the other side sends its own. */
const CHECK_COUNT = 8;

const HIDDEN = { video: false, audio: false };

export interface SessionOptions {
  /** The host is player 1, and its console is the right one if the two ever differ. */
  isHost: boolean;
  /** Frames between a press and its effect. Hides the delay of the network at the cost of slower controls. Must be the same on both sides. */
  inputDelay?: number;
  /** Called when the consoles differ, which should never happen. The game goes on from the host's state. */
  onDesync?: (frame: number) => void;
}

/**
 * Two players, each with a console of their own, seeing the same game.
 *
 * Only pads go over the network. The other player's arrive late, so frames are run on a guess. If it
 * was wrong, the console goes back to that frame and runs again, too fast to be noticed.
 *
 * Both consoles have to be in the same state at the start.
 */
export class Session {
  /** The next frame to run. */
  frame = 0;
  /** How many frames the last `advance` had to run again. */
  rolledBack = 0;

  private readonly nes: Nes;
  private readonly transport: Transport;
  private readonly isHost: boolean;
  private readonly onDesync: (frame: number) => void;

  private readonly own: PadLog;
  private readonly other: PadLog;
  /** The other player's pads as they were when each frame was run, right or guessed. */
  private readonly assumed = new Uint8Array(LOG_LENGTH);
  /** States before each of the last frames. */
  private readonly states: Uint8Array[];
  /** The frame to go back to, because it was run on a wrong guess, or Infinity. */
  private wrongFrame = Infinity;

  /** The first of our pads that the other side does not have yet. */
  private unconfirmed: number;
  /** The most recent frame we know the other side to be at. */
  private otherFrame = 0;
  /** How far ahead of the last message we were when it came. */
  private lead = 0;
  private readonly tempo = new Tempo();

  private nextCheck = CHECK_INTERVAL;
  /** Our hashes, by frame. */
  private readonly checks = new Map<number, number>();
  private lastCheck = { frame: 0, hash: 0 };
  private otherCheck = { frame: 0, hash: 0 };
  private comparedFrame = 0;
  private owesState = false;
  private receivedState: StateMessage | null = null;
  /** The frame at which we took over the host's state. What happened before no longer matters. */
  private restoredFrame = 0;

  constructor(nes: Nes, transport: Transport, options: SessionOptions) {
    const { isHost, inputDelay = DEFAULT_INPUT_DELAY, onDesync = () => {} } = options;
    this.nes = nes;
    this.transport = transport;
    this.isHost = isHost;
    this.onDesync = onDesync;
    this.own = new PadLog(inputDelay);
    this.other = new PadLog(inputDelay);
    this.unconfirmed = inputDelay;
    this.states = Array.from({ length: STATE_COUNT }, () => new Uint8Array(nes.stateSize));
    transport.onMessage = (bytes) => this.receive(bytes);
  }

  /** The speed to play at: 1, or slightly less while we are ahead of the other player. */
  get speed(): number {
    return this.tempo.speed;
  }

  /**
   * Runs one frame with sound, leaving the results in the console. `pad` takes effect after the input delay.
   * Returns false if the other player is too far behind: then nothing has run, and `pad` was not used.
   */
  advance(pad: number, { video }: { video: boolean } = { video: true }): boolean {
    this.takeReceivedState();
    this.rolledBack = 0;
    if (this.frame - this.other.end >= MAX_ROLLBACK) {
      // Our last message may have got lost, and the other side may be waiting for it.
      this.sendInput();
      return false;
    }
    this.own.add(pad);
    this.sendInput();

    this.rollBack();
    this.save(this.frame);
    this.check();
    this.run({ video, audio: true });
    return true;
  }

  // --- Running ---

  private rollBack(): void {
    if (this.wrongFrame === Infinity) return;
    const now = this.frame;
    const from = this.wrongFrame;
    this.wrongFrame = Infinity;
    this.rolledBack = now - from;
    this.nes.loadState(this.stateBefore(from));
    for (this.frame = from; this.frame < now; ) {
      if (this.frame > from) this.save(this.frame);
      this.run(HIDDEN);
    }
  }

  private run(options: { video: boolean; audio: boolean }): void {
    const own = this.own.get(this.frame);
    const other = this.other.get(this.frame);
    this.assumed[this.frame % LOG_LENGTH] = other;
    if (this.isHost) this.nes.runFrame(own, other, options);
    else this.nes.runFrame(other, own, options);
    this.frame++;
  }

  private save(frame: number): void {
    this.nes.saveState(this.stateBefore(frame));
  }

  private stateBefore(frame: number): Uint8Array {
    return this.states[frame % STATE_COUNT];
  }

  /** Everything before this frame has been run with the real pads of both players. */
  private get confirmedFrame(): number {
    return Math.min(this.other.end, this.frame);
  }

  // --- Messages ---

  private sendInput(): void {
    this.transport.send(
      encodeInput({
        frame: this.frame,
        lead: this.lead,
        needed: this.other.end,
        checkFrame: this.lastCheck.frame,
        checkHash: this.lastCheck.hash,
        firstFrame: this.unconfirmed,
        pads: this.own.since(this.unconfirmed),
      }),
    );
  }

  private receive(bytes: Uint8Array): void {
    const message = decode(bytes);
    if (message?.type === 'input') this.receiveInput(message);
    else if (message?.type === 'state' && !this.isHost) this.receivedState = message;
  }

  private receiveInput(message: InputMessage): void {
    // Messages overlap. Only what continues our log is new.
    const known = this.other.end - message.firstFrame;
    if (known < 0) return;
    for (const pad of message.pads.subarray(known)) {
      const frame = this.other.end;
      this.other.add(pad);
      const wasRun = frame < this.frame && frame >= this.restoredFrame;
      if (wasRun && this.assumed[frame % LOG_LENGTH] !== pad) this.wrongFrame = Math.min(this.wrongFrame, frame);
    }
    this.unconfirmed = Math.min(Math.max(this.unconfirmed, message.needed), this.own.end);

    if (message.frame > this.otherFrame) {
      this.otherFrame = message.frame;
      this.lead = this.frame - message.frame;
      this.tempo.report(this.lead, message.lead);
    }
    if (message.checkFrame > this.otherCheck.frame) {
      this.otherCheck = { frame: message.checkFrame, hash: message.checkHash };
      this.compare();
    }
  }

  // --- Comparing the consoles ---

  /** Takes the hash of a state that can no longer change, once per interval. */
  private check(): void {
    const frame = this.nextCheck;
    if (frame <= this.confirmedFrame) {
      this.lastCheck = { frame, hash: hashState(this.stateBefore(frame)) };
      this.checks.set(frame, this.lastCheck.hash);
      this.checks.delete(frame - CHECK_INTERVAL * CHECK_COUNT);
      this.nextCheck += CHECK_INTERVAL;
      this.compare();
    }
    if (this.owesState) {
      this.owesState = false;
      const { confirmedFrame } = this;
      this.transport.sendReliable(encodeState({ frame: confirmedFrame, state: this.stateBefore(confirmedFrame) }));
    }
  }

  private compare(): void {
    const { frame, hash } = this.otherCheck;
    const own = this.checks.get(frame);
    if (own === undefined || frame <= this.comparedFrame) return;
    this.comparedFrame = frame;
    if (own === hash) return;
    // The guest will find out too, but only the host does something about it.
    if (this.isHost) this.owesState = true;
    this.onDesync(frame);
  }

  private takeReceivedState(): void {
    const message = this.receivedState;
    if (!message || message.frame > this.frame) return;
    this.receivedState = null;
    // Too old to continue from, or from another game. The next comparison will bring a new one.
    if (this.frame - message.frame >= LOG_LENGTH / 2 || message.state.length !== this.nes.stateSize) return;
    this.stateBefore(message.frame).set(message.state);
    this.restoredFrame = message.frame;
    this.wrongFrame = message.frame;
    // Only states from here on can be compared, and they are about to be saved again.
    while (this.nextCheck < this.frame) this.nextCheck += CHECK_INTERVAL;
  }
}

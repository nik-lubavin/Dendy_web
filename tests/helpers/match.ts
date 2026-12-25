import { Nes } from '../../src/core/nes.ts';
import { Session } from '../../src/netcode/session.ts';
import { Network, type NetworkOptions } from './network.ts';
import { createRandom } from './random.ts';

export const INPUT_DELAY = 2;

export interface MatchOptions extends NetworkOptions {
  frames: number;
  /** How much later than the host the guest starts, in milliseconds. May be negative. */
  lateStart?: number;
  /** How much faster the guest's clock runs: 0.001 is a millisecond per second. */
  clockError?: number;
  /** Called after each tick of either player. */
  onTick?: (player: Player, hasRun: boolean) => void;
  /** The chance, 1 in this many frames, that a player changes what is pressed. */
  calmness?: number;
}

export class Player {
  readonly nes: Nes;
  readonly session: Session;
  readonly isHost: boolean;
  /** What was really pressed, by the frame it applies to. */
  readonly pads: number[] = Array.from({ length: INPUT_DELAY }, () => 0);
  readonly desyncs: number[] = [];
  waits = 0;
  rollbacks: number[] = [];
  nextTick = 0;

  constructor(rom: Uint8Array, network: Network, isHost: boolean) {
    this.isHost = isHost;
    this.nes = new Nes(rom);
    this.session = new Session(this.nes, network.ends[isHost ? 0 : 1], {
      isHost,
      inputDelay: INPUT_DELAY,
      onDesync: (frame) => this.desyncs.push(frame),
    });
  }
}

/** Lets two sessions play over a simulated network, each at its own pace, until both have run all frames. */
export function playMatch(rom: Uint8Array, options: MatchOptions): { host: Player; guest: Player; network: Network } {
  const { frames, lateStart = 0, clockError = 0, onTick, calmness = 8 } = options;
  const network = new Network(options);
  const [host, guest] = [new Player(rom, network, true), new Player(rom, network, false)];
  host.nextTick = Math.max(0, -lateStart);
  guest.nextTick = Math.max(0, lateStart);
  const random = createRandom(options.seed + 100);
  const held = [0, 0];

  // After the last frame both go on for a moment, to learn the real pads of the other.
  const end = frames + 30;
  while (host.session.frame < end || guest.session.frame < end) {
    const player = host.nextTick <= guest.nextTick ? host : guest;
    network.advanceTo(player.nextTick);
    const index = player.isHost ? 0 : 1;
    if (random(calmness) === 0) held[index] = random(256);
    const pad = player.session.frame < frames ? held[index] : 0;
    const hasRun = player.session.advance(pad, { video: false });
    if (hasRun) {
      player.pads.push(pad);
      if (player.session.rolledBack > 0) player.rollbacks.push(player.session.rolledBack);
    } else {
      player.waits++;
    }
    onTick?.(player, hasRun);
    const frameTime = 1000 / player.nes.framesPerSecond / player.session.speed;
    player.nextTick += player.isHost ? frameTime : frameTime / (1 + clockError);
    if (player.nextTick > (frames + 30) * 100) throw new Error('The players keep waiting for each other');
  }
  return { host, guest, network };
}

/** What a console would be like if both had played at it, with the pads they really pressed. */
export function replayLocally(rom: Uint8Array, host: Player, guest: Player, frames: number): Nes {
  const nes = new Nes(rom);
  for (let frame = 0; frame < frames; frame++) {
    nes.runFrame(host.pads[frame] ?? 0, guest.pads[frame] ?? 0, { video: false, audio: false });
  }
  return nes;
}

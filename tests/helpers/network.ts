import type { Transport } from '../../src/netcode/transport.ts';
import { createRandom } from './random.ts';

/** All times are in milliseconds. */
export interface NetworkOptions {
  /** One way. */
  delay: number;
  /** Added to the delay, up to this much and at random, so messages can overtake each other. */
  jitter: number;
  /** The share of messages that disappear, from 0 to 1. */
  loss: number;
  seed: number;
}

interface Delivery {
  time: number;
  to: Transport;
  message: Uint8Array;
}

/** A bad connection between two players, running on a clock of its own. */
export class Network {
  readonly ends: readonly [Transport, Transport];
  now = 0;
  private readonly options: NetworkOptions;
  private readonly random: (limit: number) => number;
  private queue: Delivery[] = [];
  private lastReliable = [0, 0];

  constructor(options: NetworkOptions) {
    this.options = options;
    this.random = createRandom(options.seed);
    this.ends = [this.createEnd(1), this.createEnd(0)];
  }

  /** Moves the clock forward and delivers what is due by then. */
  advanceTo(time: number): void {
    this.queue.sort((a, b) => a.time - b.time);
    while (this.queue.length > 0 && this.queue[0].time <= time) {
      const { to, message } = this.queue.shift()!;
      to.onMessage(message);
    }
    this.now = time;
  }

  /** Loses everything that is on its way. */
  dropAll(): void {
    this.queue = [];
  }

  private createEnd(other: 0 | 1): Transport {
    return {
      send: (message) => {
        if (this.random(1000) < this.options.loss * 1000) return;
        // Some networks also repeat messages.
        const copies = this.random(50) === 0 ? 2 : 1;
        for (let i = 0; i < copies; i++) this.deliver(other, message, this.now + this.latency());
      },
      sendReliable: (message) => {
        // A lost piece is sent again, and everything behind it waits.
        const retries = this.random(1000) < this.options.loss * 1000 ? 3 : 0;
        const time = Math.max(this.lastReliable[other], this.now + this.latency() + retries * this.options.delay);
        this.lastReliable[other] = time;
        this.deliver(other, message, time);
      },
      onMessage: () => {},
    };
  }

  private latency(): number {
    return this.options.delay + (this.random(1000) / 1000) * this.options.jitter;
  }

  private deliver(end: 0 | 1, message: Uint8Array, time: number): void {
    this.queue.push({ time, to: this.ends[end], message: message.slice() });
  }
}

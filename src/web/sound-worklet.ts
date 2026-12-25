import { SampleQueue } from './sample-queue.ts';

/** Runs on the audio thread, where a busy page cannot interrupt the sound. */

// TypeScript has no types for this environment.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new (options: AudioWorkletNodeOptions) => object): void;

class PlayerProcessor extends AudioWorkletProcessor {
  private readonly queue: SampleQueue;

  constructor({ processorOptions }: AudioWorkletNodeOptions) {
    super();
    this.queue = new SampleQueue(processorOptions.target);
    this.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      this.queue.push(data);
      this.port.postMessage(this.queue.length);
    };
  }

  process(_inputs: Float32Array[][], [[output]]: Float32Array[][]): boolean {
    this.queue.pull(output);
    return true;
  }
}

registerProcessor('player', PlayerProcessor);

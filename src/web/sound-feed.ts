import { Pace } from './pace.ts';

/** Chrome converts to whatever the sound card uses. */
export const SAMPLE_RATE = 48_000;
/** Samples kept in reserve: 50 ms, or three frames. Less would break up when a frame is late. */
export const RESERVE = 2400;

/** The emulator's end of the sound: sends samples straight to the audio thread, past the page. */
export class SoundFeed {
  /** False while Chrome keeps the page silent. Samples sent then would only pile up. */
  isAudible = false;
  private port: MessagePort | null = null;
  private readonly pace = new Pace(RESERVE);

  /** The rate to make samples at. Moves slightly to keep up with the sound card. */
  get sampleRate(): number {
    return SAMPLE_RATE * this.pace.ratio;
  }

  /** Takes the port of the worklet, which answers every message with the number of samples in reserve. */
  connect(port: MessagePort): void {
    this.port = port;
    port.onmessage = ({ data }: MessageEvent<number>) => this.pace.report(data);
  }

  /** When frames stop coming, the sound fades out by itself. */
  play(samples: Float32Array): void {
    if (!this.isAudible || !this.port) return;
    const copy = samples.slice();
    this.port.postMessage(copy, [copy.buffer]);
  }
}

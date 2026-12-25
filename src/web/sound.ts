import { Pace } from './pace.ts';
import workletUrl from './sound-worklet.ts?worker&url';

/** Chrome converts to whatever the sound card uses. */
const SAMPLE_RATE = 48_000;
/** Samples kept in reserve: 50 ms, or three frames. Less would break up when the page misses a frame. */
const RESERVE = 2400;
/** Seconds in which a change of volume mostly takes effect. */
const VOLUME_SMOOTHING = 0.015;

/** Plays what the console produces. */
export class Sound {
  private context: AudioContext | null = null;
  private ready: Promise<void> | null = null;
  private volume: GainNode | null = null;
  private player: AudioWorkletNode | null = null;
  private readonly pace = new Pace(RESERVE);
  private gain = 0;

  /** The rate to make samples at. Moves slightly to keep up with the sound card. */
  get sampleRate(): number {
    return SAMPLE_RATE * this.pace.ratio;
  }

  /** Has to follow a click or a key press: until then Chrome keeps pages silent. */
  start(): Promise<void> {
    this.resume();
    this.ready ??= this.load();
    return this.ready;
  }

  private async load(): Promise<void> {
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    this.context = context;
    // Dropping a file on the page does not count as a click, so wait for the first one.
    for (const type of ['keydown', 'pointerdown']) addEventListener(type, () => this.resume());

    if (!context.audioWorklet) throw new Error('страница должна быть открыта по HTTPS');
    await context.audioWorklet.addModule(workletUrl);
    this.volume = new GainNode(context, { gain: this.gain });
    this.player = new AudioWorkletNode(context, 'player', {
      numberOfInputs: 0,
      outputChannelCount: [1],
      processorOptions: { target: RESERVE },
    });
    this.player.port.onmessage = ({ data }: MessageEvent<number>) => this.pace.report(data);
    this.player.connect(this.volume).connect(context.destination);
  }

  /** When frames stop coming, the sound fades out by itself. */
  play(samples: Float32Array): void {
    if (this.context?.state !== 'running') return;
    this.player?.port.postMessage(samples.slice());
  }

  /** From 0 to 1, as it feels to the ear. */
  setVolume(value: number): void {
    this.gain = value ** 2;
    if (this.context) this.volume?.gain.setTargetAtTime(this.gain, this.context.currentTime, VOLUME_SMOOTHING);
  }

  private resume(): void {
    if (this.context?.state === 'suspended') void this.context.resume();
  }
}

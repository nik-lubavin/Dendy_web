import type { Emulator } from './emulator.ts';
import { RESERVE, SAMPLE_RATE } from './sound-feed.ts';
import workletUrl from './sound-worklet.ts?worker&url';

/** Seconds in which a change of volume mostly takes effect. */
const VOLUME_SMOOTHING = 0.015;

/** Lets the emulator make sounds. The samples do not come through here: see `SoundFeed`. */
export class Sound {
  private context: AudioContext | null = null;
  private ready: Promise<void> | null = null;
  private volume: GainNode | null = null;
  private gain = 0;
  private readonly emulator: Emulator;

  constructor(emulator: Emulator) {
    this.emulator = emulator;
  }

  /** Chrome keeps the page silent until the first click or key press. After that the sound comes by itself. */
  start(): Promise<void> {
    this.resume();
    this.ready ??= this.load();
    return this.ready;
  }

  private async load(): Promise<void> {
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    this.context = context;
    context.onstatechange = () => this.reportState();
    // Neither dropping a file on the page nor opening the last game counts as a click, so wait for the first one.
    for (const type of ['keydown', 'pointerdown']) addEventListener(type, () => this.resume());

    if (!context.audioWorklet) throw new Error('страница должна быть открыта по HTTPS');
    await context.audioWorklet.addModule(workletUrl);
    this.volume = new GainNode(context, { gain: this.gain });
    const player = new AudioWorkletNode(context, 'player', {
      numberOfInputs: 0,
      outputChannelCount: [1],
      processorOptions: { target: RESERVE },
    });
    this.emulator.connectSound(player.port);
    this.reportState();
    player.connect(this.volume).connect(context.destination);
  }

  /** From 0 to 1, as it feels to the ear. */
  setVolume(value: number): void {
    this.gain = value ** 2;
    if (this.context) this.volume?.gain.setTargetAtTime(this.gain, this.context.currentTime, VOLUME_SMOOTHING);
  }

  private reportState(): void {
    this.emulator.setAudible(this.context?.state === 'running');
  }

  private resume(): void {
    if (this.context?.state === 'suspended') void this.context.resume();
  }
}

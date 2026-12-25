import { Apu } from './apu.ts';
import { Bus } from './bus.ts';
import { Controllers } from './controllers.ts';
import { Cpu } from './cpu.ts';
import { createMapper, type Mapper } from './mapper.ts';
import { Ppu } from './ppu.ts';
import { type Region, TIMINGS } from './region.ts';
import { parseRom } from './rom.ts';
import { hashState, StateReader, StateSizer, StateWriter, type StateVisitor } from './state.ts';

export interface FrameOptions {
  /** False skips drawing, for frames nobody will see. The game cannot tell the difference. */
  video: boolean;
  /** False skips making samples, for frames nobody will hear. The game cannot tell that either. */
  audio: boolean;
}

const NO_SAMPLES = new Float32Array(0);

/** The whole console. The same ROM and the same input always give the same result. */
export class Nes {
  readonly framesPerSecond: number;
  readonly cpu: Cpu;
  readonly ppu: Ppu;
  readonly apu: Apu;
  readonly bus: Bus;
  readonly mapper: Mapper;
  /** How many bytes `saveState` needs. Depends only on the game. */
  readonly stateSize: number;
  /** The sound of the last frame, one channel at `sampleRate`. Valid until the next one. */
  samples: Float32Array = NO_SAMPLES;
  private readonly controllers = new Controllers();

  constructor(file: Uint8Array, region: Region = 'ntsc') {
    const timing = TIMINGS[region];
    this.mapper = createMapper(parseRom(file));
    this.framesPerSecond = timing.framesPerSecond;
    this.ppu = new Ppu(this.mapper, timing);
    this.apu = new Apu(timing);
    this.bus = new Bus(this.mapper, this.ppu, this.apu, this.controllers);
    this.cpu = new Cpu(this.bus);
    this.ppu.onFrame = () => this.cpu.stop();
    this.cpu.reset();
    this.catchUp();
    const sizer = new StateSizer();
    this.visitState(sizer);
    this.stateSize = sizer.size;
  }

  /** The last picture: see `Ppu.frame` for the pixel format. */
  get frame(): Uint16Array {
    return this.ppu.frame;
  }

  get sampleRate(): number {
    return this.apu.mixer.sampleRate;
  }

  /** Can be adjusted a little at any time, to keep up with a sound card whose clock is slightly off. */
  set sampleRate(value: number) {
    this.apu.mixer.sampleRate = value;
  }

  /**
   * Runs until the picture is complete. That is also when games read the pads,
   * so input passed here takes effect with the least delay.
   */
  runFrame(pad1: number, pad2: number, { video, audio }: FrameOptions): void {
    this.controllers.pads[0] = pad1;
    this.controllers.pads[1] = pad2;
    this.ppu.videoEnabled = video;
    this.apu.audioEnabled = audio;
    this.cpu.run();
    this.catchUp();
    this.samples = audio ? this.apu.mixer.takeSamples() : NO_SAMPLES;
  }

  /**
   * Saves everything the game can depend on, between two frames. The last picture and sound are
   * not included, and neither is the ROM.
   */
  saveState(into: Uint8Array): void {
    this.checkSize(into);
    this.visitState(new StateWriter(into));
  }

  /** Goes on from a state saved by a console with the same game and region. */
  loadState(from: Uint8Array): void {
    this.checkSize(from);
    this.apu.prepareForLoad();
    this.visitState(new StateReader(from));
  }

  /** Two consoles with the same hash will do the same from now on. */
  stateHash(): number {
    const state = new Uint8Array(this.stateSize);
    this.saveState(state);
    return hashState(state);
  }

  private visitState(state: StateVisitor): void {
    this.cpu.visitState(state);
    this.ppu.visitState(state);
    this.apu.visitState(state);
    this.mapper.visitState(state);
    this.controllers.visitState(state);
    state.bytes(this.bus.ram);
  }

  private checkSize(state: Uint8Array): void {
    if (state.length !== this.stateSize) throw new RangeError(`A state takes ${this.stateSize} bytes, not ${state.length}`);
  }

  /** Between frames no chip lags behind, so equal consoles are equal field by field. */
  private catchUp(): void {
    this.ppu.catchUp();
    this.apu.catchUp();
  }
}

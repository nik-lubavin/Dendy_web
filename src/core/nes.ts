import { Bus } from './bus.ts';
import { Controllers } from './controllers.ts';
import { Cpu } from './cpu.ts';
import { createMapper, type Mapper } from './mapper.ts';
import { Ppu } from './ppu.ts';
import { type Region, TIMINGS } from './region.ts';
import { parseRom } from './rom.ts';

export interface FrameOptions {
  /** False skips drawing, for frames nobody will see. The game cannot tell the difference. */
  video: boolean;
}

/** The whole console. The same ROM and the same input always give the same result. */
export class Nes {
  readonly framesPerSecond: number;
  readonly cpu: Cpu;
  readonly ppu: Ppu;
  readonly bus: Bus;
  readonly mapper: Mapper;
  private readonly controllers = new Controllers();

  constructor(file: Uint8Array, region: Region = 'ntsc') {
    const timing = TIMINGS[region];
    this.mapper = createMapper(parseRom(file));
    this.framesPerSecond = timing.framesPerSecond;
    this.ppu = new Ppu(this.mapper, timing);
    this.bus = new Bus(this.mapper, this.ppu, this.controllers);
    this.cpu = new Cpu(this.bus);
    this.cpu.reset();
  }

  /** The last picture: see `Ppu.frame` for the pixel format. */
  get frame(): Uint16Array {
    return this.ppu.frame;
  }

  /**
   * Runs until the picture is complete. That is also when games read the pads,
   * so input passed here takes effect with the least delay.
   */
  runFrame(pad1: number, pad2: number, { video }: FrameOptions): void {
    this.controllers.pads[0] = pad1;
    this.controllers.pads[1] = pad2;
    this.ppu.videoEnabled = video;
    const { frameCount } = this.ppu;
    while (this.ppu.frameCount === frameCount) this.cpu.step();
  }
}

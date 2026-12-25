import { SCREEN_HEIGHT, SCREEN_WIDTH } from '../core/ppu.ts';
import { RGBA } from './palette.ts';

/** `RGBA` as whole pixels, in the byte order of this machine. */
const PIXELS = new Uint32Array(RGBA.buffer);

export class Screen {
  private readonly context: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly target: Uint32Array;

  constructor(canvas: HTMLCanvasElement) {
    canvas.width = SCREEN_WIDTH;
    canvas.height = SCREEN_HEIGHT;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Canvas 2D is not available');
    this.context = context;
    this.image = context.createImageData(SCREEN_WIDTH, SCREEN_HEIGHT);
    this.target = new Uint32Array(this.image.data.buffer);
  }

  draw(frame: Uint16Array): void {
    const { target } = this;
    for (let i = 0; i < target.length; i++) target[i] = PIXELS[frame[i]];
    this.context.putImageData(this.image, 0, 0);
  }
}

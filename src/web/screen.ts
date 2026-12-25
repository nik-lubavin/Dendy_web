import { SCREEN_HEIGHT, SCREEN_WIDTH } from '../core/ppu.ts';
import { RGBA } from './palette.ts';

/** `RGBA` as whole pixels, in the byte order of this machine. */
const PIXELS = new Uint32Array(RGBA.buffer);

/**
 * Games blink things by drawing them in every other frame. A display too slow for every frame would
 * show only those with them or only those without. So the frames between two pictures are mixed, as
 * the eye would do. The last two are enough.
 */
export const FRAMES_TO_MIX = 2;

export class Screen {
  private readonly context: OffscreenCanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly target: Uint32Array;
  /** Whether `target` has a frame that was not shown yet. */
  private isWaiting = false;

  constructor(canvas: OffscreenCanvas) {
    canvas.width = SCREEN_WIDTH;
    canvas.height = SCREEN_HEIGHT;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Canvas 2D is not available');
    this.context = context;
    this.image = context.createImageData(SCREEN_WIDTH, SCREEN_HEIGHT);
    this.target = new Uint32Array(this.image.data.buffer);
  }

  /** Adds a frame to the next picture. */
  add(frame: Uint16Array): void {
    const { target } = this;
    if (this.isWaiting) for (let i = 0; i < target.length; i++) target[i] = mix(target[i], PIXELS[frame[i]]);
    else for (let i = 0; i < target.length; i++) target[i] = PIXELS[frame[i]];
    this.isWaiting = true;
  }

  show(): void {
    if (!this.isWaiting) return;
    this.isWaiting = false;
    this.context.putImageData(this.image, 0, 0);
  }
}

/** The average of two pixels, all four bytes at once. */
function mix(a: number, b: number): number {
  return (a & b) + (((a ^ b) & 0xfefefefe) >>> 1);
}

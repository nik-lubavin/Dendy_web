import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Button } from '../src/core/controllers.ts';
import { GameLoop } from '../src/web/game-loop.ts';
import { Keyboard } from '../src/web/keyboard.ts';
import { RGBA } from '../src/web/palette.ts';
import { Screen } from '../src/web/screen.ts';

describe('Keyboard', () => {
  function create(isActive = () => true) {
    const target = new EventTarget();
    const pads: number[] = [];
    new Keyboard(target as Window, isActive, (pad) => pads.push(pad));
    const send = (type: string, code = '', extra = {}) => {
      const event = Object.assign(new Event(type, { cancelable: true }), { code, ...extra });
      target.dispatchEvent(event);
      return event;
    };
    return { pads, send };
  }

  test('maps held keys to buttons', () => {
    const { pads, send } = create();
    expect(send('keydown', 'KeyX').defaultPrevented).toBe(true);
    send('keydown', 'ArrowRight');
    send('keyup', 'KeyX');
    expect(pads).toEqual([Button.A, Button.A | Button.Right, Button.Right]);
  });

  test('says nothing while a held key repeats', () => {
    const { pads, send } = create();
    for (let i = 0; i < 3; i++) send('keydown', 'KeyX');
    expect(pads).toEqual([Button.A]);
  });

  test('opposite directions cancel out', () => {
    const { pads, send } = create();
    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp']) send('keydown', code);
    expect(pads).toEqual([Button.Left, 0, Button.Up]);
  });

  test('releases everything when the window loses focus', () => {
    const { pads, send } = create();
    send('keydown', 'KeyZ');
    send('blur');
    expect(pads).toEqual([Button.B, 0]);
  });

  test('leaves other keys, shortcuts and an inactive page alone', () => {
    const { pads, send } = create();
    expect(send('keydown', 'KeyR').defaultPrevented).toBe(false);
    expect(send('keydown', 'KeyZ', { metaKey: true }).defaultPrevented).toBe(false);
    expect(pads).toEqual([]);
    const inactive = create(() => false);
    expect(inactive.send('keydown', 'Enter').defaultPrevented).toBe(false);
    expect(inactive.pads).toEqual([]);
  });
});

describe('GameLoop', () => {
  let callback: FrameRequestCallback | undefined;
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (next: FrameRequestCallback) => ((callback = next), 1));
    vi.stubGlobal('cancelAnimationFrame', () => (callback = undefined));
    vi.spyOn(performance, 'now').mockReturnValue(0);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function countFrames(refreshRate: number, seconds: number): number {
    let frames = 0;
    const loop = new GameLoop(60, () => frames++);
    loop.start();
    for (let i = 1; i <= refreshRate * seconds; i++) callback!((i * 1000) / refreshRate);
    return frames;
  }

  test.each([30, 60, 75, 144])('keeps the speed on a %i Hz display', (refreshRate) => {
    expect(Math.abs(countFrames(refreshRate, 10) - 600)).toBeLessThanOrEqual(1);
  });

  test('can run slower for a while', () => {
    let frames = 0;
    const loop = new GameLoop(60, () => frames++);
    loop.start();
    loop.speed = 0.9;
    for (let i = 1; i <= 600; i++) callback!((i * 1000) / 60);
    expect(Math.abs(frames - 540)).toBeLessThanOrEqual(1);
  });

  test('tells how many frames are left before the display shows anything', () => {
    const left: number[] = [];
    new GameLoop(60, (framesLeft) => left.push(framesLeft)).start();
    callback!(51);
    expect(left).toEqual([2, 1, 0]);
  });

  test('does not race to catch up after a stall', () => {
    let frames = 0;
    new GameLoop(60, () => frames++).start();
    callback!(5000);
    expect(frames).toBe(1);
  });

  test('stops', () => {
    const loop = new GameLoop(60, () => {});
    loop.start();
    loop.stop();
    expect(loop.isRunning).toBe(false);
    expect(callback).toBeUndefined();
  });
});

describe('Screen', () => {
  const BLACK = 0x0f;
  const WHITE = 0x20;

  function create() {
    const shown: number[][] = [];
    const context = {
      createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: ({ data }: ImageData) => shown.push([...data.subarray(0, 4)]),
    };
    const screen = new Screen({ getContext: () => context } as unknown as OffscreenCanvas);
    return { shown, add: (color: number) => screen.add(new Uint16Array(256 * 240).fill(color)), show: () => screen.show() };
  }

  test('shows a single frame as it is', () => {
    const { shown, add, show } = create();
    for (const color of [WHITE, BLACK, 0x16]) {
      add(color);
      show();
    }
    expect(shown).toEqual([WHITE, BLACK, 0x16].map((color) => [...RGBA.subarray(color * 4, color * 4 + 4)]));
  });

  test('something that blinks every other frame stays visible at half the refresh rate', () => {
    const { shown, add, show } = create();
    for (let picture = 0; picture < 3; picture++) {
      add(WHITE);
      add(BLACK);
      show();
    }
    expect(shown).toEqual(Array(3).fill([127, 127, 127, 255]));
  });

  test('keeps the picture when there is no new frame', () => {
    const { shown, show } = create();
    show();
    expect(shown).toEqual([]);
  });
});

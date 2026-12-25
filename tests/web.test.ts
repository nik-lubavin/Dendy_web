import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Button } from '../src/core/controllers.ts';
import { GameLoop } from '../src/web/game-loop.ts';
import { Keyboard } from '../src/web/keyboard.ts';

describe('Keyboard', () => {
  function create(isActive = () => true) {
    const target = new EventTarget();
    const keyboard = new Keyboard(target as Window, isActive);
    const send = (type: string, code = '', extra = {}) => {
      const event = Object.assign(new Event(type, { cancelable: true }), { code, ...extra });
      target.dispatchEvent(event);
      return event;
    };
    return { keyboard, send };
  }

  test('maps held keys to buttons', () => {
    const { keyboard, send } = create();
    expect(send('keydown', 'KeyX').defaultPrevented).toBe(true);
    send('keydown', 'ArrowRight');
    expect(keyboard.pad).toBe(Button.A | Button.Right);
    send('keyup', 'KeyX');
    expect(keyboard.pad).toBe(Button.Right);
  });

  test('opposite directions cancel out', () => {
    const { keyboard, send } = create();
    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp']) send('keydown', code);
    expect(keyboard.pad).toBe(Button.Up);
  });

  test('releases everything when the window loses focus', () => {
    const { keyboard, send } = create();
    send('keydown', 'KeyZ');
    send('blur');
    expect(keyboard.pad).toBe(0);
  });

  test('leaves other keys, shortcuts and an inactive page alone', () => {
    const { keyboard, send } = create();
    expect(send('keydown', 'KeyR').defaultPrevented).toBe(false);
    expect(send('keydown', 'KeyZ', { metaKey: true }).defaultPrevented).toBe(false);
    expect(create(() => false).send('keydown', 'Enter').defaultPrevented).toBe(false);
    expect(keyboard.pad).toBe(0);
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

  test('marks only the last frame of a batch as visible', () => {
    const visible: boolean[] = [];
    new GameLoop(60, (isLast) => visible.push(isLast)).start();
    callback!(34);
    expect(visible).toEqual([false, true]);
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

import { Button } from '../core/controllers.ts';

/** Physical keys, so the layout does not matter: with a Russian one, Z and X are still in place. */
const KEYS: Record<string, number> = {
  ArrowUp: Button.Up,
  ArrowDown: Button.Down,
  ArrowLeft: Button.Left,
  ArrowRight: Button.Right,
  KeyX: Button.A,
  KeyZ: Button.B,
  Enter: Button.Start,
  ShiftRight: Button.Select,
  ShiftLeft: Button.Select,
};

const OPPOSITES = [Button.Left | Button.Right, Button.Up | Button.Down];

/** Turns held keys into a pad state. */
export class Keyboard {
  private readonly held = new Set<string>();
  private readonly isActive: () => boolean;
  private readonly onChange: (pad: number) => void;
  private lastPad = 0;

  /** Keys are left to the page while `isActive` returns false. `onChange` gets every new pad state. */
  constructor(target: Window, isActive: () => boolean, onChange: (pad: number) => void) {
    this.isActive = isActive;
    this.onChange = onChange;
    target.addEventListener('keydown', (event) => this.onKeyDown(event));
    target.addEventListener('keyup', (event) => {
      this.held.delete(event.code);
      this.update();
    });
    // Without focus the keyup never arrives, and the button would stay pressed.
    target.addEventListener('blur', () => {
      this.held.clear();
      this.update();
    });
  }

  private get pad(): number {
    let pad = 0;
    for (const code of this.held) pad |= KEYS[code];
    // A real D-pad cannot press both ways at once, and some games break if it does.
    for (const pair of OPPOSITES) if ((pad & pair) === pair) pad &= ~pair;
    return pad;
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (!(event.code in KEYS) || !this.isActive() || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    this.held.add(event.code);
    this.update();
  }

  private update(): void {
    const { pad } = this;
    if (pad === this.lastPad) return;
    this.lastPad = pad;
    this.onChange(pad);
  }
}
